// spec-583 t-9 (dec-6 points 1–2, issue-2) — a resolved decision on Spec X can
// propose a supersession of a criterion on Spec Y, in the same Memex, without
// reopening Y.
//
// Until dec-6, `proposeAcSupersession` refused any decision from another Spec ("A
// supersession is one Spec's business"), so a change caused in X had to be restated
// as a local decision on every Spec it touched — reopening each one first when it was
// closed. Now the decision on X is the cause, recorded once.
//
// Two guards keep that safe:
//   • only a RESOLVED decision can reach across Specs (ac-27) — an open or candidate
//     one is a question, not a cause;
//   • a decision from another Memex is not found, with no hint that it exists [std-7].
//
// And dec-3's closed-Spec door stays SAME-Spec only (issue-2): a done Spec cannot
// change its own criteria on its own authority, but another Spec's resolved decision
// may propose against it, and the proposal does not reopen it.
//
// The accept of a cross-Spec proposal is t-10's (a role on Y is required). Until it
// lands, the accept is refused outright, so develop never carries an accept that
// anyone in the Memex could run.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { acs, decisions, docComments, documents, memexes, namespaces, specLifecycleEvents } from "../db/schema.js";
import { createAc } from "./acs.js";
import { createDecision, resolveDecision } from "./decisions.js";
import { createDocDraft, updateDocStatus } from "./documents.js";
import { makeTestMemex } from "./test-helpers.js";
import { acceptAcSupersession, proposeAcSupersession } from "./ac-supersession.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-583/acs";
const ORIGINAL = "The exporter writes one row per invoice.";
const REPLACEMENT = "The exporter writes one row per invoice LINE ITEM.";

let memexId: string;
let otherMemexId: string;
const createdDocIds: string[] = [];

async function seedSpec(inMemex: string, title: string) {
  const doc = await createDocDraft(inMemex, title, "purpose", "spec");
  createdDocIds.push(doc.id);
  return doc.id;
}

/** X holds the causing decision; Y holds the criterion. */
async function seedPair(opts: { resolved?: boolean } = {}) {
  const x = await seedSpec(memexId, "causing Spec X");
  const y = await seedSpec(memexId, "criterion Spec Y");
  const ac = await createAc({ memexId, briefId: y, kind: "implementation", statement: ORIGINAL });
  const decision = await createDecision(memexId, x, "Export per line item, everywhere");
  if (opts.resolved ?? true) await resolveDecision(memexId, decision.id, "Per line item.");
  return { x, y, acId: ac.id, decisionId: decision.id };
}

async function closeSpec(briefId: string) {
  await updateDocStatus(memexId, briefId, "verify");
  await updateDocStatus(memexId, briefId, "done");
}

async function statusOf(briefId: string) {
  const [doc] = await db.select({ status: documents.status }).from(documents).where(eq(documents.id, briefId));
  return doc!.status;
}

async function openProposals(acId: string) {
  return db
    .select()
    .from(docComments)
    .where(and(eq(docComments.acId, acId), eq(docComments.commentType, "plan_revision"), isNull(docComments.resolvedAt)));
}

beforeAll(async () => {
  memexId = await makeTestMemex("xs583");
  otherMemexId = await makeTestMemex("xs583o");
});

afterAll(async () => {
  for (const m of [memexId, otherMemexId]) {
    await db.delete(specLifecycleEvents).where(eq(specLifecycleEvents.memexId, m)).catch(() => {});
  }
  if (createdDocIds.length) await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
  for (const m of [memexId, otherMemexId]) {
    const [row] = await db.select({ namespaceId: memexes.namespaceId }).from(memexes).where(eq(memexes.id, m)).limit(1);
    if (row) await db.delete(namespaces).where(eq(namespaces.id, row.namespaceId)).catch(() => {});
  }
});

