// spec-511's "your memex-checkout plugin is out of date" notice, RETIRED.
//
// It told a user to update when their hook key had phoned home in the last 30 days
// without reporting version 0.3.0+. Only the plugin's hooks reported a version, and
// memex-checkout 0.5.0 removed the hooks (Anthropic's plugin directory accepts command
// hooks only from Verified organizations), so an up-to-date user's last report stayed
// the old 0.2.0 one and the notice could never clear. This pins its removal over the
// real /mcp endpoint, using exactly that user's data.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { randomBytes, createHash, randomUUID } from "node:crypto";
import { app } from "../app.js";
import { db } from "../db/connection.js";
import { users, mcpTokens, namespaces, memexes, memexHookKeys } from "../db/schema.js";

const created = { tokens: [] as string[], users: [] as string[], namespaces: [] as string[] };
afterAll(async () => {
  for (const id of created.tokens) await db.delete(mcpTokens).where(eq(mcpTokens.id, id)).catch(() => {});
  if (created.users.length)
    await db.delete(memexHookKeys).where(inArray(memexHookKeys.createdByUserId, created.users)).catch(() => {});
  if (created.namespaces.length)
    await db.delete(namespaces).where(inArray(namespaces.id, created.namespaces)).catch(() => {});
  for (const id of created.users) await db.delete(users).where(eq(users.id, id)).catch(() => {});
});

async function mintUser(pluginVersion: string | null): Promise<{ token: string; memex: string }> {
  const sub = `pun-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`.toLowerCase();
  const [u] = await db.insert(users).values({ email: `${sub}@memex.ai` } as never).returning();
  created.users.push(u.id);
  const [ns] = await db.insert(namespaces).values({ slug: sub, kind: "user", ownerUserId: u.id } as never).returning();
  created.namespaces.push(ns.id);
  await db.insert(memexes).values({ name: "Personal", slug: "personal", namespaceId: ns.id } as never);
  const token = `mxt_${randomBytes(24).toString("hex")}`;
  const [tok] = await db
    .insert(mcpTokens)
    .values({
      userId: u.id,
      label: "plugin-notice-test",
      tokenHash: createHash("sha256").update(token).digest("hex"),
      prefix: token.slice(0, 12),
    } as never)
    .returning();
  created.tokens.push(tok.id);
  // The hook key the plugin phones home with, last used today.
  await db.insert(memexHookKeys).values({
    name: "test",
    hashedKey: randomUUID(),
    prefix: "mxh_test",
    createdByUserId: u.id,
    lastPluginVersion: pluginVersion,
    lastUsedAt: sql`now()`,
    lastPhonehomeAt: sql`now()`,
  } as never);
  return { token, memex: `${sub}/personal` };
}

async function firstText(token: string, session: string, memex: string): Promise<string> {
  const res = await app.request("/mcp", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "Mcp-Session-Id": session,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_docs", arguments: { memex } } }),
  });
  const text = await res.text();
  const data = text.split("\n").find((l) => l.startsWith("data: "));
  const body = JSON.parse(data ? data.slice(6) : text) as { result?: { content?: Array<{ text: string }> } };
  return body.result?.content?.[0]?.text ?? "";
}

describe("spec-511 notice retired: no out-of-date plugin notice on /mcp", () => {
  let stale: { token: string; memex: string };
  let current: { token: string; memex: string };
  beforeAll(async () => {
    stale = await mintUser(null); // last report from a 0.2.0 plugin, today
    current = await mintUser("0.3.0");
  });

  it("a user whose last plugin report carried no version is not told to update", async () => {
    const text = await firstText(stale.token, `pun-${randomUUID()}`, stale.memex);
    expect(text).not.toContain("memex-checkout plugin");
    expect(text).not.toContain("claude plugin update");
  });

  it("nor is a user whose plugin reported a version", async () => {
    const text = await firstText(current.token, `pun-${randomUUID()}`, current.memex);
    expect(text).not.toContain("memex-checkout plugin");
  });
});
