// spec-610 t-1 / ac-8 — listDocs reports what each step of a board read cost.
//
// DB-backed on purpose: the counters are claims about real queries and real rows
// (how many grounding COUNTs ran, how many test_event_latest rows came back), and a
// mocked db would only prove the code counts what the mock returns.
//
// The grounding count is ONE whatever the number of grounded Specs: t-2 replaced the
// per-Spec isGroundingStale N+1 (which ran 3 + 2 = 5 queries for these fixtures — one
// decision COUNT each, plus an AC COUNT for each not already stale) with a single batched
// query. The counter is what lets prod show that drop.

import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents, acs, decisions, testEventLatest, testEvents, memexes, namespaces } from "../db/schema.js";
import { createDocDraft, listDocs } from "./documents.js";
import { createAc } from "./acs.js";
import { makeTestMemex, seedTestEvent } from "./test-helpers.js";
import { startListTiming } from "../observability/docs-list-timing.js";

const AC_8 = "mindset-prod/memex-building-itself/specs/spec-610/acs/ac-8";

const createdDocIds: string[] = [];
const createdRefs: string[] = [];
let memexId: string;
let refPrefix: string;

beforeAll(async () => {
  memexId = await makeTestMemex("s610");
  const [row] = await db
    .select({ memexSlug: memexes.slug, namespaceSlug: namespaces.slug })
    .from(memexes)
    .innerJoin(namespaces, eq(memexes.namespaceId, namespaces.id))
    .where(eq(memexes.id, memexId))
    .limit(1);
  refPrefix = `${row.namespaceSlug}/${row.memexSlug}`;
});

afterAll(async () => {
  if (createdRefs.length) {
    await db.delete(testEvents).where(inArray(testEvents.subjectRef, createdRefs)).catch(() => {});
    await db.delete(testEventLatest).where(inArray(testEventLatest.subjectRef, createdRefs)).catch(() => {});
  }
  for (const id of createdDocIds) {
    await db.delete(decisions).where(eq(decisions.docId, id)).catch(() => {});
    await db.delete(acs).where(eq(acs.briefId, id)).catch(() => {});
    await db.delete(documents).where(eq(documents.id, id)).catch(() => {});
  }
});

async function seedSpec(title: string, groundedAt: Date | null) {
  const doc = await createDocDraft(memexId, title, "purpose", "spec");
  createdDocIds.push(doc.id);
  if (groundedAt) {
    // Fixture shortcut: groundSpec() requires an MCP RequestCtx; only the persisted
    // flag + timestamp matter to the read under test.
    await db
      .update(documents)
      .set({ groundedInCode: true, groundedAt })
      .where(eq(documents.id, doc.id));
  }
  return { id: doc.id, handle: doc.handle! };
}

describe("listDocs — per-step timing (spec-610 ac-8)", () => {
  it("counts the grounding queries and the AC-health rows it fetched, and times every step it ran", async () => {
    tagAc(AC_8);
    const past = new Date(Date.now() - 60 * 60 * 1000);

    const staleByDecision = await seedSpec("stale", past);
    await db.insert(decisions).values({
      memexId,
      docId: staleByDecision.id,
      seq: 1,
      title: "made after grounding",
    } as typeof decisions.$inferInsert);
    await seedSpec("fresh-a", past);
    await seedSpec("fresh-b", new Date());
    const withTests = await seedSpec("ungrounded, with tests", null);

    const ac = await createAc({ memexId, briefId: withTests.id, kind: "scope", statement: "has tests" });
    const ref = `${refPrefix}/specs/${withTests.handle}/acs/ac-${ac.seq}`;
    createdRefs.push(ref);
    await seedTestEvent({ subjectRef: ref, status: "pass", testIdentifier: "a.test.ts::one" });
    await seedTestEvent({ subjectRef: ref, status: "pass", testIdentifier: "a.test.ts::two" });

    const timing = startListTiming();
    const result = await listDocs(memexId, { docType: "spec", includeAcHealth: true, timing });
    const snap = timing.snapshot();

    expect(result.find((d) => d.id === staleByDecision.id)?.groundedStale).toBe(true);
    expect(snap.counts.groundingSpecs).toBe(3);
    expect(snap.counts.groundingQueries).toBe(1);
    // spec-676: the read returns one row per criterion with evidence, not one per test.
    // Two tests report to the one criterion seeded above, so this is 1 (it was 2).
    expect(snap.counts.acHealthRows).toBe(1);
    expect(snap.counts.acHealthBytes).toBeGreaterThan(0);
    // review M1: the AC-health read is split so the fetch and the derivation are separable.
    for (const step of ["base", "grounding", "acHealth", "acHealthPrep", "acHealthFetch", "acHealthDerive"]) {
      expect(snap.steps[step], step).toBeTypeOf("number");
    }
    // Steps the caller did not ask for are not reported as zero-cost runs.
    expect(snap.steps.assignees).toBeUndefined();
    expect(snap.steps.taskProgress).toBeUndefined();
  });

  it("behaves exactly as before when no timing is passed", async () => {
    const plain = await listDocs(memexId, { docType: "spec", includeAcHealth: true });
    const timed = await listDocs(memexId, { docType: "spec", includeAcHealth: true, timing: startListTiming() });
    expect(timed).toEqual(plain);
  });
});
