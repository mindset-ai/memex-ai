// spec-583 t-14 (dec-6 A1, ac-33) — the causing Spec answers for the criteria it
// revised on other Specs.
//
// A decision on X rewrote a criterion on Y. That criterion now reads unproven until a
// tagged test passes after the change, and X is where the change was made, so X's PR
// is where the tests should follow. X's assess_spec for verify and done therefore
// lists every criterion X revised elsewhere that is not yet re-proven, by Spec and
// handle, with its state. It is ADVICE: a criterion on another Spec must not face a
// harder bar than X's own, whose coverage at close is advice too, so X still closes.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { docComments, documents, memexes, namespaces, orgMemberships, specLifecycleEvents, testEventLatest, testEvents, testRunDaily, users } from "../db/schema.js";
import { createAc } from "./acs.js";
import { createDecision, resolveDecision } from "./decisions.js";
import { createDocDraft, updateDocStatus } from "./documents.js";
import { assessPhaseTransition } from "./phase-assessment.js";
import { makeTestMemex, seedTestEvent } from "./test-helpers.js";
import { acceptAcSupersession, proposeAcSupersession } from "./ac-supersession.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-583/acs/ac-${n}`;

let memexId: string;
let prefix: string;
let ownerId: string;
const createdDocIds: string[] = [];
const createdRefs: string[] = [];

async function seedSpec(title: string) {
  const doc = await createDocDraft(memexId, title, "purpose", "spec", undefined, undefined, ownerId);
  createdDocIds.push(doc.id);
  return doc;
}

const as = { actorUserId: "", channel: "mcp" as const };

/** X/dec-1 revises Y's criterion in place; Y's criterion was green before. */
async function seedRevisedByX() {
  const x = await seedSpec("causing Spec X");
  const y = await seedSpec("criterion Spec Y");
  const yAc = await createAc({ memexId, briefId: y.id, kind: "implementation", statement: "writes a CSV" });
  const ref = `${prefix}/specs/${y.handle}/acs/ac-${yAc.seq}`;
  createdRefs.push(ref);
  await seedTestEvent({ subjectRef: ref, status: "pass", testIdentifier: "t › csv", createdAt: new Date(Date.now() - 86_400_000) });
  const decision = await createDecision(memexId, x.id, "Export PDF everywhere");
  await resolveDecision(memexId, decision.id, "PDF.");
  const { comment } = await proposeAcSupersession({
    memexId, acId: yAc.id, decisionId: decision.id, proposedStatement: "writes a PDF",
  });
  await acceptAcSupersession(memexId, comment.id, { ...as, actorUserId: ownerId });
  return { x, y, yAcId: yAc.id, yAcSeq: yAc.seq, ref };
}

const adviceFor = async (briefId: string, target: "build" | "verify" | "done") =>
  (await assessPhaseTransition(memexId, briefId, target)).nudges.filter((n) => n.includes("other Specs"));

beforeAll(async () => {
  memexId = await makeTestMemex("ar583");
  const [row] = await db
    .select({ m: memexes.slug, n: namespaces.slug, orgId: namespaces.ownerOrgId })
    .from(memexes)
    .innerJoin(namespaces, eq(namespaces.id, memexes.namespaceId))
    .where(eq(memexes.id, memexId));
  prefix = `${row!.n}/${row!.m}`;
  const [u] = await db
    .insert(users)
    .values({ email: `ar583-${Date.now()}@memex.ai`, name: "Owner" } as typeof users.$inferInsert)
    .returning();
  ownerId = u!.id;
  await db.insert(orgMemberships).values({ userId: ownerId, orgId: row!.orgId!, role: "member" });
});

afterAll(async () => {
  if (createdRefs.length) {
    await db.delete(testEventLatest).where(inArray(testEventLatest.subjectRef, createdRefs)).catch(() => {});
    await db.delete(testEvents).where(inArray(testEvents.subjectRef, createdRefs)).catch(() => {});
    await db.delete(testRunDaily).where(inArray(testRunDaily.subjectRef, createdRefs)).catch(() => {});
  }
  await db.delete(specLifecycleEvents).where(eq(specLifecycleEvents.memexId, memexId)).catch(() => {});
  if (createdDocIds.length) await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
  await db.delete(users).where(eq(users.id, ownerId)).catch(() => {});
  const [row] = await db.select({ namespaceId: memexes.namespaceId }).from(memexes).where(eq(memexes.id, memexId)).limit(1);
  if (row) await db.delete(namespaces).where(eq(namespaces.id, row.namespaceId)).catch(() => {});
});

describe("spec-583 t-14 — X's assess_spec lists what X revised elsewhere (ac-33)", () => {
  it("names the unproven criterion on Y, with its state, at verify and at done", async () => {
    tagAc(AC(33));
    const s = await seedRevisedByX();

    for (const target of ["verify", "done"] as const) {
      const advice = await adviceFor(s.x.id, target);
      expect(advice).toHaveLength(1);
      expect(advice[0]).toContain(`${s.y.handle} ac-${s.yAcSeq} (untested)`);
    }
    // Y's own assessment does not carry X's advice.
    expect(await adviceFor(s.y.id, "done")).toEqual([]);
  });

  it("shows a failing state, and drops the criterion once a pass after the change lands", async () => {
    tagAc(AC(33));
    const s = await seedRevisedByX();
    await seedTestEvent({ subjectRef: s.ref, status: "fail", testIdentifier: "t › pdf" });
    expect((await adviceFor(s.x.id, "done"))[0]).toContain(`${s.y.handle} ac-${s.yAcSeq} (failing)`);

    await seedTestEvent({ subjectRef: s.ref, status: "pass", testIdentifier: "t › pdf" });
    expect(await adviceFor(s.x.id, "done")).toEqual([]);
  });

  it("does not list it at build, and does not stop X from closing", async () => {
    tagAc(AC(33));
    const s = await seedRevisedByX();
    // Positive first: the advice exists at verify, so its absence at build means something.
    expect(await adviceFor(s.x.id, "verify")).toHaveLength(1);
    expect(await adviceFor(s.x.id, "build")).toEqual([]);

    await updateDocStatus(memexId, s.x.id, "verify");
    await updateDocStatus(memexId, s.x.id, "done");
    const [doc] = await db.select({ status: documents.status }).from(documents).where(eq(documents.id, s.x.id));
    expect(doc!.status).toBe("done");
  });

  it("stops answering for a criterion Y has revised again under its own decision", async () => {
    tagAc(AC(33));
    const s = await seedRevisedByX();
    expect(await adviceFor(s.x.id, "done")).toHaveLength(1);
    const own = await createDecision(memexId, s.y.id, "Y's own follow-up");
    const { comment } = await proposeAcSupersession({
      memexId, acId: s.yAcId, decisionId: own.id, proposedStatement: "writes a signed PDF",
    });
    await acceptAcSupersession(memexId, comment.id, { ...as, actorUserId: ownerId });

    expect(await adviceFor(s.x.id, "done")).toEqual([]);
  });

  it("still lists it when the accepted proposal's body is unreadable (ownership is the cause column)", async () => {
    tagAc(AC(33));
    const s = await seedRevisedByX();
    await db.update(docComments).set({ content: "unreadable" }).where(eq(docComments.acId, s.yAcId));

    const advice = await adviceFor(s.x.id, "done");
    expect(advice).toHaveLength(1);
    expect(advice[0]).toContain(`${s.y.handle} ac-${s.yAcSeq} (untested)`);
  });
});