describe("spec-583 t-9 — a resolved decision on X proposes against a criterion on Y (ac-26)", () => {
  it("files the proposal on Y's criterion, and Y stays where it was", async () => {
    tagAc(`${SPEC}/ac-26`);
    const p = await seedPair();
    const before = await statusOf(p.y);

    const { comment } = await proposeAcSupersession({
      memexId, acId: p.acId, decisionId: p.decisionId, proposedStatement: REPLACEMENT,
    });

    expect(comment.acId).toBe(p.acId);
    expect(comment.docId).toBe(p.y);
    expect(await openProposals(p.acId)).toHaveLength(1);
    // Nothing about the criterion changes at propose time.
    const [ac] = await db.select().from(acs).where(eq(acs.id, p.acId));
    expect(ac!.statement).toBe(ORIGINAL);
    expect(await statusOf(p.y)).toBe(before);
  });

  it("is allowed on a CLOSED Y, and does not reopen it (issue-2: the closed door is same-Spec only)", async () => {
    tagAc(`${SPEC}/ac-26`);
    tagAc(`${SPEC}/ac-3`);
    const p = await seedPair();
    await closeSpec(p.y);
    expect(await statusOf(p.y)).toBe("done");

    await proposeAcSupersession({ memexId, acId: p.acId, decisionId: p.decisionId, proposedStatement: REPLACEMENT });

    expect(await openProposals(p.acId)).toHaveLength(1);
    expect(await statusOf(p.y)).toBe("done");
  });

  it("still refuses a SAME-Spec proposal on a closed Spec (dec-3 unchanged)", async () => {
    tagAc(`${SPEC}/ac-3`);
    const y = await seedSpec(memexId, "closed, own decision");
    const ac = await createAc({ memexId, briefId: y, kind: "implementation", statement: ORIGINAL });
    const own = await createDecision(memexId, y, "Own decision");
    await resolveDecision(memexId, own.id, "Resolved.");
    await closeSpec(y);

    await expect(
      proposeAcSupersession({ memexId, acId: ac.id, decisionId: own.id, proposedStatement: REPLACEMENT }),
    ).rejects.toThrow(/Reopen the Spec first/);
    expect(await openProposals(ac.id)).toHaveLength(0);
  });
});

describe("spec-583 t-9 — what cannot reach across Specs (ac-27)", () => {
  it("refuses an OPEN decision from another Spec, and writes nothing", async () => {
    tagAc(`${SPEC}/ac-27`);
    const p = await seedPair({ resolved: false });

    await expect(
      proposeAcSupersession({ memexId, acId: p.acId, decisionId: p.decisionId, proposedStatement: REPLACEMENT }),
    ).rejects.toThrow(/resolved/);
    expect(await openProposals(p.acId)).toHaveLength(0);
  });

  it("refuses a CANDIDATE decision from another Spec, and writes nothing", async () => {
    tagAc(`${SPEC}/ac-27`);
    const p = await seedPair({ resolved: false });
    // Fixture: a candidate is an agent-proposed decision awaiting approval.
    await db.update(decisions).set({ status: "candidate" }).where(eq(decisions.id, p.decisionId));

    await expect(
      proposeAcSupersession({ memexId, acId: p.acId, decisionId: p.decisionId, proposedStatement: REPLACEMENT }),
    ).rejects.toThrow(/resolved/);
    expect(await openProposals(p.acId)).toHaveLength(0);
  });

  it("refuses a DELETED or REJECTED decision without advising to resolve it", async () => {
    tagAc(`${SPEC}/ac-27`);
    for (const status of ["deleted", "rejected"] as const) {
      const p = await seedPair({ resolved: false });
      await db.update(decisions).set({ status }).where(eq(decisions.id, p.decisionId));

      const err = await proposeAcSupersession({
        memexId, acId: p.acId, decisionId: p.decisionId, proposedStatement: REPLACEMENT,
      }).catch((e: Error) => e);

      expect((err as Error).message).toMatch(new RegExp(`is ${status}\\. Name a resolved decision instead`));
      expect((err as Error).message).not.toMatch(/Resolve it first/);
      expect(await openProposals(p.acId)).toHaveLength(0);
    }
  });

  it("treats a decision from another Memex as not found, with no hint that it exists [std-7]", async () => {
    tagAc(`${SPEC}/ac-27`);
    const y = await seedSpec(memexId, "Y in this Memex");
    const ac = await createAc({ memexId, briefId: y, kind: "implementation", statement: ORIGINAL });
    const elsewhere = await seedSpec(otherMemexId, "X in another Memex");
    const foreign = await createDecision(otherMemexId, elsewhere, "Foreign decision");
    await resolveDecision(otherMemexId, foreign.id, "Resolved elsewhere.");

    const err = await proposeAcSupersession({
      memexId, acId: ac.id, decisionId: foreign.id, proposedStatement: REPLACEMENT,
    }).catch((e: Error) => e);

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).name).toBe("NotFoundError");
    expect((err as Error).message).not.toMatch(/Spec|Memex|resolved|another/i);
    expect(await openProposals(ac.id)).toHaveLength(0);
  });
});

describe("spec-583 t-9 — the cross-Spec accept waits for t-10's role check", () => {
  it("is refused, and writes nothing", async () => {
    tagAc(`${SPEC}/ac-26`);
    const p = await seedPair();
    const { comment } = await proposeAcSupersession({
      memexId, acId: p.acId, decisionId: p.decisionId, proposedStatement: REPLACEMENT,
    });

    await expect(acceptAcSupersession(memexId, comment.id)).rejects.toThrow(/another Spec/);
    const [ac] = await db.select().from(acs).where(eq(acs.id, p.acId));
    expect(ac!.statement).toBe(ORIGINAL);
    expect(await openProposals(p.acId)).toHaveLength(1);
  });
});
