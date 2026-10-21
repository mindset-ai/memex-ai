// spec-590 t-7 — milestone reads under the RESTRICTED `memex_app` role (std-36 cl-25).
//
// Runs ONLY under vitest.rls.config.ts, where the Drizzle singleton connects as the
// RLS-subject role production uses. Under the default owner connection RLS is bypassed
// (std-36: ENABLE, never FORCE), so the explicit memex_id filters alone would make the
// reads pass there. Here they prove each read sets the named Memex's tenant context
// ITSELF — memex_app with no app.memex_id sees no milestone rows at all — and that a
// caller running under another tenant still reads the Memex it names, and only that one.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, runWithMemexId } from "../../db/connection.js";
import {
  documentTags,
  documents,
  memexes,
  milestoneAcs,
  milestoneAssignees,
  milestoneEvents,
  milestones,
  tags,
  users,
} from "../../db/schema.js";
import { makeTestMemex } from "../test-helpers.js";
import { getMilestone, listMilestoneHistory, listMilestones } from "./reads.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-590";
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;
const NOW = new Date("2026-10-20T12:00:00Z");

let memexA: string;
let memexB: string;
let userId: string;
const ids: Record<"a" | "b", string> = { a: "", b: "" };

// One milestone with a Spec, an AC, an assignee and two history events, in `memexId`.
async function seed(memexId: string, rankKey: string): Promise<string> {
  return runWithMemexId(memexId, async () => {
    const [ms] = await db
      .insert(documents)
      .values({ memexId, handle: "ms-1", title: `rls milestone ${rankKey}`, docType: "milestone" })
      .returning({ id: documents.id });
    const [spec] = await db
      .insert(documents)
      .values({ memexId, handle: "spec-1", title: "rls spec", docType: "spec", status: "build", boardKey: "V001V" })
      .returning({ id: documents.id });
    const [tag] = await db
      .insert(tags)
      .values({ memexId, scope: "milestone", value: `rls-${rankKey}` })
      .returning({ id: tags.id });
    await db.insert(milestones).values({
      documentId: ms!.id,
      memexId,
      tagId: tag!.id,
      targetDate: "2026-10-25",
      rankKey,
    });
    await db.insert(documentTags).values({ memexId, docId: spec!.id, tagId: tag!.id });
    await db.insert(milestoneAcs).values({
      memexId,
      milestoneId: ms!.id,
      seq: 1,
      statement: "rls acceptance",
      channel: "rest_ui",
    });
    await db.insert(milestoneAssignees).values({ milestoneId: ms!.id, userId, memexId });
    await db.insert(milestoneEvents).values(
      [1, 2].map((i) => ({
        memexId,
        milestoneId: ms!.id,
        milestoneHandle: "ms-1",
        kind: "created" as const,
        channel: "rest_ui",
        createdAt: new Date(NOW.getTime() - i * 60_000),
      })),
    );
    return ms!.id;
  });
}

beforeAll(async () => {
  memexA = await makeTestMemex("msrla");
  memexB = await makeTestMemex("msrlb");
  const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const [u] = await db
    .insert(users)
    .values({ email: `ms-rls-${suffix}@example.test`, name: "RLS Assignee" })
    .returning({ id: users.id });
  userId = u!.id;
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
  await db.delete(users).where(eq(users.id, userId)).catch(() => {});
});

describe("spec-590 milestone reads under memex_app", () => {
  it("the list reads under its own tenant context, with none set by the caller", async () => {
    tagAc(AC(28));
    tagAc(AC(7));
    const rows = await listMilestones(memexA, { now: NOW });
    expect(rows.map((r) => r.id)).toEqual([ids.a]);
    expect(rows[0]).toMatchObject({
      specCounts: { build: 1, total: 1 },
      statusText: "Ready to start",
      assignees: [{ userId, name: "RLS Assignee" }],
    });
  });

  it("reads the Memex it names even when the caller runs under another tenant", async () => {
    tagAc(AC(28));
    tagAc(AC(6));
    const rows = await runWithMemexId(memexB, () => listMilestones(memexA, { now: NOW }));
    expect(rows.map((r) => r.id)).toEqual([ids.a]);
    const one = await runWithMemexId(memexB, () => getMilestone(memexA, ids.a, { now: NOW }));
    expect(one).toMatchObject({
      id: ids.a,
      specs: [{ handle: "spec-1", phase: "build" }],
      acs: [{ handle: "ac-1", statement: "rls acceptance" }],
      assignees: [{ userId }],
      planWarning: { count: 1 },
      history: { total: 2, remaining: 0 },
    });
  });

  it("never returns another Memex's milestone, its Specs or its history", async () => {
    tagAc(AC(6));
    tagAc(AC(25));
    expect(await getMilestone(memexA, ids.b, { now: NOW })).toBeNull();
    expect(await listMilestoneHistory(memexA, ids.b)).toMatchObject({ events: [], total: 0 });
    const page = await listMilestoneHistory(memexB, ids.b);
    expect(page.total).toBe(2);
    expect(page.events.every((e) => e.milestoneHandle === "ms-1")).toBe(true);
  });

  it("memex_app with no tenant context sees no milestone rows at all (the policy, not the filter)", async () => {
    tagAc(AC(28));
    // The baseline that makes the tests above meaningful: without the read setting its
    // own context, every milestone table is closed to this role. "Closed" has two shapes
    // today: no rows, or — on a pooled connection whose app.memex_id was reset to '' —
    // 22P02 from the policy's ''::uuid cast. That second shape is the pre-existing
    // policy-ordering defect noted on t-3 (c-24, every *_memex_isolation policy since
    // 0149); it fails closed, which is all this baseline needs.
    const outcome = await db.select({ id: milestones.documentId }).from(milestones).then(
      (rows) => ({ rows, code: null as string | null }),
      (e: unknown) => ({ rows: [], code: (e as { cause?: { code?: string } }).cause?.code ?? "unknown" }),
    );
    expect(outcome.rows).toEqual([]);
    expect([null, "22P02"]).toContain(outcome.code);
  });
});
