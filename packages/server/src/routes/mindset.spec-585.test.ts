// spec-585 t-1: the in-app agent session route and the config it depends on.
//
// Router-level: the route is mounted behind a stub that plays the strict
// sessionMiddleware + memexResolver (they are tested in their own suites), and
// Mindset is a stubbed `fetch`. The claims are about exactly what the route sends
// to Mindset, what it hands back, and what it never logs.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { tagAc } from "@memex-ai-ac/vitest";
import { MINDSET_AGENTS } from "@memex/shared";
import { mindsetRouter } from "./mindset.js";
import { readMindsetConfig, MindsetConfigError } from "../mindset/config.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-585";
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;

const KEY = "msk_test_key_value_never_logged";
const CREDENTIAL = "sess_opaque_credential_never_logged";
const USER_ID = "11111111-2222-4333-8444-555555555555";
const MEMEX_ID = "99999999-8888-4777-8666-555555555555";

const ON_ENV = {
  MINDSET_HOST: "eu.mindset.ai",
  MINDSET_ORG: "memex-ai",
  MINDSET_ENV: "original",
  MINDSET_ORG_API_KEY: KEY,
};

function makeApp(opts: { authenticated?: boolean } = {}) {
  const app = new Hono();
  app.use(
    "*",
    createMiddleware(async (c, next) => {
      // The strict sessionMiddleware 401s an anonymous caller before any route.
      if (opts.authenticated === false) return c.json({ error: "Unauthorized" }, 401);
      c.set("user" as never, { id: USER_ID, email: "agent-user@example.com", status: "active" });
      c.set("currentMemexId" as never, MEMEX_ID);
      await next();
    }),
  );
  app.route("/api/:namespace/:memex/mindset", mindsetRouter);
  return app;
}

const call = (app: Hono, agent: string) => app.request(`/api/acme/main/mindset/session?agent=${agent}`);

let fetchMock: ReturnType<typeof vi.fn>;
let logged: string[];

