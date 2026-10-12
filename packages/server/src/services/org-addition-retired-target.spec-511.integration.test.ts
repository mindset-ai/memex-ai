// spec-511 t-13: an Org scaffold addition stores its target tool by NAME, and the
// nudge matcher compared that name to the dispatching tool's name. Folding
// create_task into task(verb: "create") would have made an enabled addition that
// targets create_task stop firing, with nothing to say so (the gate script found one
// such row in prod). The matcher now reads a retired name through the alias table:
// create_task means task:create, so it fires on that verb and on no sibling.

import { randomUUID } from "node:crypto";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { memexes, namespaces, orgs, orgMemberships, documents, tasks, users, orgScaffoldAdditions } from "../db/schema.js";
import { createMcpServer } from "../mcp/tools.js";
import { createDocDraft } from "./documents.js";
import { createOrgScaffoldAddition } from "./scaffold-additions.js";
import { splitToolResult } from "../mcp/footer-delimiter.js";

const AC_ALIAS = "mindset-prod/memex-building-itself/specs/spec-511/acs/ac-11";

const created = { users: [] as string[], memexes: [] as string[], docs: [] as string[], scaffolds: [] as string[] };

afterAll(async () => {
  if (created.scaffolds.length)
    await db.delete(orgScaffoldAdditions).where(inArray(orgScaffoldAdditions.id, created.scaffolds)).catch(() => {});
  if (created.docs.length) {
    await db.delete(tasks).where(inArray(tasks.docId, created.docs)).catch(() => {});
    await db.delete(documents).where(inArray(documents.id, created.docs)).catch(() => {});
  }
  if (created.memexes.length) await db.delete(memexes).where(inArray(memexes.id, created.memexes)).catch(() => {});
  if (created.users.length) await db.delete(users).where(inArray(users.id, created.users)).catch(() => {});
});

interface ToolResult { isError?: boolean; content: Array<{ type: string; text: string }> }

async function callTool(
  userId: string,
  name: string,
  args: Record<string, unknown>,
  sessionId?: string,
): Promise<ToolResult> {
  const server = createMcpServer(userId, undefined, sessionId);
  const registry = (
    server as unknown as { _registeredTools: Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }> }
  )._registeredTools;
  const tool = registry[name];
  if (!tool) throw new Error(`Tool not registered: ${name}`);
  return await tool.handler(args, {} as unknown);
}

let userId: string;
let orgId: string;
let specRef: string;
let oldName: string;
let newName: string;

beforeAll(async () => {
  const sub = `s511oa-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`.toLowerCase();
  const [u] = await db.insert(users).values({ email: `${sub}@memex.ai` } as never).returning();
  created.users.push(u.id);
  userId = u.id;
  const [ns] = await db.insert(namespaces).values({ slug: sub, kind: "org" }).returning();
  const [org] = await db.insert(orgs).values({ namespaceId: ns.id, name: `T ${sub}` }).returning();
  orgId = org.id;
  await db.update(namespaces).set({ ownerOrgId: org.id }).where(eq(namespaces.id, ns.id));
  const [mx] = await db.insert(memexes).values({ namespaceId: ns.id, slug: "main", name: `T ${sub}` }).returning();
  created.memexes.push(mx.id);
  await db.insert(orgMemberships).values({ userId: u.id, orgId: org.id, role: "administrator" });
  const doc = await createDocDraft(mx.id, "Retired target", "Purpose.", "spec");
  created.docs.push(doc.id);
  await db.update(documents).set({ status: "build" }).where(eq(documents.id, doc.id));
  specRef = `${ns.slug}/main/specs/${doc.handle}`;
  oldName = await addition("create_task");
  newName = await addition("task");
});

async function addition(tool: string): Promise<string> {
  const sentinel = `ORG-${tool}-${Math.random().toString(36).slice(2, 10)}`;
  const row = await createOrgScaffoldAddition({
    orgId,
    authorId: userId,
    target: { tool },
    text: sentinel,
    rationale: "spec-511 t-13 fixture.",
    enabled: true,
  });
  created.scaffolds.push(row.id);
  return sentinel;
}

// A session id gives the call a cadence key, which is what prod MCP calls carry:
// the guidance then composes on the cadenced path, not the stateless fallback.
// A fresh session per call, so every block is on first sight and emitted in full.
async function footerOf(args: Record<string, unknown>, withSession: boolean): Promise<string> {
  const res = await callTool(userId, "task", { ...args, verbose: true }, withSession ? randomUUID() : undefined);
  expect(res.isError, res.content.map((c) => c.text).join("\n")).toBeFalsy();
  return splitToolResult(res.content.map((c) => c.text).join("\n")).footer ?? "";
}

describe("an Org addition that targets a folded tool name keeps firing", () => {
  it.each([
    ["a stateless call", false],
    ["an MCP session (cadenced path)", true],
  ])("on %s: create_task fires on task(verb: create) and not on update; `task` fires on both", async (_label, withSession) => {
    tagAc(AC_ALIAS);
    tagAc("mindset-prod/memex-building-itself/specs/spec-511/acs/ac-3"); // an Org's own added guidance keeps working (scope)
    // The additions are shared across cases (the Org-blocks read is cached, so
    // rows recreated per case would be read stale); only the task resets.
    await db.delete(tasks).where(eq(tasks.docId, created.docs[0]));

    const onCreate = await footerOf({ verb: "create", ref: specRef, title: "T", description: "D" }, withSession);
    // The positive control first: the footer carries Org additions at all.
    expect(onCreate).toContain(newName);
    expect(onCreate).toContain(oldName);

    const [row] = await db.select().from(tasks).where(eq(tasks.docId, created.docs[0]));
    const onUpdate = await footerOf({ verb: "update", ref: `${specRef}/tasks/t-${row.seq}`, title: "T2" }, withSession);
    expect(onUpdate).toContain(newName);
    expect(onUpdate).not.toContain(oldName);
  });
});
