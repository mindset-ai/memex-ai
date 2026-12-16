// spec-676 t-1 (ac-9) — the REAL app reports the heap limit this process is running with, on the
// paths the post-deploy smoke probes, and only where Cloud Run names the service.
//
// The smoke (__smoke__/heap-limit.smoke.test.ts) can only run against a deployed host. This is
// its local half: it proves the header exists, carries this process's actual
// v8 heap_size_limit, and that the limit really does follow --max-old-space-size the way the
// smoke's comparison assumes.

import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { getHeapStatistics } from "node:v8";
import { tagAc } from "@memex-ai-ac/vitest";
import { heapLimitMatches } from "../deploy/heap-declaration.js";

const AC9 = "mindset-prod/memex-building-itself/specs/spec-676/acs/ac-9";
const HEADER = "x-memex-heap-limit-mb";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

/** app.ts reads K_SERVICE once, at load, so each case loads its own copy. */
async function appWithService(service: string | undefined) {
  if (service === undefined) vi.stubEnv("K_SERVICE", "");
  else vi.stubEnv("K_SERVICE", service);
  vi.resetModules();
  return (await import("../app.js")).app;
}

describe("spec-676: app.ts stamps the instance's real heap limit", () => {
  it("GET /api/health on a Cloud Run service carries this process's heap_size_limit, in whole MB", async () => {
    tagAc(AC9);
    const app = await appWithService("memex-api");
    const res = await app.request("/api/health");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-memex-service")).toBe("memex-api");
    expect(res.headers.get(HEADER)).toBe(String(Math.round(getHeapStatistics().heap_size_limit / (1024 * 1024))));
  });

  it("the ingest paths carry it too, so memex-ingest can be read through the load balancer", async () => {
    tagAc(AC9);
    const app = await appWithService("memex-ingest");
    const res = await app.request("/api/test-events/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ events: [] }),
    });
    expect(res.status).toBeLessThan(500);
    expect(res.headers.get("x-memex-service")).toBe("memex-ingest");
    expect(res.headers.get(HEADER)).toMatch(/^[1-9][0-9]*$/);
  });

  it("is absent off Cloud Run, and absent from every other path", async () => {
    tagAc(AC9);
    const local = await appWithService(undefined);
    expect((await local.request("/api/health")).headers.get(HEADER)).toBeNull();
    const deployed = await appWithService("memex-api");
    expect((await deployed.request("/api/definitely-not-a-route-spec-676")).headers.get(HEADER)).toBeNull();
  });

  it.each([1536, 384])(
    "a Node process started with --max-old-space-size=%i reports a limit the smoke accepts for it",
    (declared) => {
      tagAc(AC9);
      const out = execFileSync(
        process.execPath,
        ["-e", "console.log(Math.round(require('node:v8').getHeapStatistics().heap_size_limit/1048576))"],
        { encoding: "utf-8", env: { ...process.env, NODE_OPTIONS: `--max-old-space-size=${declared}` } },
      );
      const actual = Number(out.trim());
      expect(heapLimitMatches(actual, declared), `reported ${actual} MB`).toBe(true);
      // And not the OTHER service's declaration: the comparison can tell the two apart.
      expect(heapLimitMatches(actual, declared === 1536 ? 384 : 1536)).toBe(false);
    },
  );
});
