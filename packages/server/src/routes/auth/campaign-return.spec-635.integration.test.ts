// spec-635 dec-6 (ac-20): an EXISTING user who signs in from a link carrying utm_campaign
// gets one lifecycle.link_followed usage event with the three utm values and nothing else.
// No attribution row is written for them. New accounts keep spec-632's signup capture.
// Covered on all three sign-in paths: password, magic link and Google SSO.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../../db/connection.js";
import { userAttributions, usageEvents, users } from "../../db/schema.js";
import { errorHandler } from "../../middleware/error-handler.js";
import { auth } from "../auth.js";
import { handleSsoLogin } from "../../services/auth.js";
import { resetRateLimits } from "../../services/auth-rate-limit.js";
import { setEmailSender, type EmailMessage } from "../../services/email/sender.js";
import { hashPassword } from "../../services/passwords.js";
import { createUserWithPassword, markEmailVerified } from "../../services/users.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-635/acs/ac-${n}`;
const PASSWORD = "correct-horse-battery-staple-9";
const SOURCE = { utm_source: "email", utm_medium: "lifecycle", utm_campaign: "reactivation.dormant", utm_content: "cta" };

const app = new Hono();
app.onError(errorHandler);
app.route("/api/auth", auth);
const post = (path: string, body: unknown) =>
  app.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

let sent: EmailMessage[] = [];
const created: string[] = [];

async function existingUser() {
  const u = await createUserWithPassword({
    email: `s635-ret-${randomUUID().slice(0, 8)}@acme-fixture.com`,
    passwordHash: await hashPassword(PASSWORD),
    experience: null,
  });
  created.push(u.id);
  await markEmailVerified(u.id);
  return u;
}

async function followed(userId: string) {
  // Recorded after the sign-in commits; poll briefly [per std-37].
  let rows: Array<{ props: unknown }> = [];
  await vi.waitFor(
    async () => {
      rows = await db
        .select({ props: usageEvents.props })
        .from(usageEvents)
        .where(and(eq(usageEvents.actorUserId, userId), eq(usageEvents.name, "lifecycle.link_followed")));
      expect(rows.length).toBeGreaterThan(0);
    },
    { timeout: 3000, interval: 50 },
  ).catch(() => {});
  return rows;
}

const attributionRows = (userId: string) =>
  db.select({ id: userAttributions.id }).from(userAttributions).where(eq(userAttributions.userId, userId));

beforeEach(async () => {
  sent = [];
  setEmailSender({ send: async (m) => void sent.push(m) });
  await resetRateLimits();
});
afterEach(async () => {
  setEmailSender(null);
  const ids = created.splice(0);
  if (ids.length === 0) return;
  await db.delete(usageEvents).where(inArray(usageEvents.actorUserId, ids)).catch(() => {});
  await db.delete(userAttributions).where(inArray(userAttributions.userId, ids)).catch(() => {});
  await db.delete(users).where(inArray(users.id, ids)).catch(() => {});
});

describe("spec-635: a return from a lifecycle link is credited on sign-in (ac-20, ac-6)", () => {
  it("password sign-in carrying utm_campaign records lifecycle.link_followed with only the three utm values", async () => {
    tagAc(AC(20));
    tagAc(AC(6));
    const u = await existingUser();
    const res = await post("/api/auth/login", { email: u.email, password: PASSWORD, source: SOURCE });
    expect(res.status).toBe(200);
    const rows = await followed(u.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.props).toEqual({ utm_source: "email", utm_medium: "lifecycle", utm_campaign: "reactivation.dormant" });
    expect(await attributionRows(u.id)).toHaveLength(0);
  });

  it("magic-link sign-in of an existing user carries the source through the token", async () => {
    tagAc(AC(20));
    const u = await existingUser();
    expect((await post("/api/auth/magic-link", { email: u.email, source: SOURCE })).status).toBe(200);
    const link = sent.find((m) => m.commsType === "magic_link")!;
    const token = /token=([^&\s"]+)/.exec(link.text)![1]!;
    expect((await post("/api/auth/magic-link/consume", { token: decodeURIComponent(token) })).status).toBe(200);
    const rows = await followed(u.id);
    expect(rows).toHaveLength(1);
    expect((rows[0]!.props as Record<string, string>).utm_campaign).toBe("reactivation.dormant");
    expect(await attributionRows(u.id)).toHaveLength(0);
  });

  it("Google SSO sign-in of an existing user records it too", async () => {
    tagAc(AC(20));
    const u = await existingUser();
    await handleSsoLogin({ email: u.email!, signupSource: SOURCE });
    expect(await followed(u.id)).toHaveLength(1);
  });

  it("a sign-in with no utm_campaign records nothing", async () => {
    tagAc(AC(20));
    const u = await existingUser();
    await post("/api/auth/login", { email: u.email, password: PASSWORD, source: { utm_source: "email" } });
    await post("/api/auth/login", { email: u.email, password: PASSWORD });
    await new Promise((r) => setTimeout(r, 150));
    const rows = await db
      .select({ id: usageEvents.id })
      .from(usageEvents)
      .where(and(eq(usageEvents.actorUserId, u.id), eq(usageEvents.name, "lifecycle.link_followed")));
    expect(rows).toHaveLength(0);
  });
});
