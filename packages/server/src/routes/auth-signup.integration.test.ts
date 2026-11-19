// End-to-end integration tests for the email/password + magic-link + verification flows.
// Spawns a minimal Hono app with the auth router, mocks the email sender to capture
// outgoing messages, and drives the HTTP surface with app.request().

import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";

// Must run before imports so module-level googleClientId/AUTH_JWT_SECRET captures load cleanly.
const ORIGINAL_CLIENT_ID = vi.hoisted(() => {
  const v = process.env.GOOGLE_CLIENT_ID;
  process.env.GOOGLE_CLIENT_ID = "";
  return v;
});
const ORIGINAL_JWT_SECRET = vi.hoisted(() => {
  const v = process.env.AUTH_JWT_SECRET;
  process.env.AUTH_JWT_SECRET = "x".repeat(48);
  return v;
});

import { db } from "../db/connection.js";
import { users, authTokens } from "../db/schema.js";
import {
  createUserWithPassword,
  getUserByEmail,
  markEmailVerified,
  upsertUserByEmail,
} from "../services/users.js";
import { verifyPassword } from "../services/passwords.js";
import { ValidationError } from "../types/errors.js";
import { resetRateLimits } from "../services/auth-rate-limit.js";
import {
  setEmailSender,
  type EmailSender,
  type EmailMessage,
} from "../services/email/sender.js";

import { Hono } from "hono";
import { tagAc } from "@memex-ai-ac/vitest";
import { auth } from "./auth.js";
import { waitlist } from "./waitlist.js";
import { errorHandler } from "../middleware/error-handler.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-174/acs/ac-${n}`;

afterAll(() => {
  if (ORIGINAL_CLIENT_ID !== undefined) process.env.GOOGLE_CLIENT_ID = ORIGINAL_CLIENT_ID;
  if (ORIGINAL_JWT_SECRET !== undefined) process.env.AUTH_JWT_SECRET = ORIGINAL_JWT_SECRET;
  setEmailSender(null);
});

// Capturing sender — each test starts with a fresh inbox.
class CapturingSender implements EmailSender {
  sent: EmailMessage[] = [];
  async send(message: EmailMessage): Promise<void> {
    this.sent.push(message);
  }
}

let sender: CapturingSender;
const app = new Hono();
app.onError(errorHandler);
app.route("/api/auth", auth);
app.route("/api/waitlist", waitlist);

const createdEmails: string[] = [];

beforeAll(async () => {
  // Clean slate for the dev user so rate limiters and previous tokens don't interfere.
});

beforeEach(async () => {
  sender = new CapturingSender();
  setEmailSender(sender);
  await resetRateLimits();
});

afterAll(async () => {
  if (createdEmails.length) {
    const ids = (
      await db
        .select({ id: users.id })
        .from(users)
        .where(inArray(users.email, createdEmails))
    ).map((r) => r.id);
    if (ids.length) {
      await db.delete(authTokens).where(inArray(authTokens.userId, ids)).catch(() => {});
      await db.delete(users).where(inArray(users.id, ids)).catch(() => {});
    }
  }
});

