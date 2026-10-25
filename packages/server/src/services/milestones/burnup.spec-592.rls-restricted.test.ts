// spec-592 t-6 (ac-13) — readBurnup under the RESTRICTED `memex_app` role (std-36 cl-25).
//
// Runs ONLY under vitest.rls.config.ts, where the Drizzle singleton connects as the
// RLS-subject role production uses. Under the default owner connection RLS is bypassed
// (std-36: ENABLE, never FORCE), so the explicit memex_id filters alone would make the read
// pass there. Here it proves the read sets the named Memex's tenant context ITSELF: a caller
// with no context, or under another tenant, still reads the Memex it names, and only that one.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, runWithMemexId } from "../../db/connection.js";
import { documentTags, documents, memexes, milestoneEvents, milestones, tags } from "../../db/schema.js";
import { NotFoundError } from "../../types/errors.js";
import { makeTestMemex } from "../test-helpers.js";
import { readBurnup } from "./burnup.js";

const AC13 = "mindset-prod/memex-building-itself/specs/spec-592/acs/ac-13";
const START = new Date("2026-10-01T09:00:00Z");
const NOW = new Date("2026-10-03T12:00:00Z");

let memexA: string;
let memexB: string;
const ids: Record<"a" | "b", string> = { a: "", b: "" };

// A started milestone with one planned Spec that moved to Verify on 2 Oct, in `memexId`.
async function seed(memexId: string, rankKey: string): Promise<string> {
  return runWithMemexId(memexId, async () => {
    const [ms] = await db
      .insert(documents)
      .values({ memexId, handle: "ms-1", title: `rls burn-up ${rankKey}`, docType: "milestone" })
      .returning({ id: documents.id });
    const [spec] = await db
      .insert(documents)
      .values({ memexId, handle: "spec-1", title: "rls spec", docType: "spec", status: "verify", boardKey: "V001V" })
      .returning({ id: documents.id });
    const [tag] = await db.insert(tags).values({ memexId, scope: "milestone", value: `rls-bu-${rankKey}` }).returning({ id: tags.id });
    await db.insert(milestones).values({
      documentId: ms!.id,
      memexId,
      tagId: tag!.id,
      targetDate: "2026-10-25",
      rankKey,
      stage: "in_progress",
      startedAt: START,
      originalPlan: { targetDate: "2026-10-25", specs: [{ id: spec!.id, handle: "spec-1" }], acs: [] },
    });
    await db.insert(documentTags).values({ memexId, docId: spec!.id, tagId: tag!.id });
    await db.insert(milestoneEvents).values({
      memexId,
      milestoneId: ms!.id,
      milestoneHandle: "ms-1",
      kind: "spec_phase_changed",
      specId: spec!.id,
      specHandle: "spec-1",
      fromValue: { phase: "build" },
      toValue: { phase: "verify" },
      channel: "rest_ui",
      createdAt: new Date("2026-10-02T10:00:00Z"),
    });
    return ms!.id;
  });
}

beforeAll(async () => {
  memexA = await makeTestMemex("msbura");
  memexB = await makeTestMemex("msburb");
  ids.a = await seed(memexA, "V");
  ids.b = await seed(memexB, "W");
});

afterAll(async () => {
  for (const m of [memexA, memexB]) {
    await runWithMemexId(m, async () => {
      await db.delete(milestones).where(eq(milestones.memexId, m));
      await db.delete(milestoneEvents).where(eq(milestoneEvents.memexId, m));
      await db.delete(documentTags).where(eq(documentTags.memexId, m));
      await db.delete(tags).where(eq(tags.memexId, m));
      await db.delete(documents).where(eq(documents.memexId, m));
    }).catch(() => {});
  }
  await db.delete(memexes).where(inArray(memexes.id, [memexA, memexB])).catch(() => {});
});

describe("spec-592 readBurnup under memex_app", () => {
  it("reads under its own tenant context, with none set by the caller", async () => {
    tagAc(AC13);
    const b = await readBurnup(memexA, { id: ids.a }, { now: NOW });
    expect(b.points.map((p) => [p.inScope, p.reachedVerify])).toEqual([
      [1, 0],
      [1, 1],
      [1, 1],
    ]);
  });

  it("reads the Memex it names even when the caller runs under another tenant, and never another's", async () => {
    tagAc(AC13);
    const b = await runWithMemexId(memexB, () => readBurnup(memexA, { id: ids.a }, { now: NOW }));
    expect(b.current).toEqual({ inScope: 1, reachedVerify: 1, done: 0 });
    await expect(readBurnup(memexA, { id: ids.b }, { now: NOW })).rejects.toBeInstanceOf(NotFoundError);
  });
});
