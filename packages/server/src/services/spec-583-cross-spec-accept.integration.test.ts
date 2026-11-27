// spec-583 t-10 (the accept half of issue-2) — a supersession filed from another Spec.
//
// spec-583 dec-6 point 5 required a role on the criterion's Spec Y (its owner or an
// editor, the Memex admins as fallback) to accept a change filed from X. spec-651
// removed per-Spec roles — everyone in a Memex can do everything on every Spec — so
// that check is gone and its refusal tests were deleted: any member accepts, as on a
// same-Spec proposal (std-4).
//
// Two further rules from the PR #862 review:
//   • the causing decision must still be RESOLVED at accept time. Resolution is a
//     property of the act, not of the filing, so a decision reopened after the
//     proposal no longer authorises it;
//   • dec-3's closed-Spec door is same-Spec only at accept too (issue-2): a
//     cross-Spec accept on a done Y applies, and Y stays done.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import {
  acs, decisions, docComments, documents, memexes, namespaces, orgMemberships,
  specLifecycleEvents, users,
} from "../db/schema.js";
import { createAc } from "./acs.js";
import { createDecision, resolveDecision } from "./decisions.js";
import { createDocDraft, updateDocStatus } from "./documents.js";
import { makeTestMemex } from "./test-helpers.js";
import { acceptAcSupersession, proposeAcSupersession } from "./ac-supersession.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-583/acs";
const ORIGINAL = "The exporter writes one row per invoice.";
const REPLACEMENT = "The exporter writes one row per invoice LINE ITEM.";

let memexId: string;
let orgId: string;
const people: Record<"owner" | "outsider" | "admin", { id: string; name: string }> = {} as never;
const createdDocIds: string[] = [];
const createdUserIds: string[] = [];

async function makeUser(name: string) {
  const [u] = await db
    .insert(users)
    .values({ email: `${name.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@memex.ai`, name } as typeof users.$inferInsert)
    .returning();
  createdUserIds.push(u!.id);
  await db.insert(orgMemberships).values({ userId: u!.id, orgId, role: "member" });
  return { id: u!.id, name };
}

async function seedSpec(title: string, createdBy: string | undefined) {
  const doc = await createDocDraft(memexId, title, "purpose", "spec", undefined, undefined, createdBy);
  createdDocIds.push(doc.id);
  return doc;
}

/** X holds the resolved causing decision; Y holds the criterion, owned by `yOwner`. */
async function seedCrossSpec(yOwner: string | undefined, opts: { closeY?: boolean } = {}) {
  const x = await seedSpec("causing Spec X", people.outsider.id);
  const y = await seedSpec("criterion Spec Y", yOwner);
  const ac = await createAc({ memexId, briefId: y.id, kind: "implementation", statement: ORIGINAL });
  const decision = await createDecision(memexId, x.id, "Export per line item, everywhere");
  await resolveDecision(memexId, decision.id, "Per line item.");
  // Closed BEFORE the proposal: an open proposal on Y blocks Y's own done-gate.
  if (opts.closeY) {
    await updateDocStatus(memexId, y.id, "verify");
    await updateDocStatus(memexId, y.id, "done");
  }
  const { comment } = await proposeAcSupersession({
    memexId, acId: ac.id, decisionId: decision.id, proposedStatement: REPLACEMENT,
  });
  return { x, y, acId: ac.id, decisionId: decision.id, commentId: comment.id };
}

const as = (who: { id: string }) => ({ actorUserId: who.id, channel: "mcp" as const });

async function statementOf(acId: string) {
  const [ac] = await db.select().from(acs).where(eq(acs.id, acId));
  return ac!.statement;
}
async function openProposals(acId: string) {
  return db
    .select()
    .from(docComments)
    .where(and(eq(docComments.acId, acId), eq(docComments.commentType, "plan_revision"), isNull(docComments.resolvedAt)));
}
async function statusOf(briefId: string) {
  const [doc] = await db.select({ status: documents.status }).from(documents).where(eq(documents.id, briefId));
  return doc!.status;
}

