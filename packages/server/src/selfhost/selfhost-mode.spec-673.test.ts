// spec-673: the self-hosted Community edition's runtime switches (dec-3, dec-4).
//
// Every behaviour here is opt-in (MEMEX_SELF_HOSTED / MEMEX_ALLOWED_HOSTS / APP_BASE_URL),
// so each test also pins the hosted default to prove nothing changes without the flag (ac-6).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";

vi.mock("../db/connection.js", () => ({
  db: {
    query: {
      namespaces: { findFirst: vi.fn().mockResolvedValue(null) },
      memexes: { findFirst: vi.fn().mockResolvedValue(null) },
    },
  },
  runWithMemexId: (_id: string, fn: () => unknown) => fn(),
}));

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-673/acs/ac-${n}`;

beforeEach(() => {
  vi.resetModules();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("selfhost/mode", () => {
  it("isSelfHosted is true only for MEMEX_SELF_HOSTED=1", async () => {
    tagAc(AC(6));
    const { isSelfHosted } = await import("./mode.js");
    expect(isSelfHosted({})).toBe(false);
    expect(isSelfHosted({ MEMEX_SELF_HOSTED: "true" })).toBe(false);
    expect(isSelfHosted({ MEMEX_SELF_HOSTED: "1" })).toBe(true);
  });

  it("configuredHosts reads APP_BASE_URL's hostname and MEMEX_ALLOWED_HOSTS", async () => {
    tagAc(AC(13));
    const { configuredHosts } = await import("./mode.js");
    expect(configuredHosts({})).toEqual([]);
    expect(
      configuredHosts({
        APP_BASE_URL: "https://Memex.Example.com:8443",
        MEMEX_ALLOWED_HOSTS: " alt.example.com , internal:8080 ,,",
      }),
    ).toEqual(["memex.example.com", "alt.example.com", "internal"]);
    expect(configuredHosts({ APP_BASE_URL: "not a url" })).toEqual([]);
  });
});

describe("isDevMode under MEMEX_SELF_HOSTED (ac-9)", () => {
  it("is false and does not throw in production without a Google client", async () => {
    tagAc(AC(9));
    tagAc(AC(2));
    vi.stubEnv("GOOGLE_CLIENT_ID", "");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("MEMEX_SELF_HOSTED", "1");
    const { isDevMode } = await import("../middleware/session.js");
    expect(() => isDevMode()).not.toThrow();
    expect(isDevMode()).toBe(false);
  });

  it("hosted production without a Google client still throws (unchanged)", async () => {
    tagAc(AC(6));
    vi.stubEnv("GOOGLE_CLIENT_ID", "");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("MEMEX_SELF_HOSTED", "");
    const { isDevMode } = await import("../middleware/session.js");
    expect(() => isDevMode()).toThrow(/GOOGLE_CLIENT_ID is required/);
  });

  it("a token-less request to a session route is anonymous (401), not the dev user", async () => {
    tagAc(AC(9));
    tagAc(AC(2));
    vi.stubEnv("GOOGLE_CLIENT_ID", "");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("MEMEX_SELF_HOSTED", "1");
    const { Hono } = await import("hono");
    const { sessionMiddleware } = await import("../middleware/session.js");
    const app = new Hono();
    app.get("/api/whoami", sessionMiddleware, (c) => c.json({ user: (c.get("user" as never) as { email?: string })?.email }));
    const res = await app.request("/api/whoami");
    expect(res.status).toBe(401);
  });
});

describe("Google SSO and share comments without a Google client (ac-10)", () => {
  it("POST /api/auth/sso/google answers 404 and mints no session on a self-hosted instance", async () => {
    tagAc(AC(10));
    tagAc(AC(2));
    vi.stubEnv("GOOGLE_CLIENT_ID", "");
    vi.stubEnv("MEMEX_SELF_HOSTED", "1");
    const { sso } = await import("../routes/auth/sso.js");
    const res = await sso.request("/google", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ idToken: "" }),
    });
    expect(res.status).toBe(404);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.token).toBeUndefined();
    expect(String(body.error)).toMatch(/not configured/);
  });

  it("the share-comment author resolver refuses instead of resolving the dev user", async () => {
    tagAc(AC(10));
    tagAc(AC(2));
    vi.stubEnv("GOOGLE_CLIENT_ID", "");
    vi.stubEnv("MEMEX_SELF_HOSTED", "1");
    const { resolveAuthorizedCommenter } = await import("../routes/share.js");
    await expect(resolveAuthorizedCommenter(undefined)).rejects.toThrow(/Sign in to comment/);
    await expect(resolveAuthorizedCommenter("Bearer anything")).rejects.toThrow(/Sign in to comment/);
  });
});

describe("email sender selection (ac-11)", () => {
  it("self-hosted production without Postmark logs email instead of throwing", async () => {
    tagAc(AC(11));
    vi.stubEnv("POSTMARK_SERVER_TOKEN", "");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("MEMEX_SELF_HOSTED", "1");
    const { getEmailSender, setEmailSender, ConsoleEmailSender } = await import(
      "../services/email/sender.js"
    );
    setEmailSender(null);
    expect(getEmailSender()).toBeInstanceOf(ConsoleEmailSender);
  });

  it("hosted production without Postmark still gets the throwing sender (unchanged)", async () => {
    tagAc(AC(11));
    tagAc(AC(6));
    vi.stubEnv("POSTMARK_SERVER_TOKEN", "");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("MEMEX_SELF_HOSTED", "");
    const { getEmailSender, setEmailSender, NotConfiguredEmailSender } = await import(
      "../services/email/sender.js"
    );
    setEmailSender(null);
    expect(getEmailSender()).toBeInstanceOf(NotConfiguredEmailSender);
  });
});

describe("hostGuard (ac-13)", () => {
  async function guarded() {
    const { Hono } = await import("hono");
    const { hostGuard } = await import("../middleware/memex-resolver.js");
    const app = new Hono();
    app.use("*", hostGuard);
    app.all("*", (c) => c.json({ ok: true }));
    return app;
  }

  it("allows APP_BASE_URL's host and MEMEX_ALLOWED_HOSTS, still 404s any other host", async () => {
    tagAc(AC(13));
    vi.stubEnv("APP_BASE_URL", "https://memex.example.com");
    vi.stubEnv("MEMEX_ALLOWED_HOSTS", "memex.internal");
    const app = await guarded();
    const at = (host: string) => app.request("/api/health", { headers: { host } });
    expect((await at("memex.example.com")).status).toBe(200);
    expect((await at("memex.example.com:443")).status).toBe(200);
    expect((await at("memex.internal")).status).toBe(200);
    expect((await at("localhost")).status).toBe(200);
    expect((await at("evil.example.com")).status).toBe(404);
  });

  it("without the self-host env, an unknown host 404s exactly as before", async () => {
    tagAc(AC(13));
    tagAc(AC(6));
    vi.stubEnv("APP_BASE_URL", "");
    vi.stubEnv("MEMEX_ALLOWED_HOSTS", "");
    const app = await guarded();
    expect((await app.request("/x", { headers: { host: "memex.example.com" } })).status).toBe(404);
    expect((await app.request("/x", { headers: { host: "memex.ai" } })).status).toBe(200);
  });
});
