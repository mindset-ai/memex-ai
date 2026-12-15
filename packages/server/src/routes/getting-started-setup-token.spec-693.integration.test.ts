// spec-693 t-2 (dec-1): the setup token the Claude Code one-paste command carries, through
// the real app and real Postgres. Minted only by the Copy POST; refused at /mcp once it has
// gone unused for 24 hours; kept working once used; listed and revocable in Settings.

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.AUTH_JWT_SECRET = process.env.AUTH_JWT_SECRET ?? "x".repeat(48);
});

import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { SETUP_COMMAND_PATH, type SetupCommandResponse } from "@memex/shared";
import { app } from "../app.js";
import { db } from "../db/connection.js";
import { mcpTokens, usageEvents, users, type UserExperience } from "../db/schema.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { _resetJourneyMilestoneMemory, claimJourneyMilestone } from "../services/funnel-events.js";
import { mintMcpToken } from "../services/mcp-tokens.js";
import { markEmailVerified, upsertUserByEmail } from "../services/users.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-693/acs/ac-${n}`;
const AC695 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-695/acs/ac-${n}`;
const LABEL = "Getting Started setup";

const userIds: string[] = [];

afterAll(async () => {
  if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
});
beforeEach(() => {
  _resetJourneyMilestoneMemory();
});

const session = (userId: string) => ({ Authorization: `Bearer ${signSessionToken(userId)}` });

async function person(experience: UserExperience | null, verified = true) {
  const user = await upsertUserByEmail(`spec693-setup-${randomUUID().slice(0, 8)}@outside.test`, {
    experience,
  });
  userIds.push(user.id);
  if (verified) await markEmailVerified(user.id);
  return user;
}

const copy = (userId: string) => app.request(SETUP_COMMAND_PATH, { method: "POST", headers: session(userId) });

async function mint(userId: string): Promise<SetupCommandResponse> {
  const res = await copy(userId);
  expect(res.status).toBe(200);
  return (await res.json()) as SetupCommandResponse;
}

const tokensOf = (userId: string) =>
  db.select().from(mcpTokens).where(eq(mcpTokens.userId, userId)).orderBy(mcpTokens.createdAt);

const mintedEvents = (userId: string) =>
  db
    .select({ props: usageEvents.props })
    .from(usageEvents)
    .where(and(eq(usageEvents.actorUserId, userId), eq(usageEvents.name, "getting_started.setup_token_minted")));

function mcpInitialize(token: string) {
  return app.request("/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "spec-693", version: "1" } },
    }),
  });
}

/** Moves a token's never-used window into the past, as if 24 hours had gone by. */
const lapse = (tokenId: string) =>
  db
    .update(mcpTokens)
    .set({ unusedExpiresAt: sql`now() - interval '1 second'` })
    .where(eq(mcpTokens.id, tokenId));

describe("spec-693 ac-8: a setup token is minted only when the person clicks Copy", () => {
  it("mints nothing on page load; Copy mints a labelled token and returns the command carrying it", async () => {
    tagAc(AC(8));
    const user = await person("new");

    // Loading Getting Started reads the session; it never mints.
    const me = await app.request("/api/auth/me", { headers: session(user.id) });
    expect(me.status).toBe(200);
    expect(((await me.json()) as { gettingStarted: string }).gettingStarted).toBe("full");
    expect(await tokensOf(user.id)).toHaveLength(0);

    const before = Date.now();
    const body = await mint(user.id);
    expect(body.token).toMatch(/^mxt_[A-Za-z0-9_-]+$/);
    expect(body.command).toContain(`--header "Authorization: Bearer ${body.token}"`);
    expect(body.command).toMatch(
      /^claude mcp remove --scope local memex; claude mcp remove --scope user memex; claude mcp add --scope user --transport http memex https?:\/\/\S+\/mcp /,
    );
    expect(body.windowsCommand).toContain(`--header 'Authorization: Bearer ${body.token}'`);
    const expiresIn = new Date(body.expiresAt).getTime() - before;
    expect(expiresIn).toBeGreaterThan(23.9 * 3600_000);
    expect(expiresIn).toBeLessThan(24.1 * 3600_000);

    const rows = await tokensOf(user.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.label).toBe(LABEL);
    expect(rows[0]?.tokenHash).not.toBe(body.token);
    expect(rows[0]?.unusedExpiresAt?.toISOString()).toBe(body.expiresAt);

    const events = await mintedEvents(user.id);
    expect(events).toHaveLength(1);
    expect(events[0]?.props ?? {}).toEqual({});
  });

  it("a second Copy revokes the previous unused setup token, and leaves a used one alone", async () => {
    tagAc(AC(8));
    const user = await person("invited");

    const first = await mint(user.id);
    const second = await mint(user.id);
    expect((await mcpInitialize(first.token)).status).toBe(401);
    expect((await mcpInitialize(second.token)).status).toBe(200);

    // `second` has now been used: a third Copy must not take a working connection away.
    const third = await mint(user.id);
    expect((await mcpInitialize(second.token)).status).toBe(200);
    expect((await mcpInitialize(third.token)).status).toBe(200);

    const rows = await tokensOf(user.id);
    expect(rows.map((r) => r.revokedAt !== null)).toEqual([true, false, false]);
    expect(await mintedEvents(user.id)).toHaveLength(3);
  });

  it("never revokes a token minted any other way", async () => {
    tagAc(AC(8));
    const user = await person("new");
    const desktop = await mintMcpToken(user.id, "Memex Desktop");
    await mint(user.id);
    await mint(user.id);
    expect((await mcpInitialize(desktop.raw)).status).toBe(200);
  });

  it("mints for any verified person, Getting Started or not, so Settings can offer the line (spec-695 ac-12)", async () => {
    tagAc(AC695(12));
    const existing = await person(null);
    const hidden = await person("returning");
    await db.update(users).set({ gettingStartedHiddenAt: new Date() }).where(eq(users.id, hidden.id));
    const actedInvite = await person("invited");
    expect(await claimJourneyMilestone(actedInvite.id, "first_tool_call")).toBe(true);

    for (const who of [existing, hidden, actedInvite]) {
      const body = await mint(who.id);
      expect(body.command).toContain(`Bearer ${body.token}"`);
      expect(body.command).toContain("claude mcp add --scope user --transport http memex");
      expect(body.windowsCommand).toMatch(/^powershell -NoProfile -ExecutionPolicy Bypass -Command "/);
      const rows = await tokensOf(who.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.label).toBe(LABEL);
      expect(rows[0]?.unusedExpiresAt?.toISOString()).toBe(body.expiresAt);
      expect((await mcpInitialize(body.token)).status).toBe(200);
    }
  });

  it("is 404 for an unverified person, and mints nothing", async () => {
    tagAc(AC(8));
    tagAc(AC695(12));
    const unverified = await person("new", false);
    const unverifiedExisting = await person(null, false);
    for (const who of [unverified, unverifiedExisting]) {
      expect((await copy(who.id)).status).toBe(404);
      expect(await tokensOf(who.id)).toHaveLength(0);
      expect(await mintedEvents(who.id)).toHaveLength(0);
    }

    const anonymous = await app.request(SETUP_COMMAND_PATH, { method: "POST" });
    expect(anonymous.status).toBe(401);
  });

  it("is rate-limited per person, Getting Started or not", async () => {
    tagAc(AC(8));
    tagAc(AC695(12));
    const user = await person(null);
    for (let i = 0; i < 10; i++) expect((await copy(user.id)).status).toBe(200);
    const limited = await copy(user.id);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toMatch(/^\d+$/);
    expect(await tokensOf(user.id)).toHaveLength(10);
    // Someone else's Copy is unaffected.
    expect((await copy((await person("new")).id)).status).toBe(200);
  });
});

