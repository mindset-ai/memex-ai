// spec-583 t-8 (issue-1, spec-578 dec-13 ripple) — the AC read gives a criterion revised
// in place its OWN shape, separate from `supersession`.
//
// `supersession: { byDecisionId, successorAcId }` (spec-578 dec-13) describes a
// criterion that LEFT the live set. A revised criterion never leaves it, so reporting
// it there would be false — and "successorAcId = itself" would draw a self-loop on the
// map. The read now carries `revision: { byDecisionId, at }` instead: the decision that
// changed the statement, and when. Read back through listAcsForBriefWithVerification,
// the function behind GET /acs/doc/:docId.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { acs, documents, memexes, namespaces, specLifecycleEvents } from "../db/schema.js";
import { createAc, listAcsForBriefWithVerification } from "./acs.js";
import { createDecision } from "./decisions.js";
import { createDocDraft } from "./documents.js";
import { makeTestMemex } from "./test-helpers.js";
import { acceptAcSupersession, proposeAcSupersession } from "./ac-supersession.js";

const AC_23 = "mindset-prod/memex-building-itself/specs/spec-583/acs/ac-23";

let memexId: string;
const createdDocIds: string[] = [];

async function seed() {
  const doc = await createDocDraft(memexId, "revision read fixture", "purpose", "spec");
  createdDocIds.push(doc.id);
  const decision = await createDecision(memexId, doc.id, "Export per line item");
  const revisedAc = await createAc({ memexId, briefId: doc.id, kind: "implementation", statement: "per invoice" });
  const retiredAc = await createAc({ memexId, briefId: doc.id, kind: "implementation", statement: "retire me" });
  const untouched = await createAc({ memexId, briefId: doc.id, kind: "implementation", statement: "stays" });
  return { briefId: doc.id, decisionId: decision.id, revisedAc, retiredAc, untouched };
}

async function readRows(briefId: string) {
  const rows = await listAcsForBriefWithVerification(memexId, briefId);
  return new Map(rows.map((r) => [r.ac.id, r]));
}

beforeAll(async () => {
  memexId = await makeTestMemex("rr583");
});

afterAll(async () => {
  await db.delete(specLifecycleEvents).where(eq(specLifecycleEvents.memexId, memexId)).catch(() => {});
  if (createdDocIds.length) await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
  const [row] = await db.select({ namespaceId: memexes.namespaceId }).from(memexes).where(eq(memexes.id, memexId)).limit(1);
  if (row) await db.delete(namespaces).where(eq(namespaces.id, row.namespaceId)).catch(() => {});
});

describe("spec-583 t-8 — the AC read's revision shape", () => {
  it("names the deciding decision and the revision time on a revised criterion, and no supersession", async () => {
    tagAc(AC_23);
    const s = await seed();
    const p = await proposeAcSupersession({
      memexId, acId: s.revisedAc.id, decisionId: s.decisionId, proposedStatement: "per line item",
    });
    await acceptAcSupersession(memexId, p.comment.id);
    const [stored] = await db.select().from(acs).where(eq(acs.id, s.revisedAc.id));

    const row = (await readRows(s.briefId)).get(s.revisedAc.id)!;
    expect(row.supersession).toBeNull();
    // Same-Spec revision: no cross-Spec cause (spec-583 t-13).
    expect(row.revision).toEqual({ byDecisionId: s.decisionId, at: stored!.statementChangedAt, crossSpecCause: null });
  });

  it("leaves revision null on a never-revised criterion and on a retired one (which keeps its supersession)", async () => {
    tagAc(AC_23);
    const s = await seed();
    const p = await proposeAcSupersession({ memexId, acId: s.retiredAc.id, decisionId: s.decisionId });
    await acceptAcSupersession(memexId, p.comment.id);

    const rows = await readRows(s.briefId);
    expect(rows.get(s.untouched.id)!.revision).toBeNull();
    expect(rows.get(s.untouched.id)!.supersession).toBeNull();
    // Positive control on the other shape: a retirement still reports as a supersession.
    expect(rows.get(s.retiredAc.id)!.revision).toBeNull();
    expect(rows.get(s.retiredAc.id)!.supersession).toEqual({ byDecisionId: s.decisionId, successorAcId: null });
  });

  it("reports the LATEST revision after two", async () => {
    tagAc(AC_23);
    const s = await seed();
    const second = await createDecision(memexId, s.briefId, "Per line item with tax");
    const p1 = await proposeAcSupersession({ memexId, acId: s.revisedAc.id, decisionId: s.decisionId, proposedStatement: "v2" });
    await acceptAcSupersession(memexId, p1.comment.id);
    const p2 = await proposeAcSupersession({ memexId, acId: s.revisedAc.id, decisionId: second.id, proposedStatement: "v3" });
    await acceptAcSupersession(memexId, p2.comment.id);

    const row = (await readRows(s.briefId)).get(s.revisedAc.id)!;
    expect(row.revision?.byDecisionId).toBe(second.id);
  });
});
