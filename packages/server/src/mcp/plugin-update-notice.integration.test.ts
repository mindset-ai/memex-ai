// spec-658 — the stale memex-checkout notice, narrowed.
//
// spec-511's notice ("your memex-checkout plugin is out of date") was retired in
// 40132524: it fired on a version-LESS report, and memex-checkout 0.5.0 removed the
// hooks that report a version, so a current user kept a stale report and was nagged.
// The narrow notice keys on what only a stale install can produce: a hook key whose
// LAST report named 0.3.x or 0.4.x, phoned home within 30 days. Those installs can
// never be updated (memex-checkout left every marketplace when it became `memex`), so
// the notice tells the person to uninstall it and install `memex` — once per session.
// Pinned over the real /mcp endpoint.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { randomBytes, createHash, randomUUID } from "node:crypto";
import { app } from "../app.js";
import { db } from "../db/connection.js";
import { tagAc } from "@memex-ai-ac/vitest";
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

const SPEC = "mindset-prod/memex-building-itself/specs/spec-658";
const AC_3 = `${SPEC}/acs/ac-3`;
const AC_5 = `${SPEC}/acs/ac-5`;

type HookKey = { version: string | null; phonedHomeDaysAgo?: number; revoked?: boolean } | "none";

async function mintUser(hook: HookKey): Promise<{ token: string; memex: string }> {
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
  // The hook key the plugin phones home with.
  if (hook !== "none") {
    const ago = hook.phonedHomeDaysAgo ?? 0;
    await db.insert(memexHookKeys).values({
      name: "test",
      hashedKey: randomUUID(),
      prefix: "mxh_test",
      createdByUserId: u.id,
      lastPluginVersion: hook.version,
      lastUsedAt: sql`now() - (${ago} || ' days')::interval`,
      lastPhonehomeAt: sql`now() - (${ago} || ' days')::interval`,
      ...(hook.revoked ? { revokedAt: sql`now()` } : {}),
    } as never);
  }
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

const UNINSTALL = "claude plugin uninstall memex-checkout@memex";
const INSTALL = "claude plugin install memex@memex";
const hasNotice = (text: string) => text.includes(UNINSTALL);

describe("spec-658 stale memex-checkout installs are told, once per session, to move to memex", () => {
  for (const version of ["0.3.0", "0.4.2"]) {
    it(`a user whose plugin last reported ${version} is told once per session, with the exact commands`, async () => {
      tagAc(AC_3);
      tagAc(AC_5);
      const user = await mintUser({ version });
      const session = `pun-${randomUUID()}`;
      const first = await firstText(user.token, session, user.memex);
      expect(first).toContain(UNINSTALL);
      expect(first).toContain("claude plugin marketplace update memex");
      expect(first).toContain(INSTALL);
      expect(first).toContain("/reload-plugins");
      // It leads the response; the tool's own result still follows it.
      expect(first.startsWith("Memex: ")).toBe(true);
      // Plain words, and no role-as-permission phrasing (spec-655's guard).
      for (const banned of ["owner or an editor", "needs a role", "role on the"]) {
        expect(first).not.toContain(banned);
      }

      const second = await firstText(user.token, session, user.memex);
      expect(hasNotice(second)).toBe(false);

      // A new session is told again — losing it is recoverable.
      const nextSession = await firstText(user.token, `pun-${randomUUID()}`, user.memex);
      expect(hasNotice(nextSession)).toBe(true);
    });
  }

  const never: Array<[string, HookKey]> = [
    ["a plugin that reported no version (0.2.x, or 0.5.0+ whose old report stayed)", { version: null }],
    ["a 0.2.x report", { version: "0.2.0" }],
    ["a 0.5.0 report", { version: "0.5.0" }],
    ["a 1.0.0 report", { version: "1.0.0" }],
    ["a 0.3.0 report that last phoned home 31 days ago", { version: "0.3.0", phonedHomeDaysAgo: 31 }],
    ["a revoked 0.4.0 key", { version: "0.4.0", revoked: true }],
    ["no hook key at all", "none"],
  ];
  for (const [label, hook] of never) {
    it(`never shown for ${label}`, async () => {
      tagAc(AC_3);
      tagAc(AC_5);
      const user = await mintUser(hook);
      const text = await firstText(user.token, `pun-${randomUUID()}`, user.memex);
      expect(hasNotice(text)).toBe(false);
      expect(text).not.toContain("memex-checkout");
    });
  }
});
