// spec-589 t-10 / ac-21 — a paused Spec is returned by search like any other Spec.
//
// spec-409 removed the old pause and left comments saying search excludes
// "archived/paused" content. spec-589's pause is advisory: a paused Spec stays fully
// readable and searchable, and only agent WORK on it stops and asks (dec-1). Search
// excludes archived content only.
//
// Two layers:
//   1. Source: no search lane, nor the assigned lane's listSpecsAssignedToUser, filters on
//      the pause column. Visibility is decided by archived_at (and is_demo) alone.
//   2. Behaviour: a Spec paused through the real service (pauseSpec, t-1) comes back from
//      the content lane, the handle short-circuit and the ⌘K title lane; archiving it then
//      hides it from all three, so the pause adds nothing to the exclusion.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { inArray, sql, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents } from "../db/schema.js";
import { createDocDraft } from "./documents.js";
import { searchMemex, resolveJumpTo, type MemexSearchHit } from "./memex-search.js";
import { pauseSpec, type PauseCtx } from "./spec-pause.js";
import { upsertUserByEmail } from "./users.js";
import { makeTestMemex } from "./test-helpers.js";

const AC21 = "mindset-prod/memex-building-itself/specs/spec-589/acs/ac-21";
const SERVICES = __dirname;

/** Source text with block and line comments removed, so prose about pause is not code. */
function codeOf(file: string): string {
  return readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

const SEARCH_FILES = [
  join(SERVICES, "memex-search.ts"),
  join(SERVICES, "doc-assignees.ts"),
  ...readdirSync(join(SERVICES, "memex-search"))
    .filter((f) => f.endsWith(".ts") && !f.includes(".test."))
    .map((f) => join(SERVICES, "memex-search", f)),
];

// A predicate that would hide a paused Spec, in raw SQL or in drizzle.
const PAUSE_FILTERS = [
  /paused_at\s+IS\s+(?:NOT\s+)?NULL/i,
  /is(?:Not)?Null\(\s*\w+\.pausedAt\s*\)/,
  /pausedAt\s*(?:===|!==|==|!=)\s*null/,
];

describe("spec-589 ac-21 — search filters on archived_at, never on pause (source)", () => {
  it("reads the search lanes this test claims to cover", () => {
    tagAc(AC21);
    expect(SEARCH_FILES.some((f) => f.endsWith("retrieval.ts"))).toBe(true);
    // The archived predicate is what visibility hangs on; if it moved, this test is stale.
    const retrieval = codeOf(SEARCH_FILES.find((f) => f.endsWith("retrieval.ts"))!);
    expect(retrieval).toMatch(/d\.archived_at IS NULL/);
    expect(codeOf(join(SERVICES, "doc-assignees.ts"))).toMatch(/isNull\(documents\.archivedAt\)/);
  });

  it("no search or assigned-lane query filters on paused_at", () => {
    tagAc(AC21);
    const hits = SEARCH_FILES.flatMap((file) =>
      PAUSE_FILTERS.filter((re) => re.test(codeOf(file))).map((re) => `${file}: ${re}`),
    );
    expect(hits).toEqual([]);
  });
});

describe("spec-589 ac-21 — a paused Spec is returned by search_memex (behaviour)", () => {
  const createdDocIds: string[] = [];
  let memexId: string;
  let ctx: PauseCtx;

  beforeAll(async () => {
    memexId = await makeTestMemex("s589p");
    const actor = await upsertUserByEmail(
      `pause-search-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`,
    );
    ctx = { actorUserId: actor.id, channel: "mcp" };
  });

  afterAll(async () => {
    if (createdDocIds.length) {
      await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
    }
  });

  const has = (hits: MemexSearchHit[], docId: string) =>
    hits.some((h) => h.id === docId || h.parentDocId === docId);

  it("returns a paused Spec from the content, handle and title lanes; archive still hides it", async () => {
    tagAc(AC21);
    const token = "pausedsearchableuniqueq";
    const title = "pausedtitlelane";
    const spec = await createDocDraft(
      memexId,
      `Parked ${title} work`,
      `This Spec is set aside. ${token} marks its overview.`,
      "spec",
    );
    createdDocIds.push(spec.id);
    await pauseSpec(memexId, spec.id, "Waiting on the hot fix", ctx);
    const [row] = await db
      .select({ pausedAt: documents.pausedAt })
      .from(documents)
      .where(eq(documents.id, spec.id));
    expect(row?.pausedAt).toBeInstanceOf(Date);

    expect(has(await searchMemex(memexId, token, { disableVector: true }), spec.id)).toBe(true);
    expect(has(await searchMemex(memexId, spec.handle, { disableVector: true }), spec.id)).toBe(true);
    expect(has(await resolveJumpTo(memexId, title), spec.id)).toBe(true);

    // Archived still hides it from every lane: the pause adds nothing to the exclusion.
    await db.execute(sql`UPDATE documents SET archived_at = now() WHERE id = ${spec.id}`);
    expect(has(await searchMemex(memexId, token, { disableVector: true }), spec.id)).toBe(false);
    expect(has(await searchMemex(memexId, spec.handle, { disableVector: true }), spec.id)).toBe(false);
    expect(has(await resolveJumpTo(memexId, title), spec.id)).toBe(false);
  });
});