function uniqueEmail(prefix: string): string {
  const e = `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
  createdEmails.push(e);
  return e;
}

function extractLinkToken(text: string): string | null {
  const m = text.match(/token=([^\s&]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

describe("POST /api/auth/signup", () => {
  it("creates a user, issues a JWT, and emails a verification link", async () => {
    const email = uniqueEmail("signup-ok");
    const res = await app.request("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "correctbattery" }),
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.user.email).toBe(email);
    expect(body.user.emailVerified).toBe(false);
    expect(typeof body.token).toBe("string");

    // User row with a password hash exists.
    const user = await getUserByEmail(email);
    expect(user?.passwordHash).toMatch(/^scrypt\$/);

    // Verification email was sent with a link we can extract.
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0].to).toBe(email);
    expect(extractLinkToken(sender.sent[0].text)).toBeTruthy();
  });

  it("rejects a short password", async () => {
    const res = await app.request("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: uniqueEmail("shortpw"), password: "short" }),
    });
    expect(res.status).toBe(400);
  });

  it("returns 409 when the email already has a password", async () => {
    const email = uniqueEmail("dup");
    await app.request("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "firstsignupok" }),
    });
    const second = await app.request("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "secondsignupok" }),
    });
    expect(second.status).toBe(409);
  });

  function signup(email: string, password: string) {
    return app.request("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
  }

  it.each([
    ["verified", true],
    ["unverified", false],
  ])("creates nothing for an existing %s account without a password", async (_label, verified) => {
    const email = uniqueEmail("signup-existing");
    const existing = await upsertUserByEmail(email);
    // Stamped directly: markEmailVerified also sends the welcome email.
    if (verified) {
      await db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, existing.id));
    }

    const res = await signup(email, "correctbattery");

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.token).toBeUndefined();
    expect(body.user).toBeUndefined();
    expect((await getUserByEmail(email))?.passwordHash).toBeNull();
    expect(sender.sent).toHaveLength(0);
  });

  it("answers identically whether or not the existing account has a password", async () => {
    const withoutPassword = uniqueEmail("signup-same-a");
    await upsertUserByEmail(withoutPassword);
    const withPassword = uniqueEmail("signup-same-b");
    await signup(withPassword, "firstsignupok");

    const a = await signup(withoutPassword, "correctbattery");
    const b = await signup(withPassword, "correctbattery");

    expect(a.status).toBe(b.status);
    expect(await a.json()).toEqual(await b.json());
  });

  it("lets exactly one of several concurrent signups create the account", async () => {
    const email = uniqueEmail("signup-race");
    const passwords = ["racepassword-0", "racepassword-1", "racepassword-2", "racepassword-3"];

    const responses = await Promise.all(passwords.map((p) => signup(email, p)));

    const statuses = responses.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409, 409, 409]);
    const winner = passwords[responses.findIndex((r) => r.status === 201)];
    const stored = await getUserByEmail(email);
    expect(await verifyPassword(winner, stored!.passwordHash!)).toBe(true);
    expect(sender.sent).toHaveLength(1);
  });

  it("reports every losing concurrent create as an existing account", async () => {
    const email = uniqueEmail("signup-race-service");
    const hashes = ["scrypt$a$0", "scrypt$a$1", "scrypt$a$2", "scrypt$a$3"];

    const results = await Promise.allSettled(
      hashes.map((passwordHash) => createUserWithPassword({ email, passwordHash })),
    );

    const created = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(created).toHaveLength(1);
    expect(rejected).toHaveLength(3);
    for (const r of rejected) expect(r.reason).toBeInstanceOf(ValidationError);
  });

  it("leaves the emailed reset link as the way to add a password", async () => {
    const email = uniqueEmail("signup-add-password");
    await upsertUserByEmail(email);
    await signup(email, "rejectedattempt");

    const requested = await app.request("/api/auth/password-reset", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
    expect(requested.status).toBe(200);
    const token = extractLinkToken(sender.sent[0].text);

    const confirmed = await app.request("/api/auth/password-reset/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, password: "chosenbyowner" }),
    });
    expect(confirmed.status).toBe(200);

    const login = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "chosenbyowner" }),
    });
    expect(login.status).toBe(200);
  });
});

describe("POST /api/auth/resend-verification", () => {
  it("sends one email then 429s a rapid second resend (60s cooldown)", async () => {
    const email = uniqueEmail("resend-cooldown");
    const signup = await app.request("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "correctbattery" }),
    });
    const { token } = await signup.json();
    sender.sent.length = 0; // drop the signup verification email — isolate the resends

    const first = await app.request("/api/auth/resend-verification", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(first.status).toBe(200);
    expect(sender.sent).toHaveLength(1);

    // Immediate second attempt is inside the 60s cooldown → blocked, no extra send.
    const second = await app.request("/api/auth/resend-verification", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(second.status).toBe(429);
    const body = await second.json();
    expect(body.retryAfterSec).toBeGreaterThan(0);
    expect(sender.sent).toHaveLength(1);
  });
});

describe("POST /api/auth/login", () => {
  it("succeeds with correct credentials", async () => {
    const email = uniqueEmail("login-ok");
    await app.request("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "correctbattery" }),
    });

    const res = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "correctbattery" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.user.email).toBe(email);
    expect(typeof body.token).toBe("string");
  });

  it("fails with wrong password", async () => {
    const email = uniqueEmail("login-badpw");
    await app.request("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "rightpassword" }),
    });
    const res = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "wrongpassword" }),
    });
    expect(res.status).toBe(401);
  });

  it("fails with unknown email (same shape as wrong password, no enumeration)", async () => {
    const res = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "nobody@example.com", password: "whatever123" }),
    });
    expect(res.status).toBe(401);
  });
});

describe("POST /api/auth/verify-email", () => {
  it("consumes the token and marks email_verified_at", async () => {
    const email = uniqueEmail("verify-ok");
    await app.request("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "correctbattery" }),
    });
    const token = extractLinkToken(sender.sent[0].text)!;

    const res = await app.request("/api/auth/verify-email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.user.emailVerified).toBe(true);

    const user = await getUserByEmail(email);
    expect(user?.emailVerifiedAt).not.toBeNull();
  });

  it("rejects re-using the same verification token", async () => {
    const email = uniqueEmail("verify-reuse");
    await app.request("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "correctbattery" }),
    });
    const token = extractLinkToken(sender.sent[0].text)!;

    const first = await app.request("/api/auth/verify-email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    expect(first.status).toBe(200);

    const second = await app.request("/api/auth/verify-email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    expect(second.status).toBe(400);
    const body = await second.json();
    expect(body.reason).toBe("consumed");
  });
});

describe("POST /api/auth/magic-link", () => {
  it("always returns 200 (doesn't leak whether the email exists)", async () => {
    const res = await app.request("/api/auth/magic-link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "someone-totally-new@example.com" }),
    });
    expect(res.status).toBe(200);
    // A token is still issued (signup-on-consume path).
    expect(sender.sent).toHaveLength(1);
  });

  it("consuming the link signs the user in AND marks email_verified_at", async () => {
    const email = uniqueEmail("magic");
    await app.request("/api/auth/magic-link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
    const token = extractLinkToken(sender.sent[0].text)!;

    const res = await app.request("/api/auth/magic-link/consume", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.user.email).toBe(email);
    expect(body.user.emailVerified).toBe(true);
    expect(typeof body.token).toBe("string");
  });
});

describe("POST /api/auth/password-reset", () => {
  it("confirm route sets a new password and auto-verifies the email", async () => {
    const email = uniqueEmail("pwreset");
    await app.request("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "originalpass" }),
    });
    sender.sent.length = 0; // drop the verification email

    const reqRes = await app.request("/api/auth/password-reset", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
    expect(reqRes.status).toBe(200);
    expect(sender.sent).toHaveLength(1);

    const token = extractLinkToken(sender.sent[0].text)!;
    const confirmRes = await app.request("/api/auth/password-reset/confirm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, password: "newstrongpassword" }),
    });
    expect(confirmRes.status).toBe(200);
    const body = await confirmRes.json();
    expect(body.user.emailVerified).toBe(true);

    // Old password no longer works; new one does.
    const oldLogin = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "originalpass" }),
    });
    expect(oldLogin.status).toBe(401);

    const newLogin = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "newstrongpassword" }),
    });
    expect(newLogin.status).toBe(200);
  });
});

describe("rate limiting", () => {
  it("returns 429 after too many login attempts", async () => {
    const email = uniqueEmail("rl");
    await app.request("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "rightpassword" }),
    });

    for (let i = 0; i < 5; i++) {
      await app.request("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password: "wrong" }),
      });
    }
    const blocked = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "wrong" }),
    });
    expect(blocked.status).toBe(429);
  });
});

describe("SIGNUP_DOMAIN_ALLOWLIST enforcement", () => {
  const ORIGINAL_ALLOWLIST = process.env.SIGNUP_DOMAIN_ALLOWLIST;

  beforeEach(() => {
    process.env.SIGNUP_DOMAIN_ALLOWLIST = "mindset.ai,memex.ai";
  });

  afterEach(() => {
    if (ORIGINAL_ALLOWLIST !== undefined) {
      process.env.SIGNUP_DOMAIN_ALLOWLIST = ORIGINAL_ALLOWLIST;
    } else {
      delete process.env.SIGNUP_DOMAIN_ALLOWLIST;
    }
  });

  it("rejects password signup from a disallowed domain and creates no user row", async () => {
    tagAc(AC(6)); tagAc(AC(2)); tagAc(AC(4)); tagAc(AC(10));
    const email = "blocked-signup@example.com";
    const res = await app.request("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "correctbattery" }),
    });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.code).toBe("domain_not_allowed");
    expect(await getUserByEmail(email)).toBeUndefined();
    expect(sender.sent).toHaveLength(0);
  });

  it("allows password signup from an allowed domain", async () => {
    tagAc(AC(1)); tagAc(AC(10));
    const email = `test-allowed-${Date.now()}@mindset.ai`;
    createdEmails.push(email);
    const res = await app.request("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "correctbattery" }),
    });
    expect(res.status).toBe(201);
  });

  it("magic-link send always returns {ok:true} regardless of domain (no enumeration)", async () => {
    tagAc(AC(8));
    const res = await app.request("/api/auth/magic-link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "blocked-ml@example.com" }),
    });
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
  });

  it("magic-link consume rejects a new account with a disallowed domain", async () => {
    tagAc(AC(7)); tagAc(AC(4));
    // Send succeeds; domain gate fires at consume time.
    await app.request("/api/auth/magic-link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "blocked-consume@example.com" }),
    });
    const token = extractLinkToken(sender.sent[0].text)!;
    sender.sent.length = 0;

    const res = await app.request("/api/auth/magic-link/consume", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.code).toBe("domain_not_allowed");
    expect(await getUserByEmail("blocked-consume@example.com")).toBeUndefined();
  });

  it("magic-link consume allows sign-in for an account that already exists with a disallowed domain", async () => {
    tagAc(AC(7));
    // Create the account before the restriction takes effect.
    delete process.env.SIGNUP_DOMAIN_ALLOWLIST;
    const email = uniqueEmail("existing-before-restriction");
    await app.request("/api/auth/magic-link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
    await app.request("/api/auth/magic-link/consume", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: extractLinkToken(sender.sent[0].text)! }),
    });
    sender.sent.length = 0;

    // Restriction now active — existing user should still be able to sign in.
    process.env.SIGNUP_DOMAIN_ALLOWLIST = "mindset.ai,memex.ai";
    await app.request("/api/auth/magic-link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
    const res = await app.request("/api/auth/magic-link/consume", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: extractLinkToken(sender.sent[0].text)! }),
    });
    expect(res.status).toBe(200);
    expect((await res.json()).user.email).toBe(email);
  });

  it("imposes no restriction when SIGNUP_DOMAIN_ALLOWLIST is unset", async () => {
    tagAc(AC(9));
    delete process.env.SIGNUP_DOMAIN_ALLOWLIST;
    const email = uniqueEmail("unrestricted");
    const res = await app.request("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "correctbattery" }),
    });
    expect(res.status).toBe(201);
  });

  it("waitlist accepts any email domain even when SIGNUP_DOMAIN_ALLOWLIST is set", async () => {
    tagAc(AC(3));
    const res = await app.request("/api/waitlist", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "external@anydomain.io", name: "Test User", company: "Acme" }),
    });
    expect(res.status).toBe(201);
  });
});

describe("Google SSO (dev-mode fallback)", () => {
  it("issues our JWT and reports emailVerified=true for the dev user", async () => {
    // dev-mode: GOOGLE_CLIENT_ID unset → any idToken gets the dev user.
    await markEmailVerified(
      (await db.insert(users).values({ email: "dev@memex.ai" } as any).onConflictDoNothing().returning())[0]?.id ??
        (await getUserByEmail("dev@memex.ai"))!.id
    ).catch(() => {});

    const res = await app.request("/api/auth/sso/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: "" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.user.email).toBe("dev@memex.ai");
    expect(body.user.emailVerified).toBe(true);
    expect(typeof body.token).toBe("string");
  });
});

// Endpoint-level coverage for the memex_known hint cookie (mindset-prod/memex-website
// spec-15 ac-1): every successful auth endpoint must emit it. The cookie's *attributes*
// (Domain=.memex.ai etc.) are unit-tested against a memex.ai host in
// auth/known-cookie.test.ts; here APP_BASE_URL is the test default (localhost), so we
// only assert the cookie is set — the marketing site's signal that the user is known.
describe("memex_known cookie is set on successful auth (spec-15 ac-1)", () => {
  const AC15_1 = "mindset-prod/memex-website/specs/spec-15/acs/ac-1";
  const knownCookieSet = (res: Response) =>
    /(^|[,;\s])memex_known=1(;|$)/.test(res.headers.get("set-cookie") ?? "");

  it("password signup sets it", async () => {
    tagAc(AC15_1);
    const res = await app.request("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: uniqueEmail("known-signup"), password: "correctbattery" }),
    });
    expect(res.status).toBe(201);
    expect(knownCookieSet(res)).toBe(true);
  });

  it("password login sets it", async () => {
    tagAc(AC15_1);
    const email = uniqueEmail("known-login");
    await app.request("/api/auth/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "correctbattery" }),
    });
    const res = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "correctbattery" }),
    });
    expect(res.status).toBe(200);
    expect(knownCookieSet(res)).toBe(true);
  });

  it("magic-link consume sets it", async () => {
    tagAc(AC15_1);
    const email = uniqueEmail("known-magic");
    await app.request("/api/auth/magic-link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
    const res = await app.request("/api/auth/magic-link/consume", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: extractLinkToken(sender.sent[0].text)! }),
    });
    expect(res.status).toBe(200);
    expect(knownCookieSet(res)).toBe(true);
  });

  it("Google SSO (dev fallback) sets it", async () => {
    tagAc(AC15_1);
    await markEmailVerified(
      (await db.insert(users).values({ email: "dev@memex.ai" } as any).onConflictDoNothing().returning())[0]?.id ??
        (await getUserByEmail("dev@memex.ai"))!.id,
    ).catch(() => {});
    const res = await app.request("/api/auth/sso/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken: "" }),
    });
    expect(res.status).toBe(200);
    expect(knownCookieSet(res)).toBe(true);
  });
});
