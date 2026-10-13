// spec-511 t-17 (issue-4): a call the app.ts intercept refuses never reaches the
// telemetry wrap in mcp/tools.ts, so it wrote no mcp_tool_calls row. Those refusals
// are the likeliest stale-client traffic, which is exactly what the alias hit rate
// (t-16, the deprecation window N) must count. Each refusal kind now writes one row:
// the called name (and the retired name, when it was one), the operation it meant,
// and an error reading `ValidationError (intercept: <kind>): <message>`, so the gate
// counts it as a refusal and a query can split it by kind.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, desc, eq, inArray } from "drizzle-orm";
import { randomBytes, createHash } from "node:crypto";
import { tagAc } from "@memex-ai-ac/vitest";
import { app } from "../app.js";
import { db } from "../db/connection.js";
import { users, mcpTokens, mcpToolCalls, namespaces, memexes } from "../db/schema.js";

const AC_REFUSAL_TELEMETRY = "mindset-prod/memex-building-itself/specs/spec-511/acs/ac-33";

const created = { tokens: [] as string[], users: [] as string[], namespaces: [] as string[] };
let token: string;
let userId: string;
let memex: string;
let spec: string;

async function mintTestUser(): Promise<void> {
  const sub = `irt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`.toLowerCase();
  const [u] = await db.insert(users).values({ email: `${sub}@memex.ai` } as never).returning();
  created.users.push(u.id);
  const [ns] = await db.insert(namespaces).values({ slug: sub, kind: "user", ownerUserId: u.id } as never).returning();
  created.namespaces.push(ns.id);
  await db.insert(memexes).values({ name: "Personal", slug: "personal", namespaceId: ns.id } as never);
  const raw = `mxt_${randomBytes(24).toString("hex")}`;
  const [tok] = await db
    .insert(mcpTokens)
    .values({
      userId: u.id,
      label: "intercept-refusal-telemetry",
      tokenHash: createHash("sha256").update(raw).digest("hex"),
      prefix: raw.slice(0, 12),
    } as never)
    .returning();
  created.tokens.push(tok.id);
  token = raw;
  userId = u.id;
  memex = `${sub}/personal`;
}

async function call(name: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }> {
  const res = await app.request("/mcp", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: args } }),
  });
  expect(res.status).toBe(200);
  const text = await res.text();
  const data = text.split("\n").find((line) => line.startsWith("data: "));
  const body = JSON.parse(data ? data.slice(6) : text) as {
    result?: { isError?: boolean; content?: Array<{ text: string }> };
  };
  return { isError: !!body.result?.isError, text: body.result?.content?.[0]?.text ?? "" };
}

/** Rows this user wrote for `toolName`, polled until `count` exist: the dispatched
 *  path logs after it answers, so a row may land a moment after the response [std-37]. */
async function rowsFor(toolName: string, count: number) {
  for (let i = 0; i < 40; i++) {
    const rows = await db
      .select()
      .from(mcpToolCalls)
      .where(and(eq(mcpToolCalls.userId, userId), eq(mcpToolCalls.toolName, toolName)));
    if (rows.length >= count) return rows;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return db.select().from(mcpToolCalls).where(and(eq(mcpToolCalls.userId, userId), eq(mcpToolCalls.toolName, toolName)));
}

/** The newest row this user wrote. */
async function lastRow() {
  const [row] = await db
    .select()
    .from(mcpToolCalls)
    .where(eq(mcpToolCalls.userId, userId))
    .orderBy(desc(mcpToolCalls.createdAt))
    .limit(1);
  return row;
}

beforeAll(async () => {
  await mintTestUser();
  const doc = await call("create_doc", { memex, title: "Refusal fixture", purpose: "Exercise intercept refusals." });
  expect(doc.isError, doc.text).toBe(false);
  spec = doc.text.match(new RegExp(`${memex}/specs/spec-\\d+`))![0];
});

afterAll(async () => {
  if (created.users.length) await db.delete(mcpToolCalls).where(inArray(mcpToolCalls.userId, created.users)).catch(() => {});
  for (const id of created.tokens) await db.delete(mcpTokens).where(eq(mcpTokens.id, id)).catch(() => {});
  if (created.namespaces.length)
    await db.delete(namespaces).where(inArray(namespaces.id, created.namespaces)).catch(() => {});
  for (const id of created.users) await db.delete(users).where(eq(users.id, id)).catch(() => {});
});

describe("a call the intercept refuses writes one telemetry row (spec-511 t-17, issue-4)", () => {
  it.each([
    {
      kind: "removed",
      name: "find_symbol",
      args: () => ({ query: "x" }),
      row: { toolName: "find_symbol", retiredName: "find_symbol", resource: null, verb: null },
    },
    {
      kind: "argument-name",
      name: "create_task",
      args: () => ({ docId: "x", title: "T", description: "D" }),
      row: { toolName: "task", retiredName: "create_task", resource: "task", verb: "create" },
    },
    {
      kind: "argument-name",
      name: "get_doc",
      args: () => ({ docId: "x" }),
      row: { toolName: "get_doc", retiredName: null, resource: "doc", verb: "get" },
    },
    {
      kind: "phase-value",
      name: "spec",
      args: () => ({ verb: "update", ref: spec, status: "plan" }),
      row: { toolName: "spec", retiredName: null, resource: "spec", verb: "update" },
    },
    {
      kind: "alias-arguments",
      name: "create_task",
      args: () => ({ title: "T", description: "D" }),
      row: { toolName: "task", retiredName: "create_task", resource: "task", verb: "create" },
    },
  ])("$kind: $name", async ({ kind, name, args, row }) => {
    tagAc(AC_REFUSAL_TELEMETRY);
    const before = (await rowsFor(row.toolName, 0)).length;
    const res = await call(name, args());
    expect(res.isError, res.text).toBe(true);

    const rows = await rowsFor(row.toolName, before + 1);
    expect(rows.length - before, "no telemetry row was written for the refusal").toBe(1);
    const after = await lastRow();
    expect(after).toMatchObject(row);
    expect(after!.error).toMatch(new RegExp(`^ValidationError \\(intercept: ${kind}\\): `));
    // The row carries the message the caller got (minus the alias notice), not a stand-in.
    expect(res.text).toContain(after!.error!.replace(/^ValidationError \(intercept: [a-z-]+\): /, "").slice(0, 60));
  });

  it("an alias refusal logs the TRANSLATED arguments, as its dispatched twin does (#839 review L1)", async () => {
    tagAc(AC_REFUSAL_TELEMETRY);
    const before = (await rowsFor("ac", 0)).length;
    const res = await call("link_ac_to_decision", { ac_ref: `${spec}/acs/ac-1`, decision_ref: `${spec}/decisions/dec-1`, docId: "x" });
    expect(res.isError, res.text).toBe(true);
    await rowsFor("ac", before + 1);
    const row = await lastRow();
    expect(row).toMatchObject({ toolName: "ac", retiredName: "link_ac_to_decision", verb: "link" });
    // One identity for an aliased call and its direct twin: `ref`, never `ac_ref`.
    expect(row!.argsJson).toMatchObject({ ref: `${spec}/acs/ac-1`, verb: "link" });
    expect(row!.argsJson).not.toHaveProperty("ac_ref");
  });

  it("a call the intercept lets through still writes its one row", async () => {
    tagAc(AC_REFUSAL_TELEMETRY);
    const before = (await rowsFor("get_doc", 0)).length;
    const res = await call("get_doc", { ref: spec });
    expect(res.isError, res.text).toBe(false);
    expect((await rowsFor("get_doc", before + 1)).length - before).toBe(1);
  });
});