describe("spec-693 ac-9: an unused setup token expires after 24 hours; a used one keeps working", () => {
  it("refuses a never-used setup token past its window exactly like an invalid token", async () => {
    tagAc(AC(9));
    const user = await person("new");
    const { token } = await mint(user.id);
    const [row] = await tokensOf(user.id);
    await lapse(row!.id);

    const expired = await mcpInitialize(token);
    const invalid = await mcpInitialize(`mxt_${randomUUID().replace(/-/g, "")}`);
    expect(expired.status).toBe(401);
    expect(invalid.status).toBe(401);
    expect(await expired.json()).toEqual(await invalid.json());
    expect(expired.headers.get("WWW-Authenticate")).toBe(invalid.headers.get("WWW-Authenticate"));

    // Refusing it does not quietly revive it.
    const [after] = await tokensOf(user.id);
    expect(after?.lastUsedAt).toBeNull();
    expect(after?.unusedExpiresAt).not.toBeNull();
  });

  it("clears the expiry on first use, so the token keeps working afterwards", async () => {
    tagAc(AC(9));
    const user = await person("new");
    const { token } = await mint(user.id);

    expect((await mcpInitialize(token)).status).toBe(200);
    const [used] = await tokensOf(user.id);
    expect(used?.unusedExpiresAt).toBeNull();
    expect(used?.lastUsedAt).toBeInstanceOf(Date);

    // Even with its original window long past, it works: there is no window any more.
    await db
      .update(mcpTokens)
      .set({ createdAt: sql`now() - interval '3 days'` })
      .where(eq(mcpTokens.id, used!.id));
    expect((await mcpInitialize(token)).status).toBe(200);
  });

  it("is listed in Settings with its label and revokes like any token", async () => {
    tagAc(AC(9));
    const user = await person("new");
    const { token } = await mint(user.id);
    expect((await mcpInitialize(token)).status).toBe(200);

    const list = await app.request("/api/mcp/tokens", { headers: session(user.id) });
    expect(list.status).toBe(200);
    const listed = (await list.json()) as Array<{ id: string; label: string; prefix: string; revokedAt: string | null }>;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ label: LABEL, prefix: token.slice(0, 12), revokedAt: null });
    expect(JSON.stringify(listed)).not.toContain(token);

    const revoke = await app.request(`/api/mcp/tokens/${listed[0]!.id}`, {
      method: "DELETE",
      headers: session(user.id),
    });
    expect(revoke.status).toBe(200);
    expect((await mcpInitialize(token)).status).toBe(401);
  });
});
