// spec-583 t-13 (dec-6 points 3 and 5; ac-28, ac-29) — what the two Specs SEE of a
// change filed from another Spec.
//
//   • The criterion's Spec (Y) reads, on the criterion itself, which Spec and decision
//     revised it: `revision.crossSpecCause` → "revised by spec-X/dec-N" (ac-29).
//   • The Drift Inbox row carries the proposal's cause, so it can be labelled
//     "cross-Spec" (and "→ closed Spec" when Y is done). Filtered to the causing Spec
//     X, the row appears too, flagged `awaitingOtherSpec`: X sees it read-only,
//     "proposed on Y, awaiting Y" — it is Y's people who decide it (ac-28).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents, memexes, namespaces, orgMemberships, specLifecycleEvents, users } from "../db/schema.js";
import { createAc, listAcsForBriefWithVerification } from "./acs.js";
import { createDecision, resolveDecision } from "./decisions.js";
import { createDocDraft, updateDocStatus } from "./documents.js";
import { listDriftInbox } from "./drift-inbox.js";
import { makeTestMemex } from "./test-helpers.js";
import { acceptAcSupersession, proposeAcSupersession } from "./ac-supersession.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-583/acs/ac-${n}`;

let memexId: string;
let ownerId: string;
const createdDocIds: string[] = [];

async function seedSpec(title: string) {
  const doc = await createDocDraft(memexId, title, "purpose", "spec", undefined, undefined, ownerId);
  createdDocIds.push(doc.id);
  return doc;
}

/** X/dec-1 (resolved) files a proposal on Y's criterion. */
async function seedCrossSpecProposal(opts: { closeY?: boolean } = {}) {
  const x = await seedSpec("causing Spec X");
  const y = await seedSpec("criterion Spec Y");
  const ac = await createAc({ memexId, briefId: y.id, kind: "implementation", statement: "writes a CSV" });
  const decision = await createDecision(memexId, x.id, "Export PDF everywhere");
  await resolveDecision(memexId, decision.id, "PDF.");
  if (opts.closeY) {
    await updateDocStatus(memexId, y.id, "verify");
    await updateDocStatus(memexId, y.id, "done");
  }
  const { comment } = await proposeAcSupersession({
    memexId, acId: ac.id, decisionId: decision.id, proposedStatement: "writes a PDF",
  });
  return { x, y, acId: ac.id, commentId: comment.id };
}

async function inboxRow(commentId: string, doc?: string) {
  const page = await listDriftInbox(memexId, { limit: 200, docHandle: doc ?? null });
  return page.items.find((i) => i.commentId === commentId) ?? null;
}

beforeAll(async () => {
  memexId = await makeTestMemex("xs583s");
  const [ns] = await db
    .select({ orgId: namespaces.ownerOrgId })
    .from(memexes)
    .innerJoin(namespaces, eq(namespaces.id, memexes.namespaceId))
    .where(eq(memexes.id, memexId));
  const [u] = await db
    .insert(users)
    .values({ email: `xs583s-${Date.now()}@memex.ai`, name: "Owner" } as typeof users.$inferInsert)
    .returning();
  ownerId = u!.id;
  await db.insert(orgMemberships).values({ userId: ownerId, orgId: ns!.orgId!, role: "member" });
});

afterAll(async () => {
  await db.delete(specLifecycleEvents).where(eq(specLifecycleEvents.memexId, memexId)).catch(() => {});
  if (createdDocIds.length) await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
  await db.delete(users).where(eq(users.id, ownerId)).catch(() => {});
  const [row] = await db.select({ namespaceId: memexes.namespaceId }).from(memexes).where(eq(memexes.id, memexId)).limit(1);
  if (row) await db.delete(namespaces).where(eq(namespaces.id, row.namespaceId)).catch(() => {});
});

describe("spec-583 t-13 — the revised criterion names the Spec and decision that revised it (ac-29)", () => {
  it("carries crossSpecCause on Y's criterion after a cross-Spec accept", async () => {
    tagAc(AC(29));
    const s = await seedCrossSpecProposal();
    await acceptAcSupersession(memexId, s.commentId, { actorUserId: ownerId, channel: "mcp" });

    const row = (await listAcsForBriefWithVerification(memexId, s.y.id)).find((r) => r.ac.id === s.acId)!;
    expect(row.revision?.crossSpecCause).toEqual({ specHandle: s.x.handle, decisionHandle: "dec-1" });
  });

  it("leaves crossSpecCause null on a same-Spec revision", async () => {
    tagAc(AC(29));
    const y = await seedSpec("own change");
    const ac = await createAc({ memexId, briefId: y.id, kind: "implementation", statement: "writes a CSV" });
    const own = await createDecision(memexId, y.id, "Own decision");
    const { comment } = await proposeAcSupersession({ memexId, acId: ac.id, decisionId: own.id, proposedStatement: "writes a PDF" });
    await acceptAcSupersession(memexId, comment.id);

    const row = (await listAcsForBriefWithVerification(memexId, y.id)).find((r) => r.ac.id === ac.id)!;
    // Positive first: the criterion IS revised.
    expect(row.revision).not.toBeNull();
    expect(row.revision!.crossSpecCause).toBeNull();
  });
});

describe("spec-583 t-13 — the Drift Inbox row of a cross-Spec proposal (ac-28)", () => {
  it("names the causing Spec and decision, on the criterion's Spec", async () => {
    tagAc(AC(28));
    const s = await seedCrossSpecProposal();
    const row = (await inboxRow(s.commentId))!;
    expect(row.doc.handle).toBe(s.y.handle);
    expect(row.cause).toEqual({ specHandle: s.x.handle, decisionHandle: "dec-1", crossSpec: true });
    expect(row.awaitingOtherSpec).toBe(false);
  });

  it("carries the closed state of Y, for the '→ closed Spec' label", async () => {
    tagAc(AC(28));
    const s = await seedCrossSpecProposal({ closeY: true });
    const row = (await inboxRow(s.commentId))!;
    expect(row.cause?.crossSpec).toBe(true);
    expect(row.doc.status).toBe("done");
  });

  it("appears in X's filtered inbox as awaiting Y, and in Y's as decidable", async () => {
    tagAc(AC(28));
    const s = await seedCrossSpecProposal();

    const onX = await inboxRow(s.commentId, s.x.handle);
    expect(onX).not.toBeNull();
    expect(onX!.awaitingOtherSpec).toBe(true);
    expect(onX!.doc.handle).toBe(s.y.handle);

    const onY = await inboxRow(s.commentId, s.y.handle);
    expect(onY!.awaitingOtherSpec).toBe(false);
  });

  it("marks a same-Spec proposal as not cross-Spec", async () => {
    tagAc(AC(28));
    const y = await seedSpec("own proposal");
    const ac = await createAc({ memexId, briefId: y.id, kind: "implementation", statement: "writes a CSV" });
    const own = await createDecision(memexId, y.id, "Own decision");
    const { comment } = await proposeAcSupersession({ memexId, acId: ac.id, decisionId: own.id, proposedStatement: "writes a PDF" });

    const row = (await inboxRow(comment.id))!;
    expect(row.cause).toEqual({ specHandle: y.handle, decisionHandle: "dec-1", crossSpec: false });
  });
});
