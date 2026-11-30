// spec-663 — one /mcp endpoint, two protocol eras.
//
// Every test here drives the REAL Hono app's /mcp route (auth, telemetry, the
// alias rewrite, the SDK v2 handler) through a REAL SDK v2 client, once pinned
// to 2026-07-28 ("modern": server/discover, per-request _meta envelope, no
// session header) and once on the plain 2025 sequence ("legacy": initialize,
// Mcp-Session-Id). Nothing is mocked between the client and the database.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { db } from "../db/connection.js";
import {
  memexes,
  mcpSessions,
  mcpToolCalls,
  namespaces,
  orgMemberships,
  orgs,
  usageEvents,
  users,
} from "../db/schema.js";
import { mintMcpToken } from "../services/mcp-tokens.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-663/acs/ac-${n}`;

// /mcp does not use sessionMiddleware, but the app mounts routes that do.
const originalClientId = process.env.GOOGLE_CLIENT_ID;
beforeAll(() => {
  delete process.env.GOOGLE_CLIENT_ID;
  vi.resetModules();
});

const created = { users: [] as string[], memexes: [] as string[] };
let token: string;
let userId: string;

beforeAll(async () => {
  const sub = `s663e-${process.env.VITEST_WORKER_ID ?? "0"}-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 6)}`.toLowerCase();
  const [u] = await db
    .insert(users)
    .values({ email: `${sub}@memex.ai`, name: "Era probe" } as typeof users.$inferInsert)
    .returning();
  userId = u.id;
  created.users.push(u.id);
  const [ns] = await db.insert(namespaces).values({ slug: sub, kind: "org" }).returning();
  const [org] = await db.insert(orgs).values({ namespaceId: ns.id, name: `Test ${sub}` }).returning();
  await db.update(namespaces).set({ ownerOrgId: org.id }).where(eq(namespaces.id, ns.id));
  const [mx] = await db
    .insert(memexes)
    .values({ name: sub, slug: "main", namespaceId: ns.id } as typeof memexes.$inferInsert)
    .returning();
  created.memexes.push(mx.id);
  await db.insert(orgMemberships).values({ userId: u.id, orgId: org.id, role: "administrator" });
  ({ raw: token } = await mintMcpToken(u.id, "spec-663 era probe"));
});

afterAll(async () => {
  if (originalClientId !== undefined) process.env.GOOGLE_CLIENT_ID = originalClientId;
  if (created.memexes.length)
    await db.delete(memexes).where(inArray(memexes.id, created.memexes)).catch(() => {});
  if (created.users.length)
    await db.delete(users).where(inArray(users.id, created.users)).catch(() => {});
});

type Era = "legacy" | "modern";

/** Telemetry rows are written off the response path; poll for them (std-37). */
async function eventually<T>(read: () => Promise<T[]>, want: number): Promise<T[]> {
  let rows = await read();
  for (let i = 0; i < 80 && rows.length < want; i++) {
    await new Promise((r) => setTimeout(r, 25));
    rows = await read();
  }
  return rows;
}

