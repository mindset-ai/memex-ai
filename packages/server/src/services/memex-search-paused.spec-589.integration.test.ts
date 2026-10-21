// spec-589 t-10 / ac-21 — a paused Spec is returned by search like any other Spec.
//
// spec-409 removed the old pause and left comments saying search excludes
// "archived/paused" content. spec-589's pause is advisory: a paused Spec stays fully
// readable and searchable, and only agent WORK on it stops and asks (dec-1). Search
// excludes archived content only.
//
// Two layers:
//   1. Source: no search lane, nor the assigned lane's listSpecsAssignedToUser, filters on
//      the pause column. Visibility is decided by archived_at (and is_demo) alone. This is
//      honest on any base, with or without the column.
//   2. Behaviour: a Spec with documents.paused_at set comes back from the content lane,
//      the handle short-circuit and the ⌘K title lane. The column is added by t-1
//      (migration 0169); until that merges there is no paused state to seed, so the
//      behaviour test SKIPS with that reason rather than passing without proving anything.
//      The paused_at write is a direct UPDATE, as the archived-exclusion tests in
//      memex-search.integration.test.ts set archived_at: this tier proves the read path,
//      and the pause service's own tests prove the write path.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { inArray, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents } from "../db/schema.js";
import { createDocDraft } from "./documents.js";
import { searchMemex, resolveJumpTo } from "./memex-search.js";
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
  let hasPausedAt = false;

  beforeAll(async () => {
    memexId = await makeTestMemex("s589p");
    const cols = (await db.execute(sql`
      SELECT 1 FROM information_schema.columns
      WHERE table_name = 'documents' AND column_name = 'paused_at'
    `)) as unknown as unknown[];
    hasPausedAt = cols.length > 0;
  });

  afterAll(async () => {
    if (createdDocIds.length) {
      await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
    }
  });

  it("returns a Spec with paused_at set from the content, handle and title lanes", async (ctx) => {
    tagAc(AC21);
    if (!hasPausedAt) {
      ctx.skip("documents.paused_at does not exist on this base yet (t-1 adds it in 0169)");
      return;
    }
    const token = "pausedsearchableuniqueq";
    const spec = await createDocDraft(
      memexId,
      "Parked pausedtitlelane work",
      `This Spec is set aside. ${token} marks its overview.`,
      "spec",
    );
    createdDocIds.push(spec.id);
    await db.execute(sql`UPDATE documents SET paused_at = now() WHERE id = ${spec.id}`);

    const content = await searchMemex(memexId, token, { disableVector: true });
    expect(content.find((h) => h.parentDocId === spec.id || h.id === spec.id)).toBeDefined();

    const byHandle = await searchMemex(memexId, spec.handle, { disableVector: true });
    expect(byHandle.find((h) => h.parentDocId === spec.id || h.id === spec.id)).toBeDefined();

    const jump = await resolveJumpTo(memexId, "pausedtitlelane");
    expect(jump.find((h) => h.id === spec.id)).toBeDefined();

    // Archived still hides it: the pause adds nothing to the exclusion.
    await db.execute(sql`UPDATE documents SET archived_at = now() WHERE id = ${spec.id}`);
    const archived = await searchMemex(memexId, token, { disableVector: true });
    expect(archived.find((h) => h.parentDocId === spec.id || h.id === spec.id)).toBeUndefined();
  });
});