beforeEach(() => {
  for (const [k, v] of Object.entries(ON_ENV)) vi.stubEnv(k, v);
  fetchMock = vi.fn(async () =>
    new Response(JSON.stringify({ session: CREDENTIAL, enabledFeatures: ["widgets", "x-beta"] }), {
      status: 201,
      headers: { "content-type": "application/json" },
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
  logged = [];
  const capture = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
  vi.spyOn(console, "log").mockImplementation(capture);
  vi.spyOn(console, "warn").mockImplementation(capture);
  vi.spyOn(console, "error").mockImplementation(capture);
});

afterEach(() => {
  // std-37 cl-3: restore every global stub.
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("GET /api/<ns>/<mx>/mindset/session — what Memex sends Mindset", () => {
  it("makes exactly one POST to the configured org + Environment, key in x-api-key, never Authorization", async () => {
    tagAc(AC(8));
    tagAc(AC(2));
    const res = await call(makeApp(), "memex-skills");
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://eu.mindset.ai/api/v1/orgs/memex-ai/envs/original/agent-sessions");
    expect(init.method).toBe("POST");
    const headers = new Headers(init.headers);
    expect(headers.get("x-api-key")).toBe(KEY);
    expect(headers.get("authorization")).toBeNull();
  });

  it("sends exactly { user: { externalId }, agent, createUserIfNeeded: true, attribution } and nothing else", async () => {
    tagAc(AC(8));
    await call(makeApp(), "memex-drift");
    const body = JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string);
    expect(body).toEqual({
      user: { externalId: USER_ID },
      agent: "memex-drift",
      createUserIfNeeded: true,
      attribution: { memex_id: MEMEX_ID, namespace: "acme/main", mode: "drift" },
    });
  });

  it("accepts every one of the seven handles", async () => {
    tagAc(AC(10));
    for (const { handle } of MINDSET_AGENTS) {
      expect((await call(makeApp(), handle)).status).toBe(200);
    }
    expect(fetchMock).toHaveBeenCalledTimes(MINDSET_AGENTS.length);
  });
});

describe("what Memex hands back", () => {
  it("forwards Mindset's body byte-for-byte, enabledFeatures included, with cache-control: no-store", async () => {
    tagAc(AC(9));
    const upstreamBody = `{"session":"${CREDENTIAL}","enabledFeatures":["widgets","x-beta"],"extra":{"kept":true}}`;
    fetchMock.mockResolvedValueOnce(new Response(upstreamBody, { status: 201 }));
    const res = await call(makeApp(), "memex-spec");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toBe(upstreamBody);
  });

  it("turns any non-2xx from Mindset into a 502 that carries none of the upstream body", async () => {
    tagAc(AC(9));
    for (const status of [400, 401, 403, 404, 500]) {
      fetchMock.mockResolvedValueOnce(new Response(`{"code":"upstream_secret_detail_${status}"}`, { status }));
      const res = await call(makeApp(), "memex-spec");
      expect(res.status).toBe(502);
      expect(await res.text()).not.toContain("upstream_secret_detail");
    }
  });

  it("turns an unreachable Mindset into a 502", async () => {
    tagAc(AC(9));
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect((await call(makeApp(), "memex-spec")).status).toBe(502);
  });
});

describe("what the route refuses without asking Mindset", () => {
  it("404s a handle that is not one of Memex's seven", async () => {
    tagAc(AC(10));
    for (const handle of ["someone-elses-agent", "", "memex-spec%20", "MEMEX-SPEC"]) {
      expect((await call(makeApp(), handle)).status).toBe(404);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never reaches Mindset for an unauthenticated caller", async () => {
    tagAc(AC(10));
    const res = await call(makeApp({ authenticated: false }), "memex-spec");
    expect([401, 404]).toContain(res.status);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers 503 mindset_not_configured when all four values are unset", async () => {
    tagAc(AC(36));
    vi.unstubAllEnvs();
    for (const k of Object.keys(ON_ENV)) vi.stubEnv(k, "");
    const res = await call(makeApp(), "memex-spec");
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("mindset_not_configured");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("the key and the credential are never logged", () => {
  it("success, refusal and unreachable paths log neither the org key nor the session credential", async () => {
    tagAc(AC(10));
    tagAc(AC(2));
    await call(makeApp(), "memex-spec");
    fetchMock.mockResolvedValueOnce(new Response(`{"session":"${CREDENTIAL}"}`, { status: 404 }));
    await call(makeApp(), "memex-spec");
    fetchMock.mockRejectedValueOnce(new Error(`boom ${KEY}`));
    await call(makeApp(), "memex-spec");
    expect(logged.length).toBeGreaterThan(0);
    const all = logged.join("\n");
    expect(all).not.toContain(KEY);
    expect(all).not.toContain(CREDENTIAL);
  });
});

describe("readMindsetConfig — all, none, or refuse", () => {
  it("is on with all four values, normalising the host", () => {
    tagAc(AC(7));
    expect(readMindsetConfig({ ...ON_ENV, MINDSET_HOST: "https://eu.mindset.ai/" })).toEqual({
      status: "on",
      host: "eu.mindset.ai",
      org: "memex-ai",
      env: "original",
      apiKey: KEY,
    });
  });

  it("is off with none of them — the explicit agents-off mode", () => {
    tagAc(AC(36));
    expect(readMindsetConfig({})).toEqual({ status: "off" });
    expect(readMindsetConfig({ MINDSET_HOST: " ", MINDSET_ORG: "" })).toEqual({ status: "off" });
  });

  it("refuses a partial set, naming exactly what is missing", () => {
    tagAc(AC(36));
    tagAc(AC(7));
    const partial = { MINDSET_HOST: "eu.mindset.ai", MINDSET_ORG: "memex-ai" };
    expect(() => readMindsetConfig(partial)).toThrow(MindsetConfigError);
    try {
      readMindsetConfig(partial);
    } catch (err) {
      expect((err as MindsetConfigError).missing).toEqual(["MINDSET_ENV", "MINDSET_ORG_API_KEY"]);
      expect((err as Error).message).not.toContain("undefined");
    }
  });
});

describe("GET …/mindset/config — the per-mode engine switch", () => {
  const config = async () => (await makeApp().request("/api/acme/main/mindset/config")).json();

  it("puts every mode on Mindset when it is configured, and carries no secret", async () => {
    tagAc(AC(17));
    const body = await config();
    expect(body.status).toBe("on");
    expect(body.host).toBe("eu.mindset.ai");
    expect(Object.values(body.engines)).toEqual(MINDSET_AGENTS.map(() => "mindset"));
    expect(JSON.stringify(body)).not.toContain(KEY);
    expect(JSON.stringify(body)).not.toContain("memex-ai");
  });

  it("MINDSET_LEGACY_MODES flips just the named modes back — the rollback lever", async () => {
    tagAc(AC(17));
    vi.stubEnv("MINDSET_LEGACY_MODES", "skills, spec");
    const { engines } = await config();
    expect(engines.skills).toBe("legacy");
    expect(engines.spec).toBe("legacy");
    expect(engines.drift).toBe("mindset");
  });

  it("with Mindset unconfigured every surface stays on the legacy engine", async () => {
    tagAc(AC(17));
    for (const k of Object.keys(ON_ENV)) vi.stubEnv(k, "");
    const body = await config();
    expect(body.status).toBe("off");
    expect(Object.values(body.engines).every((e) => e === "legacy")).toBe(true);
  });

  it("the e2e fake is never honoured in production", async () => {
    tagAc(AC(18));
    vi.stubEnv("MEMEX_MINDSET_FAKE", "1");
    expect((await config()).fake).toBe(true);
    expect(await (await call(makeApp(), "memex-spec")).json()).toEqual({ session: "fake-session", enabledFeatures: [] });
    vi.stubEnv("NODE_ENV", "production");
    expect((await config()).fake).toBeUndefined();
    await call(makeApp(), "memex-spec");
    expect(fetchMock).toHaveBeenCalledTimes(1); // the real route ran
  });
});
