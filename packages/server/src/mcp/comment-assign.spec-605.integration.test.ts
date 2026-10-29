// spec-605 t-6: a comment (a drift item included) is assigned to one person and
// unassigned from the agent surfaces, and only ever to a member of the Memex.
//
//   ac-24  comment({ verb: 'assign', ref, user }) sets the assignee through assignComment,
//          by email or user id; comment({ verb: 'unassign', ref }) clears it; both verbs
//          are declared in the shared manifest and allowed in drift mode
//   ac-25  assignComment refuses an assignee who is not a member of the Memex (an org
//          Memex: an ACTIVE membership of its org; a personal Memex: its owner alone)
//          before it writes the assignment, the mention or any email, so the MCP verb and
//          POST /comments/:id/assign both refuse
//   ac-21, ac-23 (scope) the agent-facing outcomes those prove
//
// The tool cases go through the registered MCP tool, so what is proven is what an
// external agent meets; the in-app drift agent runs the same handler behind the mode gate.
// The email sender is replaced by a spy so every send is counted.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { operationsOf, toolManifest } from "@memex/shared";

vi.hoisted(() => {
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
  process.env.EMBEDDING_DISABLED = "1";
  return undefined;
});

const send = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("../services/email/sender.js", () => ({ getEmailSender: () => ({ send }) }));

import { db } from "../db/connection.js";
import { commentMentions, docComments, documents, memexes, namespaces, orgMemberships, users } from "../db/schema.js";
import { app } from "../app.js";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import { getToolDefinitions, isOperationAllowedInMode } from "../agent/tools.js";
import { createStandard, flagDrift } from "../services/standards.js";
import { assignComment, ASSIGNEE_NOT_MEMBER_CODE } from "../services/comment-mentions.js";
import { getOrgIdForMemex } from "../services/memexes.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { ensureUserNamespace } from "../services/user-namespaces.js";
import { bus, type ChangeEvent } from "../services/bus.js";
import { createDocDraft } from "../services/documents.js";
import { addComment } from "../services/comments.js";
import { makePersonalTestMemex, makeTestMemex } from "../services/test-helpers.js";
import { ValidationError } from "../types/errors.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-605";
const acRef = (n: number) => `${SPEC}/acs/ac-${n}`;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const run = crypto.randomUUID().slice(0, 8);

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

const text = (r: ToolResult) => r.content.map((c) => c.text).join("\n");

async function call(userId: string, tool: string, args: Record<string, unknown>): Promise<ToolResult> {
  const registry = (createMcpServer(userId) as unknown as { _registeredTools: Registry })._registeredTools;
  return registry[tool].handler(args, {} as unknown);
}

interface Person {
  id: string;
  email: string;
}

const createdUsers: string[] = [];
const createdDocIds: string[] = [];

async function person(label: string, name: string): Promise<Person> {
  const email = `s605-assign-${label}-${run}@example.test`;
  const [user] = await db
    .insert(users)
    .values({ email, name, emailVerifiedAt: new Date() } as typeof users.$inferInsert)
    .returning();
  await ensureUserNamespace(user.id);
  createdUsers.push(user.id);
  return { id: user.id, email };
}

let memexId: string;
let memexArg: string;
let stdHandle: string;
let stdSectionId: string;
let caller: Person;
let assignee: Person;
let outsider: Person;
let disabled: Person;

beforeAll(async () => {
  memexId = await makeTestMemex("s605assign");
  const orgId = await getOrgIdForMemex(memexId);
  const otherOrgId = await getOrgIdForMemex(await makeTestMemex("s605assignother"));
  if (!orgId || !otherOrgId) throw new Error("fixture memex has no org");
  const slugs = await memexSlugsById(memexId);
  if (!slugs) throw new Error("fixture memex has no slugs");
  memexArg = `${slugs.namespace}/${slugs.memex}`;

  caller = await person("caller", "Assign Caller");
  assignee = await person("assignee", "Assign Member");
  outsider = await person("outsider", "Assign Outsider");
  disabled = await person("disabled", "Assign Disabled");
  await db.insert(orgMemberships).values([
    { userId: caller.id, orgId, role: "member" },
    { userId: assignee.id, orgId, role: "member" },
    { userId: disabled.id, orgId, role: "member", status: "disabled" },
    { userId: outsider.id, orgId: otherOrgId, role: "member" },
  ]);

  const std = await createStandard(memexId, {
    title: "Assignment rules",
    sections: [{ sectionType: "names", content: "Name things plainly." }],
  });
  createdDocIds.push(std.id);
  stdHandle = std.handle!;
  stdSectionId = std.sections[0].id;
});

