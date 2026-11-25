// spec-644 dec-1 (ac-9, ac-2, ac-3) — the X-Robots-Tag middleware stamps noindex
// on every response for an explicit non-prod deploy env, and NEVER for prod or an
// unset env (the prod-safe default).

import { afterEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  NOINDEX_HEADER_VALUE,
  isNonProdDeploy,
  robotsNoindex,
} from "./robots-noindex.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-644/acs/ac-${n}`;

function miniApp() {
  const app = new Hono();
  app.use("*", robotsNoindex);
  app.get("/api/health", (c) => c.json({ status: "ok" }));
  app.get("/api/live", (c) => {
    c.header("X-Robots-Tag", "noindex");
    return c.json({});
  });
  app.get("/boom", () => {
    throw new Error("boom");
  });
  app.onError((_err, c) => c.json({ error: "internal" }, 500));
  return app;
}

const ORIGINAL = process.env.MEMEX_DEPLOY_ENV;
afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.MEMEX_DEPLOY_ENV;
  else process.env.MEMEX_DEPLOY_ENV = ORIGINAL;
});

describe("spec-644 robots-noindex middleware", () => {
  it("isNonProdDeploy: only an explicit non-prod value is non-prod", () => {
    tagAc(AC(9));
    expect(isNonProdDeploy("int")).toBe(true);
    expect(isNonProdDeploy(" INT ")).toBe(true);
    expect(isNonProdDeploy("prod")).toBe(false);
    expect(isNonProdDeploy("PROD")).toBe(false);
    expect(isNonProdDeploy("")).toBe(false);
    expect(isNonProdDeploy(undefined)).toBe(false);
  });

  it.each(["/api/health", "/nope", "/boom"])(
    "MEMEX_DEPLOY_ENV=int → %s carries X-Robots-Tag: noindex, nofollow",
    async (path) => {
      tagAc(AC(9));
      tagAc(AC(2));
      process.env.MEMEX_DEPLOY_ENV = "int";
      const res = await miniApp().request(path);
      expect(res.headers.get("x-robots-tag")).toBe(NOINDEX_HEADER_VALUE);
    },
  );

  it.each([
    ["prod", "/api/health"],
    ["prod", "/nope"],
    [undefined, "/api/health"],
    [undefined, "/boom"],
  ])("MEMEX_DEPLOY_ENV=%s → %s carries NO X-Robots-Tag", async (env, path) => {
    tagAc(AC(9));
    tagAc(AC(3));
    if (env === undefined) delete process.env.MEMEX_DEPLOY_ENV;
    else process.env.MEMEX_DEPLOY_ENV = env;
    const res = await miniApp().request(path);
    expect(res.headers.get("x-robots-tag")).toBeNull();
  });

  it("int → a route's own X-Robots-Tag (e.g. /api/live `noindex`) is kept, not overwritten", async () => {
    tagAc(AC(9));
    process.env.MEMEX_DEPLOY_ENV = "int";
    const res = await miniApp().request("/api/live");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
  });
});
