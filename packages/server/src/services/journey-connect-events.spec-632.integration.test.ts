// spec-632: connection and team events through the real routes and services.

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { and, eq, inArray } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";

vi.hoisted(() => {
  process.env.AUTH_JWT_SECRET = "x".repeat(48);
});

import { Hono } from "hono";
import { db } from "../db/connection.js";
import { inviteTokens, memexes, namespaces, orgs, usageEvents, users } from "../db/schema.js";
import { errorHandler } from "../middleware/error-handler.js";
import { oauth } from "../routes/oauth/index.js";
import { signSessionToken } from "./auth-jwt.js";
import { _resetJourneyMilestoneMemory } from "./funnel-events.js";
import { consumeInviteToken } from "./invite-tokens.js";
import { mintMcpToken } from "./mcp-tokens.js";
import { getClientByClientId, registerClient } from "./oauth/clients.js";
import { mintAuthCode } from "./oauth/codes.js";
import { upsertUserByEmail } from "./users.js";

const AC = "mindset-prod/memex-building-itself/specs/spec-632/acs";
const REDIRECT = "https://agent.example/callback";

const oauthApp = new Hono();
oauthApp.onError(errorHandler);
oauthApp.route("/api/oauth", oauth);

const userIds: string[] = [];
const memexIds: string[] = [];

async function newUser(prefix: string): Promise<string> {
  const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const user = await upsertUserByEmail(`${prefix}-${unique}@outside.test`);
  userIds.push(user.id);
  return user.id;
}

function eventsFor(userId: string, name: string) {
  return db
    .select()
    .from(usageEvents)
    .where(and(eq(usageEvents.actorUserId, userId), eq(usageEvents.name, name)));
}

async function makeOrg(): Promise<string> {
  const slug = `j632-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const [ns] = await db.insert(namespaces).values({ slug, kind: "org" }).returning();
  const [org] = await db.insert(orgs).values({ namespaceId: ns!.id, name: slug }).returning();
  await db.update(namespaces).set({ ownerOrgId: org!.id }).where(eq(namespaces.id, ns!.id));
  const [memex] = await db.insert(memexes).values({ namespaceId: ns!.id, slug: "main", name: slug }).returning();
  memexIds.push(memex!.id);
  return org!.id;
}

beforeEach(() => _resetJourneyMilestoneMemory());

afterAll(async () => {
  if (userIds.length > 0) await db.delete(users).where(inArray(users.id, userIds));
  if (memexIds.length > 0) await db.delete(memexes).where(inArray(memexes.id, memexIds));
});

describe("agent connection", () => {
  async function initialize(token: string, sessionId: string): Promise<Response> {
    const { app } = await import("../app.js");
    return app.request("/mcp", {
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
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "Cursor private build for someone", version: "1" },
        },
      }),
    });
  }

  it("records an answered handshake, marks the first, and keeps only a client family", async () => {
    tagAc(`${AC}/ac-13`);
    const userId = await newUser("handshake");
    const { raw } = await mintMcpToken(userId, "spec-632");
    expect((await initialize(raw, `j632-${userId}-1`)).status).toBe(200);
    expect((await initialize(raw, `j632-${userId}-2`)).status).toBe(200);
    await vi.waitFor(async () => expect(await eventsFor(userId, "mcp.connected")).toHaveLength(2));
    const rows = await eventsFor(userId, "mcp.connected");
    expect(rows.every((r) => (r.props as Record<string, unknown>).client === "cursor")).toBe(true);
    expect(rows.filter((r) => (r.props as Record<string, unknown>).first_connection === true)).toHaveLength(1);
  });

  it("records authorization started at consent and completed at token exchange", async () => {
    tagAc(`${AC}/ac-13`);
    const userId = await newUser("oauth");
    const registered = await registerClient({
      clientName: "Journey agent",
      redirectUris: [REDIRECT],
      tokenEndpointAuthMethod: "none",
    });
    const client = await getClientByClientId(registered.clientId);
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const query = new URLSearchParams({
      response_type: "code",
      client_id: registered.clientId,
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
    });
    const preview = await oauthApp.request(`/api/oauth/authorize/preview?${query.toString()}`, {
      headers: { Authorization: `Bearer ${signSessionToken(userId)}` },
    });
    expect(preview.status).toBe(200);
    await vi.waitFor(async () => expect(await eventsFor(userId, "mcp.auth_started")).toHaveLength(1));

    const { code } = await mintAuthCode({
      clientId: client!.id,
      userId,
      orgId: null,
      redirectUri: REDIRECT,
      codeChallenge: challenge,
      codeChallengeMethod: "S256",
      scopes: ["memex.full"],
    });
    const exchanged = await oauthApp.request("/api/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        client_id: registered.clientId,
        code,
        code_verifier: verifier,
        redirect_uri: REDIRECT,
      }),
    });
    expect(exchanged.status).toBe(200);
    await vi.waitFor(async () => expect(await eventsFor(userId, "mcp.auth_completed")).toHaveLength(1));
  });
});

describe("invites", () => {
  it("records a join once, and nothing when a member reuses the link", async () => {
    tagAc(`${AC}/ac-13`);
    const userId = await newUser("invite");
    const orgId = await makeOrg();
    const [invite] = await db
      .insert(inviteTokens)
      .values({ orgId, token: `j632-${userId}`, expiresAt: new Date(Date.now() + 86_400_000) })
      .returning();
    await consumeInviteToken(invite!.token, userId);
    await consumeInviteToken(invite!.token, userId);
    await new Promise((resolve) => setTimeout(resolve, 150));
    await vi.waitFor(async () => expect(await eventsFor(userId, "invite.accepted")).toHaveLength(1));
  });
});
