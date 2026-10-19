// spec-583 t-11 (ac-32) — an unaccepted cross-Spec proposal blocks the done-gate of
// BOTH Specs.
//
// The criterion lives on Y, so Y's gate already saw the proposal: it filters on the
// criterion's Spec. X's did not. A proposal X filed on Y could sit unaccepted while
// X closed, and nothing would ever force anyone to decide it. The gate now also
// counts proposals filed under X's decisions. Its one question is unchanged — is
// there an unaccepted proposal? — so spec-566 dec-8 still holds: no detector, no
// statement comparison.
//
// The causing decision is read from a column written at propose time
// (`doc_comments.supersession_decision_id`), not parsed from the proposal body: the
// gate asks columns, never prose [std-32].

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { eq, inArray, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { docComments, documents, memexes, namespaces, specLifecycleEvents, users, orgMemberships } from "../db/schema.js";
import { createAc } from "./acs.js";
import { createDecision, resolveDecision } from "./decisions.js";
import { createDocDraft, updateDocStatus } from "./documents.js";
import { DoneGateBlockedError, listDoneGateBlockers, overrideDoneGate } from "./done-gate.js";
import { makeTestMemex } from "./test-helpers.js";
import { acceptAcSupersession, proposeAcSupersession, rejectAcSupersession } from "./ac-supersession.js";

const AC_32 = "mindset-prod/memex-building-itself/specs/spec-583/acs/ac-32";
const ORIGINAL = "The exporter writes one row per invoice.";
const REPLACEMENT = "The exporter writes one row per invoice LINE ITEM.";

let memexId: string;
let ownerId: string;
const createdDocIds: string[] = [];

async function seedSpec(title: string) {
  const doc = await createDocDraft(memexId, title, "purpose", "spec", undefined, undefined, ownerId);
  createdDocIds.push(doc.id);
  return doc;
}

/** X files a proposal on Y's criterion under X's resolved decision. */
async function seedCrossSpecProposal() {
  const x = await seedSpec("causing Spec X");
  const y = await seedSpec("criterion Spec Y");
  const ac = await createAc({ memexId, briefId: y.id, kind: "implementation", statement: ORIGINAL });
  const decision = await createDecision(memexId, x.id, "Per line item, everywhere");
  await resolveDecision(memexId, decision.id, "Per line item.");
  const { comment } = await proposeAcSupersession({
    memexId, acId: ac.id, decisionId: decision.id, proposedStatement: REPLACEMENT,
  });
  return { x, y, acId: ac.id, acSeq: ac.seq, commentId: comment.id, commentSeq: comment.seq };
}

async function close(briefId: string) {
  await updateDocStatus(memexId, briefId, "verify");
  return updateDocStatus(memexId, briefId, "done");
}

beforeAll(async () => {
  memexId = await makeTestMemex("dg583");
  const [ns] = await db
    .select({ orgId: namespaces.ownerOrgId })
    .from(memexes)
    .innerJoin(namespaces, eq(namespaces.id, memexes.namespaceId))
    .where(eq(memexes.id, memexId));
  const [u] = await db
    .insert(users)
    .values({ email: `dg583-${Date.now()}@memex.ai`, name: "Owner of both" } as typeof users.$inferInsert)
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

describe("spec-583 t-11 — a cross-Spec proposal blocks both done-gates (ac-32)", () => {
  it("records the causing decision on the proposal row", async () => {
    tagAc(AC_32);
    const s = await seedCrossSpecProposal();
    const [row] = await db.select().from(docComments).where(eq(docComments.id, s.commentId));
    const [dec] = await db.query.decisions.findMany({ where: (d, { eq: e }) => e(d.docId, s.x.id) });
    expect(row!.supersessionDecisionId).toBe(dec!.id);
  });

  it("refuses to close X, naming Y's criterion and the proposal on Y", async () => {
    tagAc(AC_32);
    const s = await seedCrossSpecProposal();

    const err = await close(s.x.id).catch((e: Error) => e);

    expect(err).toBeInstanceOf(DoneGateBlockedError);
    expect((err as DoneGateBlockedError).blockers.map((b) => b.acId)).toEqual([s.acId]);
    // The proposal lives on Y, so the clearing call must address Y's comment.
    expect((err as Error).message).toContain(`/specs/${s.y.handle}/comments/c-${s.commentSeq}`);
    expect((err as Error).message).toContain(`${s.y.handle} ac-${s.acSeq}`);
    const [doc] = await db.select({ status: documents.status }).from(documents).where(eq(documents.id, s.x.id));
    expect(doc!.status).toBe("verify");
  });

  it("still refuses to close Y while it is open", async () => {
    tagAc(AC_32);
    const s = await seedCrossSpecProposal();
    await expect(close(s.y.id)).rejects.toBeInstanceOf(DoneGateBlockedError);
  });

  it("clears both gates once the proposal is accepted", async () => {
    tagAc(AC_32);
    const s = await seedCrossSpecProposal();
    await acceptAcSupersession(memexId, s.commentId, { actorUserId: ownerId, channel: "mcp" });

    expect(await listDoneGateBlockers(memexId, s.x.id)).toEqual([]);
    expect(await listDoneGateBlockers(memexId, s.y.id)).toEqual([]);
    await close(s.x.id);
  });

  it("clears both gates once the proposal is rejected", async () => {
    tagAc(AC_32);
    const s = await seedCrossSpecProposal();
    await rejectAcSupersession(memexId, s.commentId, { actorUserId: ownerId, channel: "mcp" });

    expect(await listDoneGateBlockers(memexId, s.x.id)).toEqual([]);
    expect(await listDoneGateBlockers(memexId, s.y.id)).toEqual([]);
  });

  it("lets X override its own gate, without clearing Y's", async () => {
    tagAc(AC_32);
    const s = await seedCrossSpecProposal();
    await updateDocStatus(memexId, s.x.id, "verify");
    const result = await overrideDoneGate(memexId, s.x.id, "Shipping X; Y's owner decides the proposal.");
    // The override says where the proposal still blocks, so X's owner does not
    // believe they cleared it.
    expect(result.stillBlocking).toEqual([s.y.handle]);

    await updateDocStatus(memexId, s.x.id, "done");
    expect(await listDoneGateBlockers(memexId, s.y.id)).toHaveLength(1);
  });

  it("does not block a Spec that neither owns the criterion nor caused the proposal", async () => {
    tagAc(AC_32);
    await seedCrossSpecProposal();
    const bystander = await seedSpec("unrelated Spec Z");
    expect(await listDoneGateBlockers(memexId, bystander.id)).toEqual([]);
  });
});

/** Run the migration's own backfill statement — not a copy of it. */
async function runBackfill() {
  const file = fileURLToPath(new URL("../../drizzle/0161_spec583_supersession_decision.sql", import.meta.url));
  const update = readFileSync(file, "utf8")
    .split("--> statement-breakpoint")
    .map((stmt) => stmt.trim())
    .find((stmt) => stmt.startsWith("UPDATE"));
  expect(update).toBeDefined();
  await db.execute(sql.raw(update!));
}

describe("spec-583 t-11 — migration 0161 backfills proposals filed before the column", () => {
  it("leaves the foreign key VALIDATED once 0162 has run (in its own transaction)", async () => {
    tagAc(AC_32);
    const rows = (await db.execute(sql`
      SELECT convalidated FROM pg_constraint
      WHERE conname = 'doc_comments_supersession_decision_id_decisions_id_fk'
    `)) as unknown as Array<{ convalidated: boolean }>;
    expect(rows).toEqual([{ convalidated: true }]);
  });

  it("copies the decision id out of the proposal body, and leaves other comments alone", async () => {
    tagAc(AC_32);
    const s = await seedCrossSpecProposal();
    const [decision] = await db.query.decisions.findMany({ where: (d, { eq: e }) => e(d.docId, s.x.id) });
    // A row as it looked before 0161: the cause only in the body.
    await db.update(docComments).set({ supersessionDecisionId: null }).where(eq(docComments.id, s.commentId));

    await runBackfill();

    const [row] = await db.select().from(docComments).where(eq(docComments.id, s.commentId));
    expect(row!.supersessionDecisionId).toBe(decision!.id);
    // And the gate sees it again from the column.
    expect((await listDoneGateBlockers(memexId, s.x.id)).map((b) => b.acId)).toEqual([s.acId]);
  });

  it("takes the fence's decision, not one quoted in the rationale before it", async () => {
    tagAc(AC_32);
    const x = await seedSpec("causing Spec X");
    const y = await seedSpec("criterion Spec Y");
    const ac = await createAc({ memexId, briefId: y.id, kind: "implementation", statement: ORIGINAL });
    const cause = await createDecision(memexId, x.id, "The real cause");
    await resolveDecision(memexId, cause.id, "Resolved.");
    // A decoy: a real decision in the same Memex, quoted the way a pasted body reads.
    const decoy = await createDecision(memexId, y.id, "A decoy");
    const { comment } = await proposeAcSupersession({
      memexId, acId: ac.id, decisionId: cause.id, proposedStatement: REPLACEMENT,
      rationale: `Supersedes the earlier proposal {"v":1,"before":"x","after":null,"decisionId":"${decoy.id}"}.`,
    });
    await db.update(docComments).set({ supersessionDecisionId: null }).where(eq(docComments.id, comment.id));

    await runBackfill();

    const [row] = await db.select().from(docComments).where(eq(docComments.id, comment.id));
    expect(row!.supersessionDecisionId).toBe(cause.id);
  });
});
