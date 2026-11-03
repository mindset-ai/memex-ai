// spec-618 t-2 — /mcp bounds a request before it is buffered or parsed, and
// reads the body once. Drives the real Hono route with a real `Bearer mxt_` PAT.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { eq, inArray } from "drizzle-orm";
import { db } from "../db/connection.js";
import { mcpSessions, memexes, namespaces, orgMemberships, orgs, users } from "../db/schema.js";
import { mintMcpToken } from "../services/mcp-tokens.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-618";
const ONE_MIB = 1_048_576; // spec-618 dec-1
const MAX_BATCH = 10; // spec-618 dec-1

const originalClientId = process.env.GOOGLE_CLIENT_ID;
beforeAll(() => {
  delete process.env.GOOGLE_CLIENT_ID;
  vi.resetModules();
});

const created = { users: [] as string[], memexes: [] as string[] };
afterAll(async () => {
  if (originalClientId !== undefined) process.env.GOOGLE_CLIENT_ID = originalClientId;
  if (created.users.length) await db.delete(users).where(inArray(users.id, created.users)).catch(() => {});
  if (created.memexes.length) await db.delete(memexes).where(inArray(memexes.id, created.memexes)).catch(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

const unique = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

async function setup(): Promise<{ token: string; memexRef: string }> {
  const suffix = `s618-${unique()}`;
  const [u] = await db.insert(users).values({ email: `${suffix}@memex.ai` } as never).returning();
  created.users.push(u.id);
  const slug = suffix.toLowerCase().slice(0, 39);
  const [ns] = await db.insert(namespaces).values({ slug, kind: "org" } as never).returning();
  const [org] = await db.insert(orgs).values({ namespaceId: ns.id, name: suffix } as never).returning();
  await db.update(namespaces).set({ ownerOrgId: org.id }).where(eq(namespaces.id, ns.id));
  const [mx] = await db.insert(memexes).values({ name: suffix, slug: "main", namespaceId: ns.id } as never).returning();
  created.memexes.push(mx.id);
  await db.insert(orgMemberships).values({ userId: u.id, orgId: org.id, role: "administrator" } as never);
  const { raw } = await mintMcpToken(u.id, "spec-618");
  return { token: raw, memexRef: `${slug}/main` };
}

let shared: { token: string; memexRef: string } | undefined;
async function token(): Promise<string> {
  shared ??= await setup();
  return shared.token;
}

async function post(init: { token: string | null; body: BodyInit; headers?: Record<string, string>; sessionId?: string }) {
  const { app } = await import("../app.js");
  return app.request("/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
      ...(init.sessionId ? { "Mcp-Session-Id": init.sessionId } : {}),
      ...init.headers,
    },
    body: init.body,
    // A stream body needs half-duplex in Node's fetch.
    ...(init.body instanceof ReadableStream ? { duplex: "half" } : {}),
  } as RequestInit);
}

/** A JSON-RPC tools/list whose serialised size is exactly `bytes`. */
function toolsListOfSize(bytes: number, id: number | string = 1): string {
  const shell = JSON.stringify({ jsonrpc: "2.0", id, method: "tools/list", params: { _meta: { pad: "" } } });
  return shell.replace('"pad":""', `"pad":"${"x".repeat(bytes - shell.length)}"`);
}

function streamOf(text: string, chunk = 64 * 1024): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(offset, offset + chunk));
      offset += chunk;
    },
  });
}

async function rpcPayload(res: Response): Promise<any> {
  const text = await res.text();
  const dataLine = text.split("\n").find((l) => l.startsWith("data: "));
  return JSON.parse(dataLine ? dataLine.slice(6) : text);
}

async function expectRefusal(res: Response, limit: RegExp) {
  expect(res.status).toBe(413);
  expect(res.headers.get("content-type")).toMatch(/application\/json/);
  const body = await res.json();
  expect(body.jsonrpc).toBe("2.0");
  expect(body.error.code).toBe(-32600);
  expect(body.error.message).toMatch(limit);
  return body.error.message as string;
}