/** A real SDK v2 client talking to the in-process app over its fetch face. */
async function connect(era: Era, clientName = `spec-663-${era}`, capabilities = {}): Promise<Client> {
  const { app } = await import("../app.js");
  const transport = new StreamableHTTPClientTransport(new URL("http://memex.test/mcp"), {
    fetch: (url, init) => Promise.resolve(app.request(new Request(url, init))),
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client(
    { name: clientName, version: "1.2.3" },
    {
      capabilities,
      versionNegotiation: { mode: era === "modern" ? { pin: "2026-07-28" } : "legacy" },
    },
  );
  await client.connect(transport);
  return client;
}

describe("spec-663 dec-1 — one factory serves both protocol eras", () => {
  it("answers a 2026-07-28 server/discover and a 2025-era initialize through the same endpoint (ac-6)", async () => {
    tagAc(AC(6));
    const modern = await connect("modern");
    expect(modern.getNegotiatedProtocolVersion()).toBe("2026-07-28");
    expect(modern.getDiscoverResult()?.supportedVersions).toContain("2026-07-28");
    expect(modern.getServerVersion()?.name).toBe("memex");
    await modern.close();

    const legacy = await connect("legacy");
    expect(legacy.getNegotiatedProtocolVersion()).toBe("2025-11-25");
    expect(legacy.getDiscoverResult()).toBeUndefined();
    expect(legacy.getServerVersion()?.name).toBe("memex");
    await legacy.close();
  });

  it("serves the identical tool surface in both eras — names, schemas, annotations, _meta (ac-7, ac-2, ac-5)", async () => {
    tagAc(AC(7));
    tagAc(AC(2));
    tagAc(AC(5));
    const legacy = await connect("legacy");
    const modern = await connect("modern");
    const legacyTools = (await legacy.listTools()).tools;
    const modernTools = (await modern.listTools()).tools;
    expect(legacyTools.length).toBeGreaterThan(0);

    // Each era publishes its own JSON Schema dialect: a 2025-era client keeps the
    // draft-07 SDK v1 always sent (a draft-07-only validator cannot compile a
    // 2020-12 schema); 2026-07-28 mandates 2020-12. Everything else is identical.
    for (const t of legacyTools) {
      expect(t.inputSchema.$schema, t.name).toBe("http://json-schema.org/draft-07/schema#");
    }
    for (const t of modernTools) {
      expect(t.inputSchema.$schema, t.name).toBe("https://json-schema.org/draft/2020-12/schema");
    }
    const shape = (t: (typeof legacyTools)[number]) => {
      const { $schema: _dialect, ...inputSchema } = t.inputSchema;
      return { name: t.name, description: t.description, inputSchema, annotations: t.annotations, _meta: t._meta };
    };
    expect(modernTools.map(shape)).toEqual(legacyTools.map(shape));
    // The instructions every agent orients on are unchanged across eras too.
    expect(modern.getInstructions()).toBe(legacy.getInstructions());
    await legacy.close();
    await modern.close();
  });

  it("dispatches a legacy tools/call — including a retired-name alias — and files its telemetry row (ac-7, ac-2)", async () => {
    tagAc(AC(7));
    tagAc(AC(2));
    const legacy = await connect("legacy");
    const direct = await legacy.callTool({ name: "list_memexes", arguments: {} });
    expect(direct.isError).toBeFalsy();

    // `list_skills` is a retired name (spec-511) rewritten to list(of:'skills').
    const aliased = await legacy.callTool({ name: "list_skills", arguments: {} });
    const text = (aliased.content as Array<{ type: string; text?: string }>)[0]?.text ?? "";
    expect(text).toMatch(/list/);
    await legacy.close();

    const rows = await eventually(
      () => db.select({ tool: mcpToolCalls.toolName }).from(mcpToolCalls).where(eq(mcpToolCalls.userId, userId)),
      1,
    );
    expect(rows.map((r) => r.tool)).toContain("list_memexes");
  });
});

describe("spec-663 dec-4 — telemetry stays meaningful for clients with no session header", () => {
  it("files every modern request from one client build on one day under ONE session row carrying its clientInfo (ac-11, ac-4)", async () => {
    tagAc(AC(11));
    tagAc(AC(4));
    const name = `modern-telemetry-${Math.random().toString(36).slice(2, 8)}`;
    const modern = await connect("modern", name);
    await modern.callTool({ name: "list_memexes", arguments: {} });
    await modern.callTool({ name: "list_memexes", arguments: {} });
    await modern.listTools();
    await modern.close();

    // clientInfo is what the modern envelope carries; client_name/client_version
    // stay parsed from the User-Agent, exactly as for legacy rows.
    const sessions = await db
      .select()
      .from(mcpSessions)
      .where(and(eq(mcpSessions.userId, userId), sql`${mcpSessions.clientInfo}->>'name' = ${name}`));
    // Before spec-663 every one of these requests would have minted its own row.
    expect(sessions).toHaveLength(1);
    expect((sessions[0].clientInfo as { version?: string } | null)?.version).toBe("1.2.3");

    const calls = await eventually(
      () =>
        db
          .select({ sessionId: mcpToolCalls.sessionId })
          .from(mcpToolCalls)
          .where(eq(mcpToolCalls.sessionId, sessions[0].sessionId)),
      2,
    );
    expect(calls).toHaveLength(2);
  });

  it("records the agent-connected funnel on a modern server/discover (ac-11, ac-4)", async () => {
    tagAc(AC(11));
    tagAc(AC(4));
    const before = await db
      .select({ id: usageEvents.id })
      .from(usageEvents)
      .where(and(eq(usageEvents.actorUserId, userId), eq(usageEvents.name, "mcp.connected")));
    const modern = await connect("modern", "funnel-probe");
    await modern.close();
    // The emission is advisory (fire-and-forget); poll briefly for it (std-37).
    let after = before.length;
    for (let i = 0; i < 40 && after === before.length; i++) {
      await new Promise((r) => setTimeout(r, 25));
      after = (
        await db
          .select({ id: usageEvents.id })
          .from(usageEvents)
          .where(and(eq(usageEvents.actorUserId, userId), eq(usageEvents.name, "mcp.connected")))
      ).length;
    }
    expect(after).toBeGreaterThan(before.length);
  });

  it("leaves legacy session handling as it was: the echoed Mcp-Session-Id files the call (ac-11)", async () => {
    tagAc(AC(11));
    const { app } = await import("../app.js");
    const sessionId = `legacy-${Math.random().toString(36).slice(2, 10)}`;
    const res = await app.request("/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token}`,
        "Mcp-Session-Id": sessionId,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "list_memexes", arguments: {} },
      }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("Mcp-Session-Id")).toBe(sessionId);
    const calls = await eventually(
      () => db.select({ id: mcpToolCalls.id }).from(mcpToolCalls).where(eq(mcpToolCalls.sessionId, sessionId)),
      1,
    );
    expect(calls).toHaveLength(1);
  });
});

describe("spec-663 dec-5 — no MCP Tasks in this Spec", () => {
  it("declares no tasks capability in either era and answers a task-capable client synchronously (ac-12)", async () => {
    tagAc(AC(12));
    const legacy = await connect("legacy");
    const legacyCaps = legacy.getServerCapabilities() as Record<string, unknown> | undefined;
    expect(legacyCaps?.tasks).toBeUndefined();
    expect((legacyCaps?.extensions as Record<string, unknown> | undefined)?.["io.modelcontextprotocol/tasks"]).toBeUndefined();
    await legacy.close();

    const modern = await connect("modern", "task-capable", {
      extensions: { "io.modelcontextprotocol/tasks": {} },
    });
    const modernCaps = modern.getServerCapabilities() as Record<string, unknown> | undefined;
    expect(modernCaps?.tasks).toBeUndefined();
    expect((modernCaps?.extensions as Record<string, unknown> | undefined)?.["io.modelcontextprotocol/tasks"]).toBeUndefined();
    const result = (await modern.callTool({ name: "list_memexes", arguments: {} })) as Record<string, unknown>;
    expect(result.resultType).not.toBe("task");
    expect(Array.isArray(result.content)).toBe(true);
    await modern.close();
  });
});
