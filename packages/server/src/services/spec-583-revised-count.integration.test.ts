// spec-583 t-4 (ac-16, ac-6, ac-15's second half) — the "· N revised" count on the
// server-side coverage surfaces, and the Insights strip reading verification through
// the same proof-since rule as every other surface.
//
//   • the per-Spec aggregator (AcHealth) → SpecHealthIndicator, AcCells, SpecRefCard;
//   • the agent coverage header (formatAcCoverageSummary) on list_acs / get_doc;
//   • the Insights lifecycle summary → SpecSummaryStrip.
//
// The count is LIVE criteria revised in place and not re-proven since. It clears once
// a pass after the change lands. A Spec that never revised anything reads 0 — the
// half of ac-15 that could not be tested until the count existed.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents, memexes, namespaces, specLifecycleEvents, testEventLatest, testEvents, testRunDaily } from "../db/schema.js";
import { aggregateAcHealthForBriefs, createAc, listAcsForBriefWithVerification } from "./acs.js";
import { createDecision } from "./decisions.js";
import { createDocDraft } from "./documents.js";
import { specLifecycleSummary } from "./analytics.js";
import { formatAcCoverageSummary } from "../agent/handlers/guidance-envelope.js";
import { makeTestMemex, seedTestEvent } from "./test-helpers.js";
import { acceptAcSupersession, proposeAcSupersession } from "./ac-supersession.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-583/acs/ac-${n}`;
const DAY = 24 * 60 * 60 * 1000;

let memexId: string;
let prefix: string;
const createdDocIds: string[] = [];
const createdRefs: string[] = [];

/** A Spec with one criterion that was green before it was revised in place. */
async function seedRevised() {
  const doc = await createDocDraft(memexId, "revised count fixture", "purpose", "spec");
  createdDocIds.push(doc.id);
  const ac = await createAc({ memexId, briefId: doc.id, kind: "implementation", statement: "writes a CSV" });
  const other = await createAc({ memexId, briefId: doc.id, kind: "implementation", statement: "untouched" });
  const ref = `${prefix}/specs/${doc.handle}/acs/ac-${ac.seq}`;
  createdRefs.push(ref, `${prefix}/specs/${doc.handle}/acs/ac-${other.seq}`);
  await seedTestEvent({ subjectRef: ref, status: "pass", testIdentifier: "t › csv", createdAt: new Date(Date.now() - DAY) });
  const decision = await createDecision(memexId, doc.id, "Export PDF");
  const p = await proposeAcSupersession({ memexId, acId: ac.id, decisionId: decision.id, proposedStatement: "writes a PDF" });
  await acceptAcSupersession(memexId, p.comment.id);
  return { briefId: doc.id, ref };
}

beforeAll(async () => {
  memexId = await makeTestMemex("rc583");
  const [row] = await db
    .select({ m: memexes.slug, n: namespaces.slug })
    .from(memexes)
    .innerJoin(namespaces, eq(namespaces.id, memexes.namespaceId))
    .where(eq(memexes.id, memexId))
    .limit(1);
  prefix = `${row!.n}/${row!.m}`;
});

afterAll(async () => {
  if (createdRefs.length) {
    await db.delete(testEventLatest).where(inArray(testEventLatest.subjectRef, createdRefs)).catch(() => {});
    await db.delete(testEvents).where(inArray(testEvents.subjectRef, createdRefs)).catch(() => {});
    await db.delete(testRunDaily).where(inArray(testRunDaily.subjectRef, createdRefs)).catch(() => {});
  }
  await db.delete(specLifecycleEvents).where(eq(specLifecycleEvents.memexId, memexId)).catch(() => {});
  if (createdDocIds.length) await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
  const [row] = await db.select({ namespaceId: memexes.namespaceId }).from(memexes).where(eq(memexes.id, memexId)).limit(1);
  if (row) await db.delete(namespaces).where(eq(namespaces.id, row.namespaceId)).catch(() => {});
});

