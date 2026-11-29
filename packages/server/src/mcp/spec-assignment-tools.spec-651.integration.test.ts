// Integration tests for the Spec assignment + checkout verbs on MCP, exercised
// end-to-end through the real createMcpServer registry against Postgres.
//
// spec-118 shipped them as their own tools; spec-511 t-11 folded them into `role`;
// spec-651 removed per-Spec roles and the `role` tool, and moved assign / unassign /
// claim / unclaim onto `spec` unchanged. Here we prove that:
//   - spec(verb: assign / unassign) assigns and unassigns (spec-118 ac-12),
//   - assigning emits a doc_assignee event on the unified bus (spec-118 ac-20),
//   - unassigning yourself sticks: the verb is exempt from auto-assignment (spec-651 ac-5),
//   - a plain member — never the creator, with no promotion — edits the Spec (spec-651 ac-1),
//   - there is no `role` tool, and the retired names answer honestly (spec-651 ac-3 / ac-5).

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db } from "../db/connection.js";
import {
  memexes,
  namespaces,
  orgs,
  orgMemberships,
  documents,
  docAssignees,
  users,
} from "../db/schema.js";
import { createMcpServer } from "./tools.js";
import { createDocDraft, getDoc } from "../services/documents.js";
import { listAssignees } from "../services/doc-assignees.js";
import { bus, type ChangeEvent } from "../services/bus.js";
import { resolveRetiredCall } from "@memex/shared";
import { tagAc } from "@memex-ai-ac/vitest";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-118/acs/ac-${n}`;
const AC651 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-651/acs/ac-${n}`;

const created = {
  users: [] as string[],
  memexes: [] as string[],
  docs: [] as string[],
};

afterAll(async () => {
  if (created.docs.length) {
    await db.delete(docAssignees).where(inArray(docAssignees.docId, created.docs)).catch(() => {});
    await db.delete(documents).where(inArray(documents.id, created.docs)).catch(() => {});
  }
  if (created.memexes.length) {
    await db.delete(memexes).where(inArray(memexes.id, created.memexes)).catch(() => {});
  }
  if (created.users.length) {
    await db.delete(users).where(inArray(users.id, created.users)).catch(() => {});
  }
});

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
interface RegisteredToolLike {
  handler: (args: Record<string, unknown>, extra: unknown) => Promise<ToolResult> | ToolResult;
}

async function callTool(
  userId: string,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const server = createMcpServer(userId);
  const registry = (
    server as unknown as { _registeredTools: Record<string, RegisteredToolLike> }
  )._registeredTools;
  const tool = registry[name];
  if (!tool) throw new Error(`Tool not registered: ${name}`);
  return await tool.handler(args, {} as unknown);
}

