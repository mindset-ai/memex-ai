// spec-644 dec-1 (ac-9) — the REAL app wires the robots-noindex middleware ahead of
// every route, so `/api/health` and an unknown path both carry the header on a
// non-prod deploy and neither does on prod. A unit test on a mini app proves the
// middleware's logic; this proves it is actually registered in app.ts.

import { afterEach, describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { app } from "../app.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-644/acs/ac-${n}`;
const ORIGINAL = process.env.MEMEX_DEPLOY_ENV;

afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.MEMEX_DEPLOY_ENV;
  else process.env.MEMEX_DEPLOY_ENV = ORIGINAL;
});

describe("spec-644: app.ts stamps X-Robots-Tag only on non-prod deploys", () => {
  it.each(["/api/health", "/api/definitely-not-a-route-spec-644"])(
    "int → %s has X-Robots-Tag: noindex, nofollow",
    async (path) => {
      tagAc(AC(9));
      process.env.MEMEX_DEPLOY_ENV = "int";
      const res = await app.request(path);
      expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    },
  );

  it.each(["prod", undefined])("%s → /api/health has no X-Robots-Tag", async (env) => {
    tagAc(AC(9));
    tagAc(AC(3));
    if (env === undefined) delete process.env.MEMEX_DEPLOY_ENV;
    else process.env.MEMEX_DEPLOY_ENV = env;
    const res = await app.request("/api/health");
    expect(res.headers.get("x-robots-tag")).toBeNull();
  });
});
