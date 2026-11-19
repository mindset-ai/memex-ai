import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";

const ORIGINAL_CLIENT_ID = vi.hoisted(() => {
  const value = process.env.GOOGLE_CLIENT_ID;
  process.env.GOOGLE_CLIENT_ID = "";
  return value;
});

import { Hono } from "hono";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { namespaces, orgs, users } from "../db/schema.js";
import { errorHandler } from "../middleware/error-handler.js";
import { signSessionToken } from "../services/auth-jwt.js";
import { resetRateLimits } from "../services/auth-rate-limit.js";
import { setEmailSender, type EmailMessage } from "../services/email/sender.js";
import { createInviteToken } from "../services/invite-tokens.js";
import { createOrgForUser } from "../services/orgs.js";
import { markEmailVerified, upsertUserByEmail } from "../services/users.js";
import { auth } from "./auth.js";
import { meRouter } from "./me.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-629/acs/ac-${n}`;

const app = new Hono();
app.onError(errorHandler);
app.route("/api/auth", auth);
app.route("/api/me", meRouter);

let sent: EmailMessage[] = [];
const createdEmails: string[] = [];
const email = () => {
  const address = `spec629-${randomUUID().slice(0, 8)}@example.com`;
  createdEmails.push(address);
  return address;
};
const post = (path: string, body: unknown, token?: string) =>
  app.request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
const userByEmail = (address: string) => db.query.users.findFirst({ where: eq(users.email, address) });

async function inviteDestination() {
  const owner = await upsertUserByEmail(email());
  await markEmailVerified(owner.id);
  const { org } = await createOrgForUser({ slug: `s629-${randomUUID().slice(0, 8)}`, name: "Team", userId: owner.id });
  return `/invite/${(await createInviteToken(org.id)).token}`;
}

beforeEach(async () => {
  sent = [];
  setEmailSender({ send: async (message) => void sent.push(message) });
  await resetRateLimits();
  vi.stubEnv("NEW_EXPERIENCE_ENABLED", "1");
});
// The worker database is shared with other suites, so these accounts do not outlive the test.
afterEach(async () => {
  vi.unstubAllEnvs();
  const rows = await db.select({ id: users.id }).from(users).where(inArray(users.email, createdEmails));
  createdEmails.length = 0;
  const userIds = rows.map((row) => row.id);
  if (userIds.length === 0) return;
  const owned = await db
    .select({ namespaceId: orgs.namespaceId })
    .from(orgs)
    .where(inArray(orgs.createdByUserId, userIds));
  await db.delete(users).where(inArray(users.id, userIds));
  if (owned.length > 0) {
    await db.delete(namespaces).where(inArray(namespaces.id, owned.map((row) => row.namespaceId)));
  }
});
afterAll(() => {
  setEmailSender(null);
  if (ORIGINAL_CLIENT_ID !== undefined) process.env.GOOGLE_CLIENT_ID = ORIGINAL_CLIENT_ID;
});

describe("password signup", () => {
  it("classifies new, creates no personal namespace and carries the destination in the email", async () => {
    tagAc(AC(10));
    tagAc(AC(7));
    tagAc(AC(18));
    const address = email();
    const res = await post("/api/auth/signup", {
      email: address,
      password: "correct-horse-battery-staple-9",
      destination: "/acme/main/specs/spec-1",
    });
    expect(res.status).toBe(201);
    const user = await userByEmail(address);
    expect(user?.experience).toBe("new");
    expect(user?.namespaceId).toBeNull();
    expect(await db.query.namespaces.findFirst({ where: eq(namespaces.ownerUserId, user!.id) })).toBeUndefined();
    expect(sent[0].text).toContain(`next=${encodeURIComponent("/acme/main/specs/spec-1")}`);
  });

  it("classifies invited from a usable invite destination and ignores an unsafe one", async () => {
    tagAc(AC(18));
    const invited = email();
    const destination = await inviteDestination();
    await post("/api/auth/signup", {
      email: invited,
      password: "correct-horse-battery-staple-9",
      destination,
    });
    expect((await userByEmail(invited))?.experience).toBe("invited");

    sent = [];
    const other = email();
    await post("/api/auth/signup", {
      email: other,
      password: "correct-horse-battery-staple-9",
      destination: "//elsewhere.example/path",
    });
    expect((await userByEmail(other))?.experience).toBe("new");
    expect(sent[0].text).not.toContain("next=");
  });

  it("matches today's behaviour with the release off", async () => {
    tagAc(AC(8));
    tagAc(AC(10));
    vi.stubEnv("NEW_EXPERIENCE_ENABLED", "");
    const address = email();
    await post("/api/auth/signup", {
      email: address,
      password: "correct-horse-battery-staple-9",
      destination: "/acme/main/specs",
    });
    const user = await userByEmail(address);
    expect(user?.experience).toBeNull();
    expect(user?.namespaceId).not.toBeNull();
    expect(sent[0].text).not.toContain("next=");
  });
});

describe("magic link", () => {
  it("keeps the destination through the email and classifies at consume", async () => {
    tagAc(AC(10));
    tagAc(AC(18));
    const address = email();
    const destination = await inviteDestination();
    await post("/api/auth/magic-link", { email: address, destination });
    const body = sent.find((message) => message.to === address)!.text;
    expect(body).toContain(`next=${encodeURIComponent(destination)}`);
    const token = decodeURIComponent(body.match(/token=([^\s&]+)/)![1]);
    const res = await post("/api/auth/magic-link/consume", { token, destination });
    expect(res.status).toBe(200);
    const user = await userByEmail(address);
    expect(user?.experience).toBe("invited");
    expect(user?.namespaceId).toBeNull();
  });
});

describe("session middleware and the setup routes", () => {
  async function newUser(verified = true) {
    const user = await upsertUserByEmail(email(), { experience: "new" });
    if (verified) await markEmailVerified(user.id);
    return { user, token: signSessionToken(user.id) };
  }

  it("creates no personal namespace lazily and reports nothing to provision", async () => {
    tagAc(AC(10));
    const { user, token } = await newUser();
    const res = await app.request("/api/me", { headers: { Authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);
    expect((await res.json()).personalMemexProvisioned).toBe(true);
    const provision = await post("/api/me/provision", {}, token);
    expect(provision.status).toBe(200);
    expect((await userByEmail(user.email))?.namespaceId).toBeNull();
  });

  it("refuses setup before verification and returns the session after it", async () => {
    tagAc(AC(9));
    tagAc(AC(4));
    const body = { name: "Sam", orgName: `Acme ${randomUUID().slice(0, 6)}`, memexName: "Main" };
    const unverified = await newUser(false);
    const refused = await post("/api/me/workspace", body, unverified.token);
    expect(refused.status).toBe(403);
    expect((await refused.json()).code).toBe("email_not_verified");

    const verified = await newUser();
    const res = await post("/api/me/workspace", body, verified.token);
    expect(res.status).toBe(201);
    const payload = await res.json();
    expect(payload.session.workspaceSetup).toBeNull();
    expect(payload.session.currentMemexId).toBe(payload.memex.id);
    expect(payload.landing).toBe(`/${payload.namespace.slug}/main/home`);
  });

  it("returns field errors the form can act on", async () => {
    tagAc(AC(14));
    const { token } = await newUser();
    const res = await post("/api/me/workspace", { name: "Sam", orgName: "Acme", memexName: "Main", orgSlug: "login" }, token);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "invalid_slug", field: "orgSlug" });
  });
});
