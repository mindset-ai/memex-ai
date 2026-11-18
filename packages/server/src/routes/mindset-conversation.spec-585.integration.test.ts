// spec-585 t-5 (dec-5): the resume pointer — store, replace, read back, clear, and
// never another user's. Real Postgres through the real router.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { agentConversations, memexes, users } from "../db/schema.js";
import { makeTestMemex } from "../services/test-helpers.js";
import { conversationCadenceKey } from "../services/conversations.js";
import { mindsetRouter } from "./mindset.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-585";
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;

let memexId: string;
let alice: string;
let bob: string;
const createdUsers: string[] = [];

function app(userId: string) {
  const a = new Hono();
  a.use(
    "*",
    createMiddleware(async (c, next) => {
      c.set("user" as never, { id: userId, email: `${userId}@example.com`, status: "active" });
      c.set("currentMemexId" as never, memexId);
      await next();
    }),
  );
  a.route("/api/:namespace/:memex/mindset", mindsetRouter);
  return a;
}

const base = "/api/acme/main/mindset/conversation";
const get = async (u: string, agent = "memex-spec", subject = "doc-a") =>
  (await (await app(u).request(`${base}?agent=${agent}&subject=${subject}`)).json()) as { conversationId: string | null };
const put = (u: string, body: Record<string, unknown>) =>
  app(u).request(base, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeAll(async () => {
  memexId = await makeTestMemex("agc");
  for (const _ of [0, 1]) {
    const [u] = await db.insert(users).values({ email: `agc-${randomUUID()}@example.com` } as never).returning();
    createdUsers.push(u.id);
  }
  [alice, bob] = createdUsers;
});

afterAll(async () => {
  await db.delete(memexes).where(eq(memexes.id, memexId)).catch(() => {});
  await db.delete(users).where(inArray(users.id, createdUsers)).catch(() => {});
});

describe("the resume pointer", () => {
  it("is empty, then stores the announced id, then a replacement overwrites it", async () => {
    tagAc(AC(28));
    expect((await get(alice)).conversationId).toBeNull();
    expect((await put(alice, { agent: "memex-spec", subject: "doc-a", conversationId: "conv-1" })).status).toBe(200);
    expect((await get(alice)).conversationId).toBe("conv-1");
    // The element announced a replacement (discarded / switched): store whatever came last.
    await put(alice, { agent: "memex-spec", subject: "doc-a", conversationId: "conv-2" });
    expect((await get(alice)).conversationId).toBe("conv-2");
    const rows = await db.select().from(agentConversations).where(eq(agentConversations.userId, alice));
    expect(rows).toHaveLength(1); // one row per (user, memex, agent, subject), upserted in place
  });

  it("is per user: another user never reads it, and writing theirs leaves it alone", async () => {
    tagAc(AC(27));
    expect((await get(bob)).conversationId).toBeNull();
    await put(bob, { agent: "memex-spec", subject: "doc-a", conversationId: "bobs" });
    expect((await get(alice)).conversationId).toBe("conv-2");
    expect((await get(bob)).conversationId).toBe("bobs");
  });

  it("is per agent and per subject", async () => {
    tagAc(AC(27));
    expect((await get(alice, "memex-spec", "doc-b")).conversationId).toBeNull();
    expect((await get(alice, "memex-drift", "doc-a")).conversationId).toBeNull();
  });

  it("Clear deletes it, so the next mount starts fresh", async () => {
    tagAc(AC(29));
    const res = await app(alice).request(`${base}?agent=memex-spec&subject=doc-a`, { method: "DELETE" });
    expect(res.status).toBe(200);
    expect((await get(alice)).conversationId).toBeNull();
    expect((await get(bob)).conversationId).toBe("bobs");
  });

  it("refuses an unknown agent (404) and a malformed id (400)", async () => {
    tagAc(AC(27));
    expect((await put(alice, { agent: "not-ours", subject: "doc-a", conversationId: "x" })).status).toBe(404);
    expect((await put(alice, { agent: "memex-spec", subject: "doc-a", conversationId: "a b<script>" })).status).toBe(400);
    expect((await app(alice).request(`${base}?agent=not-ours&subject=x`)).status).toBe(404);
  });

  it("the guidance cadence keys a Mindset Spec agent's thread on its pointer", async () => {
    tagAc(AC(28));
    const docId = randomUUID();
    expect(await conversationCadenceKey(docId, alice)).toBeUndefined();
    await put(alice, { agent: "memex-spec", subject: docId, conversationId: "conv-cadence" });
    expect(await conversationCadenceKey(docId, alice)).toBe("mindset:conv-cadence");
  });
});