describe("spec-583 t-4 — the per-Spec aggregator counts revised criteria (AcHealth.revised)", () => {
  it("counts a revised, unproven criterion and drops it once a pass after the change lands", async () => {
    tagAc(AC(16));
    const s = await seedRevised();
    expect((await aggregateAcHealthForBriefs(memexId, [s.briefId])).get(s.briefId)!.revised).toBe(1);

    await seedTestEvent({ subjectRef: s.ref, status: "pass", testIdentifier: "t › pdf" });
    expect((await aggregateAcHealthForBriefs(memexId, [s.briefId])).get(s.briefId)!.revised).toBe(0);
  });

  it("reads 0 on a Spec that never revised anything (ac-15)", async () => {
    tagAc(AC(15));
    tagAc(AC(16));
    const doc = await createDocDraft(memexId, "never revised", "purpose", "spec");
    createdDocIds.push(doc.id);
    await createAc({ memexId, briefId: doc.id, kind: "implementation", statement: "plain" });
    expect((await aggregateAcHealthForBriefs(memexId, [doc.id])).get(doc.id)!.revised).toBe(0);
  });
});

describe("spec-583 t-4 — the agent coverage header names the revised count", () => {
  it("renders '· 1 revised' beside the coverage figure, and nothing once re-proven", async () => {
    tagAc(AC(16));
    tagAc(AC(6));
    const s = await seedRevised();
    const header = formatAcCoverageSummary(await listAcsForBriefWithVerification(memexId, s.briefId));
    expect(header).toContain("1 revised");

    await seedTestEvent({ subjectRef: s.ref, status: "pass", testIdentifier: "t › pdf" });
    const after = formatAcCoverageSummary(await listAcsForBriefWithVerification(memexId, s.briefId));
    expect(after).not.toContain("revised");
  });
});

describe("spec-583 t-4 — one source for 'is it revised'", () => {
  it("counts a revised criterion whose accepted proposal has no recorded cause on BOTH the aggregator and the row surfaces", async () => {
    tagAc(AC(16));
    tagAc(AC(7));
    const s = await seedRevised();
    // Strip the accepted proposal of its cause: `revision` (display data, derived from
    // the cause column) comes back null, but the criterion IS revised — the
    // statement_changed_at column says so.
    await db.execute(sql`UPDATE doc_comments SET supersession_decision_id = NULL WHERE ac_id IN (SELECT id FROM acs WHERE brief_id = ${s.briefId}) AND comment_type = 'plan_revision'`);

    const rows = await listAcsForBriefWithVerification(memexId, s.briefId);
    // Precondition: the derived display field really is gone.
    expect(rows.every((r) => r.revision === null)).toBe(true);

    expect((await aggregateAcHealthForBriefs(memexId, [s.briefId])).get(s.briefId)!.revised).toBe(1);
    expect(formatAcCoverageSummary(rows)).toContain("1 revised");
  });

  it("keeps the revision's cause when the proposal BODY is unreadable (the cause is a column)", async () => {
    tagAc(AC(23));
    const s = await seedRevised();
    await db.execute(sql`UPDATE doc_comments SET content = 'unreadable' WHERE ac_id IN (SELECT id FROM acs WHERE brief_id = ${s.briefId}) AND comment_type = 'plan_revision'`);

    const revised = (await listAcsForBriefWithVerification(memexId, s.briefId)).filter((r) => r.revision !== null);
    expect(revised).toHaveLength(1);
  });
});

describe("spec-583 t-4 — the Insights lifecycle summary", () => {
  it("still reads a Spec holding BOTH a retired and a revised criterion", async () => {
    tagAc(AC(16));
    const s = await seedRevised();
    const retire = await createAc({ memexId, briefId: s.briefId, kind: "implementation", statement: "to retire" });
    const dec = await createDecision(memexId, s.briefId, "Retire it");
    const p = await proposeAcSupersession({ memexId, acId: retire.id, decisionId: dec.id });
    await acceptAcSupersession(memexId, p.comment.id);

    const summary = (await specLifecycleSummary(memexId, s.briefId))!.acs;
    expect(summary.superseded).toBe(1);
    expect(summary.revised).toBe(1);
  });

  it("does not count a pre-revision pass as verified, and carries the revised count", async () => {
    tagAc(AC(16));
    tagAc(AC(12));
    const s = await seedRevised();
    const before = (await specLifecycleSummary(memexId, s.briefId))!.acs;
    // The only pass predates the revision: it proves the OLD statement.
    expect(before.verified).toBe(0);
    expect(before.revised).toBe(1);

    await seedTestEvent({ subjectRef: s.ref, status: "pass", testIdentifier: "t › pdf" });
    const after = (await specLifecycleSummary(memexId, s.briefId))!.acs;
    expect(after.verified).toBe(1);
    expect(after.revised).toBe(0);
  });
});
