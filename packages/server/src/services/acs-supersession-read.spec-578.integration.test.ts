// spec-578 t-3 (dec-13) — the Spec's AC read says which criterion superseded which.
//
// No successor pointer is stored (spec-566 dec-2): a superseded AC and its successor
// both hang off the superseding decision, and a decision can carry other live ACs. The
// pairing lives in the accepted proposal, so the read derives it from there. Every
// case below reads back through listAcsForBriefWithVerification, the function behind
// GET /acs/doc/:docId, rather than trusting a verb's return value.
//
// spec-583 dec-5: an accept that carries a replacement now rewrites the criterion IN
// PLACE, so it mints no successor and leaves nothing superseded. Successors still
// exist — every accept before spec-583 minted one (178 on prod) — and this read must
// keep pairing them. Those cases therefore seed the LEGACY shape directly
// (legacyAccept) rather than through today's accept, which can no longer produce it.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { acs, docComments, documents, memexes, namespaces } from "../db/schema.js";
import { createAc, listAcsForBriefWithVerification } from "./acs.js";
import { createDecision } from "./decisions.js";
import { createDocDraft } from "./documents.js";
import { makeTestMemex } from "./test-helpers.js";
import { acceptAcSupersession, proposeAcSupersession } from "./ac-supersession.js";

const AC39 = "mindset-prod/memex-building-itself/specs/spec-578/acs/ac-39";
const REPLACEMENT = "Invoices are exported one row per line item, reconciling to the ledger.";

let memexId: string;
const createdDocIds: string[] = [];

async function seedSpec() {
  const doc = await createDocDraft(memexId, "supersession read fixture", "purpose", "spec");
  createdDocIds.push(doc.id);
  const decision = await createDecision(memexId, doc.id, "Export per line item");
  const original = await createAc({
    memexId,
    briefId: doc.id,
    kind: "implementation",
    statement: "Invoices are exported one row per invoice.",
  });
  // A live AC already under the superseding decision: it must never be taken for the successor.
  const sibling = await createAc({
    memexId,
    briefId: doc.id,
    kind: "implementation",
    statement: "Line items carry their tax code.",
    parent: { kind: "decision", id: decision.id },
  });
  return { briefId: doc.id, decisionId: decision.id, originalId: original.id, siblingId: sibling.id };
}

/**
 * What an accept with a replacement did BEFORE spec-583 dec-5, reproduced row for row
 * (the pre-583 acceptAcSupersession): the criterion goes superseded, a successor is
 * minted under the superseding decision while the proposal is open, and the proposal
 * resolves accepted.
 */
async function legacyAccept(
  s: { briefId: string; originalId: string; decisionId: string },
  commentId: string,
  statement: string,
) {
  await db.update(acs).set({ status: "superseded" }).where(eq(acs.id, s.originalId));
  const successor = await createAc({
    memexId,
    briefId: s.briefId,
    kind: "implementation",
    statement,
    parent: { kind: "decision", id: s.decisionId },
  });
  await db
    .update(docComments)
    .set({ resolvedAt: new Date(), resolution: "accepted" })
    .where(eq(docComments.id, commentId));
  return successor;
}

async function read(briefId: string) {
  const rows = await listAcsForBriefWithVerification(memexId, briefId);
  return new Map(rows.map((r) => [r.ac.id, r]));
}

beforeAll(async () => {
  memexId = await makeTestMemex("sup578");
});

afterAll(async () => {
  if (createdDocIds.length) {
    await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
  }
  const [row] = await db
    .select({ namespaceId: memexes.namespaceId })
    .from(memexes)
    .where(eq(memexes.id, memexId))
    .limit(1);
  if (row) await db.delete(namespaces).where(eq(namespaces.id, row.namespaceId)).catch(() => {});
});

describe("spec-578 ac-39: the AC read pairs each superseded criterion with its successor", () => {
  it("names the superseding decision and the successor the accept created, and nothing else", async () => {
    tagAc(AC39);
    const s = await seedSpec();
    const { comment } = await proposeAcSupersession({
      memexId,
      acId: s.originalId,
      decisionId: s.decisionId,
      proposedStatement: REPLACEMENT,
    });
    const successor = await legacyAccept(s, comment.id, REPLACEMENT);

    const rows = await read(s.briefId);
    expect(rows.get(s.originalId)!.supersession).toEqual({
      byDecisionId: s.decisionId,
      successorAcId: successor.id,
    });
    // The successor and the untouched sibling are live: no supersession of their own.
    expect(rows.get(successor.id)!.supersession).toBeNull();
    expect(rows.get(s.siblingId)!.supersession).toBeNull();
  });

  it("a criterion retired with no replacement names its decision and a null successor", async () => {
    tagAc(AC39);
    const s = await seedSpec();
    const { comment } = await proposeAcSupersession({
      memexId,
      acId: s.originalId,
      decisionId: s.decisionId,
    });
    await acceptAcSupersession(memexId, comment.id);

    const rows = await read(s.briefId);
    expect(rows.get(s.originalId)!.supersession).toEqual({
      byDecisionId: s.decisionId,
      successorAcId: null,
    });
  });

  it("refuses to guess: two candidate successors yield a null successor", async () => {
    tagAc(AC39);
    const s = await seedSpec();
    const { comment } = await proposeAcSupersession({
      memexId,
      acId: s.originalId,
      decisionId: s.decisionId,
      proposedStatement: REPLACEMENT,
    });
    // While the proposal is open, someone adds a live AC with the very same text under
    // the same decision. After the accept, two ACs fit; the read must not pick one.
    await createAc({
      memexId,
      briefId: s.briefId,
      kind: "implementation",
      statement: REPLACEMENT,
      parent: { kind: "decision", id: s.decisionId },
    });
    await legacyAccept(s, comment.id, REPLACEMENT);

    const rows = await read(s.briefId);
    expect(rows.get(s.originalId)!.supersession).toEqual({
      byDecisionId: s.decisionId,
      successorAcId: null,
    });
  });

  it("a Spec with no supersession carries null on every criterion", async () => {
    tagAc(AC39);
    const s = await seedSpec();
    const rows = await read(s.briefId);
    expect([...rows.values()].map((r) => r.supersession)).toEqual([null, null]);
  });
});