afterAll(async () => {
  if (createdDocIds.length) await db.delete(documents).where(inArray(documents.id, createdDocIds)).catch(() => {});
  if (createdUsers.length) await db.delete(users).where(inArray(users.id, createdUsers)).catch(() => {});
});

beforeEach(() => {
  send.mockClear();
});

/** A fresh open drift item on the fixture Standard: its row id and canonical ref. */
async function driftItem(): Promise<{ id: string; ref: string }> {
  const comment = await flagDrift(memexId, stdSectionId, `divergence ${crypto.randomUUID().slice(0, 6)}`);
  return { id: comment.id, ref: `${memexArg}/standards/${stdHandle}/comments/c-${comment.seq}` };
}

async function assigneeOf(commentId: string): Promise<string | null> {
  const [row] = await db
    .select({ assigneeUserId: docComments.assigneeUserId })
    .from(docComments)
    .where(eq(docComments.id, commentId));
  return row?.assigneeUserId ?? null;
}

async function mentionsOf(commentId: string): Promise<string[]> {
  const rows = await db
    .select({ userId: commentMentions.userId })
    .from(commentMentions)
    .where(eq(commentMentions.commentId, commentId));
  return rows.map((r) => r.userId);
}

async function captureEvents(body: () => Promise<unknown>): Promise<ChangeEvent[]> {
  const events: ChangeEvent[] = [];
  const unsub = bus.subscribe({ memexId }, (e) => events.push(e));
  try {
    await body();
  } finally {
    unsub();
  }
  return events;
}