async function setupActor(prefix: string) {
  const sub = `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    .toLowerCase()
    .slice(0, 39);
  const [owner] = await db
    .insert(users)
    .values({ email: `mcp-roles-${sub}@memex.ai` } as typeof users.$inferInsert)
    .returning();
  created.users.push(owner.id);
  const [ns] = await db
    .insert(namespaces)
    .values({ slug: sub, kind: "org" } as typeof namespaces.$inferInsert)
    .returning();
  const [org] = await db
    .insert(orgs)
    .values({ namespaceId: ns.id, name: `Test ${sub}` } as typeof orgs.$inferInsert)
    .returning();
  await db.update(namespaces).set({ ownerOrgId: org.id }).where(eq(namespaces.id, ns.id));
  const [mx] = await db
    .insert(memexes)
    .values({ name: `Test ${sub}`, slug: "main", namespaceId: ns.id } as typeof memexes.$inferInsert)
    .returning();
  created.memexes.push(mx.id);
  await db
    .insert(orgMemberships)
    .values({ userId: owner.id, orgId: org.id, role: "administrator" } as typeof orgMemberships.$inferInsert);

  // A second org member to be the target of promote/assign verbs.
  const [member] = await db
    .insert(users)
    .values({ email: `mcp-roles-member-${sub}@memex.ai` } as typeof users.$inferInsert)
    .returning();
  created.users.push(member.id);
  await db
    .insert(orgMemberships)
    .values({ userId: member.id, orgId: org.id, role: "member" } as typeof orgMemberships.$inferInsert);

  return { owner, member, slug: ns.slug, memexId: mx.id };
}

let actor: Awaited<ReturnType<typeof setupActor>>;

beforeAll(async () => {
  actor = await setupActor("roles");
});

async function makeSpec(title: string): Promise<{ id: string; ref: string }> {
  // Created by the owner; the member is just another member of the Memex.
  const doc = await createDocDraft(actor.memexId, title, "purpose", "spec", undefined, undefined, actor.owner.id);
  created.docs.push(doc.id);
  return { id: doc.id, ref: `${actor.slug}/main/specs/${doc.handle}` };
}

describe("spec-651: assignment and checkout are verbs of `spec`", () => {
  it("spec(verb: assign) assigns a member, and unassign reverses it (spec-118 ac-12)", async () => {
    tagAc(AC(12));
    tagAc(AC651(5));
    const spec = await makeSpec("Assign Spec");

    const res = await callTool(actor.owner.id, "spec", { verb: "assign",
      ref: spec.ref,
      user: actor.member.email,
    });
    expect(res.isError).toBeFalsy();
    // std-10: terse output names the assignee by email, never a raw UUID.
    expect(res.content[0].text).toContain(`assigned=${actor.member.email}`);
    expect(res.content[0].text).not.toContain(actor.member.id);
    const assignees = await listAssignees(actor.memexId, spec.id);
    expect(assignees.map((a) => a.userId)).toContain(actor.member.id);

    const un = await callTool(actor.owner.id, "spec", { verb: "unassign",
      ref: spec.ref,
      user: actor.member.email,
    });
    expect(un.isError).toBeFalsy();
    const after = await listAssignees(actor.memexId, spec.id);
    expect(after.map((a) => a.userId)).not.toContain(actor.member.id);
  });

  it("spec(verb: assign) emits a doc_assignee 'created' event on the unified bus (spec-118 ac-20)", async () => {
    tagAc(AC(20));
    const spec = await makeSpec("Assign Bus Spec");
    const events: ChangeEvent[] = [];
    const unsub = bus.subscribe(
      { memexId: actor.memexId, entity: "doc_assignee" },
      (e) => events.push(e),
    );
    try {
      await callTool(actor.owner.id, "spec", { verb: "assign", ref: spec.ref, user: actor.member.email });
    } finally {
      unsub();
    }
    const created = events.find((e) => e.docId === spec.id && e.action === "created");
    expect(created, "expected a doc_assignee created event for the assigned Spec").toBeDefined();
    expect(created!.entity).toBe("doc_assignee");
  });

  it("spec(verb: assign) self-assigns the caller when user is omitted", async () => {
    tagAc(AC(12));
    const spec = await makeSpec("Self Assign Spec");
    const res = await callTool(actor.member.id, "spec", { verb: "assign", ref: spec.ref });
    expect(res.isError).toBeFalsy();
    // Self-assign renders "(you)" rather than echoing the caller's UUID (std-10).
    expect(res.content[0].text).toContain("assigned=");
    expect(res.content[0].text).not.toContain(actor.member.id);
    const assignees = await listAssignees(actor.memexId, spec.id);
    expect(assignees.map((a) => a.userId)).toContain(actor.member.id);
  });

  it("unassigning yourself sticks — the verb is exempt from auto-assignment (ac-5)", async () => {
    tagAc(AC651(5));
    const spec = await makeSpec("Self Unassign Spec");
    await callTool(actor.member.id, "spec", { verb: "assign", ref: spec.ref });
    const un = await callTool(actor.member.id, "spec", { verb: "unassign", ref: spec.ref, user: actor.member.id });
    expect(un.isError).toBeFalsy();
    const after = await listAssignees(actor.memexId, spec.id);
    expect(after.map((a) => a.userId), "auto-assignment must not undo the unassign").not.toContain(actor.member.id);
  });

  it("a plain member edits a Spec it did not create, with no promotion step (ac-1)", async () => {
    tagAc(AC651(1));
    tagAc(AC651(4));
    const spec = await makeSpec("Anyone Edits Spec");
    // The member never created it, was never assigned and was never promoted.
    const res = await callTool(actor.member.id, "spec", { verb: "update", ref: spec.ref, title: "Renamed by a member" });
    expect(res.isError, res.content[0].text).toBeFalsy();
    expect((await getDoc(actor.memexId, spec.id)).title).toBe("Renamed by a member");
    // The mutating call auto-assigned them (doc_assignees) — the only per-Spec "who" left.
    const assignees = await listAssignees(actor.memexId, spec.id);
    expect(assignees.map((a) => a.userId)).toContain(actor.member.id);
  });

  // `user` is optional on the schema (assign / claim need none), so unassign, which
  // does need it, refuses without it — before any write.
  it("spec(verb: unassign) without `user` is refused, changing nothing", async () => {
    const spec = await makeSpec("Missing User Spec");
    const res = await callTool(actor.owner.id, "spec", { verb: "unassign", ref: spec.ref });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/needs `user`/);
  });

  it("the other spec verbs refuse `user`", async () => {
    const spec = await makeSpec("User Refused Spec");
    const res = await callTool(actor.owner.id, "spec", { verb: "claim", ref: spec.ref, user: actor.member.email });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/does not take `user`/);
  });

  it("there is no role tool, and the retired role names answer honestly (ac-3)", async () => {
    tagAc(AC651(3));
    tagAc(AC651(5));
    const server = createMcpServer(actor.owner.id);
    const registry = (server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools;
    expect(Object.keys(registry)).not.toContain("role");
    expect(resolveRetiredCall("role", { verb: "claim", ref: "x/y/specs/spec-1" })).toMatchObject({
      kind: "dispatch",
      tool: "spec",
      arguments: { verb: "claim" },
    });
    expect(resolveRetiredCall("set_spec_role", {})).toMatchObject({ kind: "removed" });
    expect(resolveRetiredCall("get_spec_roles", {})).toMatchObject({ kind: "removed" });
    const get = await callTool(actor.owner.id, "get", { view: "roles", ref: `${actor.slug}/main/specs/spec-1` });
    expect(get.isError).toBe(true);
  });
});