describe("spec-618 — /mcp byte limit (dec-1)", () => {
  it("refuses a body over 1 MiB with an honest Content-Length", async () => {
    tagAc(`${SPEC}/acs/ac-5`);
    tagAc(`${SPEC}/acs/ac-1`);
    const res = await post({ token: await token(), body: toolsListOfSize(ONE_MIB + 1) });
    await expectRefusal(res, /1 MiB/);
  });

  it("refuses a chunked body over 1 MiB that carries no Content-Length", async () => {
    tagAc(`${SPEC}/acs/ac-5`);
    const res = await post({ token: await token(), body: streamOf(toolsListOfSize(2 * ONE_MIB)) });
    await expectRefusal(res, /1 MiB/);
  });

  it("refuses a body whose declared Content-Length understates its real size", async () => {
    tagAc(`${SPEC}/acs/ac-5`);
    const res = await post({
      token: await token(),
      body: streamOf(toolsListOfSize(2 * ONE_MIB)),
      headers: { "Content-Length": "100" },
    });
    await expectRefusal(res, /1 MiB/);
  });

  it("accepts a body of exactly 1 MiB", async () => {
    tagAc(`${SPEC}/acs/ac-5`);
    tagAc(`${SPEC}/acs/ac-2`);
    const res = await post({ token: await token(), body: toolsListOfSize(ONE_MIB) });
    expect(res.status).toBe(200);
    const payload = await rpcPayload(res);
    expect(Array.isArray(payload.result?.tools)).toBe(true);
  });

  it("checks auth first: an unauthenticated oversized POST gets 401 and its body is not read", async () => {
    tagAc(`${SPEC}/acs/ac-6`);
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled > 64) return controller.close();
        controller.enqueue(new Uint8Array(64 * 1024));
      },
    });
    const res = await post({ token: null, body });
    expect(res.status).toBe(401);
    // A ReadableStream may pre-pull to fill its queue (highWaterMark 1); nobody
    // drained it beyond that.
    expect(pulled).toBeLessThanOrEqual(1);
  });
});

describe("spec-618 — /mcp JSON-RPC batch cap (dec-1)", () => {
  const batchOf = (n: number) =>
    JSON.stringify(Array.from({ length: n }, (_, i) => ({ jsonrpc: "2.0", id: i + 1, method: "tools/list" })));

  it("refuses a batch of more than 10 messages before dispatching any", async () => {
    tagAc(`${SPEC}/acs/ac-7`);
    tagAc(`${SPEC}/acs/ac-1`);
    const res = await post({ token: await token(), body: batchOf(MAX_BATCH + 1) });
    await expectRefusal(res, /10 messages/);
  });

  it("processes a batch of exactly 10", async () => {
    tagAc(`${SPEC}/acs/ac-7`);
    const res = await post({ token: await token(), body: batchOf(MAX_BATCH) });
    expect(res.status).not.toBe(413);
    expect(res.status).toBeLessThan(400);
  });
});

describe("spec-618 — the refusal tells the caller what to do (dec-1, std-34)", () => {
  it("states the limit, says split / smaller writes, and says not to retry unchanged", async () => {
    tagAc(`${SPEC}/acs/ac-8`);
    const bodyMsg = await expectRefusal(
      await post({ token: await token(), body: toolsListOfSize(ONE_MIB + 1) }),
      /1 MiB/,
    );
    const batchMsg = await expectRefusal(
      await post({
        token: await token(),
        body: JSON.stringify(Array.from({ length: 11 }, (_, i) => ({ jsonrpc: "2.0", id: i, method: "tools/list" }))),
      }),
      /10 messages/,
    );
    for (const message of [bodyMsg, batchMsg]) {
      expect(message).toMatch(/split|smaller/i);
      expect(message).toMatch(/do not retry/i);
    }
  });
});

describe("spec-618 — the body is read and parsed once (dec-1 amendment)", () => {
  it("never clones the request and parses the body text exactly once", async () => {
    tagAc(`${SPEC}/acs/ac-12`);
    const t = await token();
    const body = JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list", params: { _meta: { probe: unique() } } });
    const clone = vi.spyOn(Request.prototype, "clone");
    const parse = vi.spyOn(JSON, "parse");
    const res = await post({ token: t, body });
    expect(res.status).toBe(200);
    expect(clone).not.toHaveBeenCalled();
    expect(parse.mock.calls.filter(([text]) => text === body)).toHaveLength(1);
  });

  it("still records clientInfo from an initialize call", async () => {
    tagAc(`${SPEC}/acs/ac-12`);
    const sessionId = `s618-init-${unique()}`;
    const res = await post({
      token: await token(),
      sessionId,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "spec-618-client", version: "6.1.8" },
        },
      }),
    });
    expect(res.status).toBe(200);
    const [row] = await db.select().from(mcpSessions).where(eq(mcpSessions.sessionId, sessionId));
    expect(row?.clientInfo).toMatchObject({ name: "spec-618-client", version: "6.1.8" });
  });

  it("still rewrites a retired tool alias and answers with its deprecation notice", async () => {
    tagAc(`${SPEC}/acs/ac-12`);
    await token();
    const res = await post({
      token: shared!.token,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "list_standards", arguments: { memex: shared!.memexRef } },
      }),
    });
    expect(res.status).toBe(200);
    const payload = await rpcPayload(res);
    const text = (payload.result?.content ?? []).map((c: { text?: string }) => c.text ?? "").join("\n");
    expect(text).toMatch(/list_standards/);
    expect(text).toMatch(/list_docs/);
  });
});