describe("comment({ verb: 'assign' | 'unassign' }) on the agent surfaces (spec-605 t-6)", () => {
  it("assigns a drift item by email, records the mention, emails the assignee once and names them without an id", async () => {
    tagAc(acRef(24));
    tagAc(acRef(21));
    const item = await driftItem();

    const r = await call(caller.id, "comment", { verb: "assign", ref: item.ref, user: assignee.email });
    const body = text(r);
    expect(r.isError, body).toBeFalsy();
    expect(body).toContain(assignee.email);
    expect(body).toContain(item.ref);
    expect(body).not.toMatch(UUID_RE);

    expect(await assigneeOf(item.id)).toBe(assignee.id);
    expect(await mentionsOf(item.id)).toStrictEqual([assignee.id]);
    expect(send).toHaveBeenCalledTimes(1);
    expect((send.mock.calls[0]![0] as { to: string }).to).toBe(assignee.email);
  });

  it("assigns by user id, and unassign clears the assignee", async () => {
    tagAc(acRef(24));
    tagAc(acRef(21));
    const item = await driftItem();

    const assigned = await call(caller.id, "comment", { verb: "assign", ref: item.ref, user: assignee.id });
    expect(assigned.isError, text(assigned)).toBeFalsy();
    expect(text(assigned)).toContain(assignee.email);
    expect(text(assigned)).not.toMatch(UUID_RE);
    expect(await assigneeOf(item.id)).toBe(assignee.id);

    const cleared = await call(caller.id, "comment", { verb: "unassign", ref: item.ref });
    expect(cleared.isError, text(cleared)).toBeFalsy();
    expect(text(cleared)).toContain(assignee.email);
    expect(text(cleared)).not.toMatch(UUID_RE);
    expect(await assigneeOf(item.id)).toBeNull();

    // A comment with no assignee says so and records nothing.
    const events = await captureEvents(async () => {
      const again = await call(caller.id, "comment", { verb: "unassign", ref: item.ref });
      expect(again.isError, text(again)).toBeFalsy();
      expect(text(again)).toContain("had no assignee");
    });
    expect(events.filter((e) => e.entity === "comment_assignee")).toStrictEqual([]);
  });

  it("each verb names what it needs and refuses the arguments of the others", async () => {
    tagAc(acRef(24));
    const item = await driftItem();

    const noUser = await call(caller.id, "comment", { verb: "assign", ref: item.ref });
    expect(noUser.isError).toBe(true);
    expect(text(noUser)).toContain("needs `user`");

    const unassignWithUser = await call(caller.id, "comment", { verb: "unassign", ref: item.ref, user: assignee.email });
    expect(unassignWithUser.isError).toBe(true);
    expect(text(unassignWithUser)).toContain("does not take `user`");

    const assignWithContent = await call(caller.id, "comment", {
      verb: "assign",
      ref: item.ref,
      user: assignee.email,
      content: "x",
    });
    expect(assignWithContent.isError).toBe(true);
    expect(text(assignWithContent)).toContain("does not take `content`");

    for (const verb of ["add", "resolve"]) {
      const r = await call(caller.id, "comment", { verb, ref: item.ref, content: verb === "add" ? "x" : undefined, user: assignee.email });
      expect(r.isError, verb).toBe(true);
      expect(text(r)).toContain("does not take `user`");
    }

    const notAComment = await call(caller.id, "comment", {
      verb: "assign",
      ref: `${memexArg}/standards/${stdHandle}`,
      user: assignee.email,
    });
    expect(notAComment.isError).toBe(true);
    expect(text(notAComment)).toContain("expects a comment ref");

    const malformed = await call(caller.id, "comment", { verb: "assign", ref: item.ref, user: "someone" });
    expect(malformed.isError).toBe(true);
    expect(text(malformed)).toContain("email address or a user id");

    expect(await assigneeOf(item.id)).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("the manifest declares assign and unassign on comment, and drift mode admits both but still not add", () => {
    tagAc(acRef(24));
    tagAc(acRef(21));
    expect(operationsOf("comment")).toStrictEqual([
      "comment:add",
      "comment:resolve",
      "comment:assign",
      "comment:unassign",
    ]);
    const entry = toolManifest.find((e) => e.name === "comment");
    expect(entry?.args).toContain("user?");
    expect(entry?.readOnlyHint).toBe(false);

    expect(isOperationAllowedInMode("drift", "comment", { verb: "assign", ref: "r", user: "u" })).toBe(true);
    expect(isOperationAllowedInMode("drift", "comment", { verb: "unassign", ref: "r" })).toBe(true);
    expect(isOperationAllowedInMode("drift", "comment", { verb: "resolve", ref: "r" })).toBe(true);
    expect(isOperationAllowedInMode("drift", "comment", { verb: "add", ref: "r" })).toBe(false);
    expect(getToolDefinitions({ mode: "drift" }).map((t) => t.name)).toContain("comment");
  });
});

describe("a comment is assigned only to a member of the Memex's organisation (spec-605 t-6)", () => {
  it("the MCP verb refuses an outsider, a disabled member and an unknown email alike, writing and sending nothing", async () => {
    tagAc(acRef(25));
    tagAc(acRef(23));
    const item = await driftItem();

    const refusals: string[] = [];
    for (const user of [outsider.email, outsider.id, disabled.email, `s605-nobody-${run}@example.test`]) {
      const r = await call(caller.id, "comment", { verb: "assign", ref: item.ref, user });
      expect(r.isError, `${user}: ${text(r)}`).toBe(true);
      refusals.push(text(r));
    }
    // One refusal for every case, so it cannot tell a stranger's account from no account.
    expect(new Set(refusals).size).toBe(1);
    expect(refusals[0]).toContain("not a member of this Memex");
    expect(refusals[0]).not.toMatch(UUID_RE);
    expect(refusals[0]).not.toContain(outsider.email);

    expect(await assigneeOf(item.id)).toBeNull();
    expect(await mentionsOf(item.id)).toStrictEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it("assignComment refuses a non-member, an inactive membership and an unknown id before any write, event or email", async () => {
    tagAc(acRef(25));
    tagAc(acRef(23));
    const item = await driftItem();
    const ctx = { actorUserId: caller.id, channel: "rest_ui" as const };

    for (const userId of [outsider.id, disabled.id, crypto.randomUUID(), "not-an-id"]) {
      const events = await captureEvents(async () => {
        const refused = await assignComment(memexId, item.id, userId, ctx).catch((e: unknown) => e);
        expect(refused, userId).toBeInstanceOf(ValidationError);
        expect((refused as ValidationError).code).toBe(ASSIGNEE_NOT_MEMBER_CODE);
      });
      expect(events, userId).toStrictEqual([]);
    }
    expect(await assigneeOf(item.id)).toBeNull();
    expect(await mentionsOf(item.id)).toStrictEqual([]);
    expect(send).not.toHaveBeenCalled();

    // A member is still assigned, and emailed once.
    await assignComment(memexId, item.id, assignee.id, ctx);
    expect(await assigneeOf(item.id)).toBe(assignee.id);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("an inactive org membership is refused, even though the account is in the org", async () => {
    tagAc(acRef(25));
    tagAc(acRef(23));
    const item = await driftItem();
    const viaTool = await call(caller.id, "comment", { verb: "assign", ref: item.ref, user: disabled.email });
    expect(viaTool.isError).toBe(true);
    expect(text(viaTool)).toContain("not a member of this Memex");
    const viaService = await assignComment(memexId, item.id, disabled.id, { actorUserId: caller.id, channel: "rest_ui" }).catch(
      (e: unknown) => e,
    );
    expect((viaService as ValidationError).code).toBe(ASSIGNEE_NOT_MEMBER_CODE);
    expect(await assigneeOf(item.id)).toBeNull();
    expect(await mentionsOf(item.id)).toStrictEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it("on a personal Memex only its owner can be assigned", async () => {
    tagAc(acRef(25));
    tagAc(acRef(23));
    const personalId = await makePersonalTestMemex("s605assignpers");
    const [owner] = await db
      .select({ id: namespaces.ownerUserId })
      .from(memexes)
      .innerJoin(namespaces, eq(namespaces.id, memexes.namespaceId))
      .where(eq(memexes.id, personalId));
    const ownerId = owner!.id!;
    const doc = await createDocDraft(personalId, "Personal plan", "purpose", "spec");
    createdDocIds.push(doc.id);
    const comment = await addComment(personalId, doc.sections[0]!.id, "Author", "Who takes this?");
    const ctx = { actorUserId: ownerId, channel: "rest_ui" as const };

    // A member of some org, but not of this Memex: a personal Memex has no org.
    const refused = await assignComment(personalId, comment.id, assignee.id, ctx).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ValidationError);
    expect((refused as ValidationError).code).toBe(ASSIGNEE_NOT_MEMBER_CODE);
    expect(await assigneeOf(comment.id)).toBeNull();
    expect(await mentionsOf(comment.id)).toStrictEqual([]);
    expect(send).not.toHaveBeenCalled();

    await assignComment(personalId, comment.id, ownerId, ctx);
    expect(await assigneeOf(comment.id)).toBe(ownerId);
  });

  it("re-assigning the same person writes no second email, so a retried call never emails twice", async () => {
    tagAc(acRef(24));
    const item = await driftItem();
    const first = await call(caller.id, "comment", { verb: "assign", ref: item.ref, user: assignee.email });
    expect(first.isError, text(first)).toBeFalsy();
    const retried = await call(caller.id, "comment", { verb: "assign", ref: item.ref, user: assignee.email });
    expect(retried.isError, text(retried)).toBeFalsy();
    expect(await assigneeOf(item.id)).toBe(assignee.id);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("a user disabled globally is no member, even with an active membership", async () => {
    tagAc(acRef(25));
    const locked = await person("locked", "Assign Locked");
    const orgId = await getOrgIdForMemex(memexId);
    await db.insert(orgMemberships).values({ userId: locked.id, orgId: orgId!, role: "member" });
    await db.update(users).set({ status: "disabled" }).where(eq(users.id, locked.id));
    const item = await driftItem();

    const refused = await call(caller.id, "comment", { verb: "assign", ref: item.ref, user: locked.email });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("not a member of this Memex");
    expect(await assigneeOf(item.id)).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("a member named by an uppercase user id is assigned", async () => {
    tagAc(acRef(24));
    const item = await driftItem();
    const r = await call(caller.id, "comment", { verb: "assign", ref: item.ref, user: assignee.id.toUpperCase() });
    expect(r.isError, text(r)).toBeFalsy();
    expect(await assigneeOf(item.id)).toBe(assignee.id);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("POST /comments/:id/assign refuses a non-member with the service's words and writes nothing", async () => {
    tagAc(acRef(25));
    tagAc(acRef(23));
    const item = await driftItem();
    const assign = (userId: string) =>
      app.request(`/api/${memexArg}/comments/${item.id}/assign`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Host: "memex.ai",
          Authorization: `Bearer ${signSessionToken(caller.id)}`,
        },
        body: JSON.stringify({ userId }),
      });

    const refused = await assign(outsider.id);
    expect(refused.status).toBe(400);
    const body = (await refused.json()) as { error: string; code?: string };
    expect(body.code).toBe(ASSIGNEE_NOT_MEMBER_CODE);
    expect(body.error).toContain("not a member of this Memex");
    expect(await assigneeOf(item.id)).toBeNull();
    expect(await mentionsOf(item.id)).toStrictEqual([]);
    expect(send).not.toHaveBeenCalled();

    const accepted = await assign(assignee.id);
    expect(accepted.status).toBe(200);
    expect(await assigneeOf(item.id)).toBe(assignee.id);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
