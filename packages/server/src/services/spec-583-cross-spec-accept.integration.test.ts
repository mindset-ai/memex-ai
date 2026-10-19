// spec-583 t-10 (dec-6 point 5, plus the accept half of issue-2) — who may accept a
// supersession filed from another Spec.
//
// A proposal filed under X/dec-N rewrites a criterion that belongs to Y. Without a
// check, an agent on X could file it and someone on X could accept their own change
// to Y. So a cross-Spec accept needs a role on Y — its owner (the user who created it)
// or an editor. When Y has neither, which happens on old closed Specs, the Memex's
// admins are the fallback, and the refusal names them. A same-Spec accept still needs
// no Spec role: org membership is the access model (std-4), unchanged.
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
  acs, decisions, docComments, docMembers, documents, memexes, namespaces, orgMemberships,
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

describe("spec-583 t-10 — a cross-Spec accept needs a role on the criterion's Spec (ac-30)", () => {
  it("refuses a user with no role on Y, naming Y and its role holders, and writes nothing", async () => {
    tagAc(`${SPEC}/ac-30`);
    const s = await seedCrossSpec(people.owner.id);

    const err = await acceptAcSupersession(memexId, s.commentId, as(people.outsider)).catch((e: Error) => e);

    expect((err as Error).name).toBe("ValidationError");
    expect((err as Error).message).toContain(s.y.handle);
    expect((err as Error).message).toContain(people.owner.name);
    expect(await statementOf(s.acId)).toBe(ORIGINAL);
    expect(await openProposals(s.acId)).toHaveLength(1);
  });

  it("refuses a caller with no user at all", async () => {
    tagAc(`${SPEC}/ac-30`);
    const s = await seedCrossSpec(people.owner.id);
    await expect(acceptAcSupersession(memexId, s.commentId, { channel: "server" })).rejects.toThrow(/role on/);
    expect(await statementOf(s.acId)).toBe(ORIGINAL);
  });

  it("lets Y's owner accept, and Y is not reopened (ac-26's accept half)", async () => {
    tagAc(`${SPEC}/ac-30`);
    tagAc(`${SPEC}/ac-26`);
    const s = await seedCrossSpec(people.owner.id);
    const before = await statusOf(s.y.id);

    const result = await acceptAcSupersession(memexId, s.commentId, as(people.owner));

    expect(result.outcome).toBe("revised");
    expect(await statementOf(s.acId)).toBe(REPLACEMENT);
    expect(await statusOf(s.y.id)).toBe(before);
  });

  it("lets an editor of Y accept who is not its owner", async () => {
    tagAc(`${SPEC}/ac-30`);
    const s = await seedCrossSpec(people.owner.id);
    const editor = await makeUser("Editor of Y");
    await db.insert(docMembers).values({ memexId, docId: s.y.id, userId: editor.id, role: "editor" });

    await acceptAcSupersession(memexId, s.commentId, as(editor));
    expect(await statementOf(s.acId)).toBe(REPLACEMENT);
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

  it("names the Memex admins when Y has no role holder, and lets an admin accept", async () => {
    tagAc(`${SPEC}/ac-30`);
    const s = await seedCrossSpec(undefined);
    // Precondition: Y really has no owner and no editor.
    expect(await db.select().from(docMembers).where(eq(docMembers.docId, s.y.id))).toHaveLength(0);

    const err = await acceptAcSupersession(memexId, s.commentId, as(people.outsider)).catch((e: Error) => e);
    expect((err as Error).message).toMatch(/no owner or editor/);
    expect((err as Error).message).toContain(people.admin.name);
    expect(await statementOf(s.acId)).toBe(ORIGINAL);

    await acceptAcSupersession(memexId, s.commentId, as(people.admin));
    expect(await statementOf(s.acId)).toBe(REPLACEMENT);
  });

  it("skips a holder who has left the org, so the admin fallback still applies", async () => {
    tagAc(`${SPEC}/ac-30`);
    const departed = await makeUser("Departed owner");
    const s = await seedCrossSpec(departed.id);
    await db.update(orgMemberships).set({ status: "disabled" }).where(eq(orgMemberships.userId, departed.id));

    const err = await acceptAcSupersession(memexId, s.commentId, as(people.outsider)).catch((e: Error) => e);
    expect((err as Error).message).toMatch(/no owner or editor who is still a member/);
    expect((err as Error).message).toContain(people.admin.name);
    expect((err as Error).message).not.toContain(departed.name);

    // The departed owner cannot accept either.
    await expect(acceptAcSupersession(memexId, s.commentId, as(departed))).rejects.toThrow(/Memex admins/);
    await acceptAcSupersession(memexId, s.commentId, as(people.admin));
    expect(await statementOf(s.acId)).toBe(REPLACEMENT);
  });

  it("does not count a reviewer row as a role", async () => {
    tagAc(`${SPEC}/ac-30`);
    const s = await seedCrossSpec(people.owner.id);
    await db.insert(docMembers).values({ memexId, docId: s.y.id, userId: people.outsider.id, role: "reviewer" });

    await expect(acceptAcSupersession(memexId, s.commentId, as(people.outsider))).rejects.toThrow(/Owner of Y/);
    expect(await statementOf(s.acId)).toBe(ORIGINAL);
  });

  it("still lets ANY member accept a same-Spec proposal (std-4 unchanged)", async () => {
    tagAc(`${SPEC}/ac-30`);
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