beforeAll(async () => {
  memexId = await makeTestMemex("xa583");
  const [row] = await db
    .select({ orgId: namespaces.ownerOrgId })
    .from(memexes)
    .innerJoin(namespaces, eq(namespaces.id, memexes.namespaceId))
    .where(eq(memexes.id, memexId));
  orgId = row!.orgId!;
  people.owner = await makeUser("Owner of Y");
  people.outsider = await makeUser("Agent on X");
  people.admin = await makeUser("Memex Admin");
  await db.update(orgMemberships).set({ role: "administrator" }).where(eq(orgMemberships.userId, people.admin.id));
});

afterAll(async () => {
  await db.delete(specLifecycleEvents).where(eq(specLifecycleEvents.memexId, memexId)).catch(() => {});
  if (createdDocIds.length) await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
  if (createdUserIds.length) await db.delete(users).where(inArray(users.id, createdUserIds)).catch(() => {});
  const [row] = await db.select({ namespaceId: memexes.namespaceId }).from(memexes).where(eq(memexes.id, memexId)).limit(1);
  if (row) await db.delete(namespaces).where(eq(namespaces.id, row.namespaceId)).catch(() => {});
});

describe("spec-651 — a cross-Spec accept needs no role on the criterion's Spec", () => {
  it("lets a member with no tie to Y accept, and Y is not reopened (spec-583 ac-26's accept half)", async () => {
    tagAc(`${SPEC}/ac-26`);
    tagAc("mindset-prod/memex-building-itself/specs/spec-651/acs/ac-7");
    const s = await seedCrossSpec(people.owner.id);
    const before = await statusOf(s.y.id);

    const result = await acceptAcSupersession(memexId, s.commentId, as(people.outsider));

    expect(result.outcome).toBe("revised");
    expect(await statementOf(s.acId)).toBe(REPLACEMENT);
    expect(await statusOf(s.y.id)).toBe(before);
  });

  it("applies on a CLOSED Y, and Y stays closed (issue-2: the closed door is same-Spec only)", async () => {
    tagAc(`${SPEC}/ac-26`);
    tagAc(`${SPEC}/ac-3`);
    const s = await seedCrossSpec(people.owner.id, { closeY: true });
    expect(await statusOf(s.y.id)).toBe("done");

    await acceptAcSupersession(memexId, s.commentId, as(people.owner));

    expect(await statementOf(s.acId)).toBe(REPLACEMENT);
    expect(await statusOf(s.y.id)).toBe("done");
  });

  it("applies when Y has no owner at all — no admin fallback is needed", async () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-651/acs/ac-7");
    const s = await seedCrossSpec(undefined);
    await acceptAcSupersession(memexId, s.commentId, as(people.outsider));
    expect(await statementOf(s.acId)).toBe(REPLACEMENT);
  });

  it("still lets ANY member accept a same-Spec proposal (std-4 unchanged)", async () => {
    const y = await seedSpec("own change", people.owner.id);
    const ac = await createAc({ memexId, briefId: y.id, kind: "implementation", statement: ORIGINAL });
    const own = await createDecision(memexId, y.id, "Own decision");
    const { comment } = await proposeAcSupersession({ memexId, acId: ac.id, decisionId: own.id, proposedStatement: REPLACEMENT });

    await acceptAcSupersession(memexId, comment.id, as(people.outsider));
    expect(await statementOf(ac.id)).toBe(REPLACEMENT);
  });
});

describe("spec-583 t-10 — the causing decision must still be resolved at accept (dec-6 point 2)", () => {
  it("refuses once the decision was reopened after the proposal, and writes nothing", async () => {
    tagAc(`${SPEC}/ac-27`);
    const s = await seedCrossSpec(people.owner.id);
    await db.update(decisions).set({ status: "open" }).where(eq(decisions.id, s.decisionId));

    await expect(acceptAcSupersession(memexId, s.commentId, as(people.owner))).rejects.toThrow(/resolved/);
    expect(await statementOf(s.acId)).toBe(ORIGINAL);
    expect(await openProposals(s.acId)).toHaveLength(1);
  });
});
