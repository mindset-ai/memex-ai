// spec-665 t-4 (ac-10, std-17) — the load balancer sends test-result uploads to memex-ingest and
// everything else to memex-api, proven over real HTTP after every deploy.
//
// Both services run the same image, so a response is identical whichever answered — except for
// `x-memex-service`, which app.ts stamps from Cloud Run's own K_SERVICE on exactly the paths
// probed here. That header is the only way to tell the two apart from outside, and it is what
// these checks read.
//
// The ROUTE check runs only once the env declares the route live (INGEST_ROUTE=live in
// memex-<env>-deploy-env, set by the operator after scripts/provision-ingest-route.sh). Before
// that, the first deploys of memex-ingest go out with /api/test-events still on memex-api, and a
// smoke that failed them would block the very deploy that creates the service the route needs.
// It skips VISIBLY (std-26 Gotcha #8: skipped ≠ passed), and the moment the env says `live` it
// is mandatory.

import { describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { SMOKE_BASE_URL } from "./smoke-env.js";

const AC10 = "mindset-prod/memex-building-itself/specs/spec-665/acs/ac-10";
const HEADER = "x-memex-service";
const API_SERVICE = process.env.SMOKE_API_SERVICE || "memex-api";
const INGEST_SERVICE = process.env.SMOKE_INGEST_SERVICE || "memex-ingest";
const ROUTE_LIVE = process.env.SMOKE_INGEST_ROUTE === "live";

describe(`ingest route smoke @ ${SMOKE_BASE_URL}`, () => {
  it(`GET /api/health is answered by ${API_SERVICE}`, async () => {
    tagAc(AC10);
    const res = await fetch(`${SMOKE_BASE_URL}/api/health`);
    expect(res.status).toBe(200);
    expect(res.headers.get(HEADER)).toBe(API_SERVICE);
  });

  it.skipIf(!ROUTE_LIVE)(
    `POST /api/test-events/batch is answered by ${INGEST_SERVICE} (non-5xx, credential refused)`,
    async () => {
      tagAc(AC10);
      // No credential: non-destructive. The route refuses it (401) — what matters is WHO refused.
      const res = await fetch(`${SMOKE_BASE_URL}/api/test-events/batch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ events: [] }),
      });
      expect(res.status).toBeLessThan(500);
      expect(res.headers.get(HEADER)).toBe(INGEST_SERVICE);
    },
  );

  it.skipIf(!ROUTE_LIVE)(`POST /api/test-events (single) is answered by ${INGEST_SERVICE}`, async () => {
    tagAc(AC10);
    const res = await fetch(`${SMOKE_BASE_URL}/api/test-events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBeLessThan(500);
    expect(res.headers.get(HEADER)).toBe(INGEST_SERVICE);
  });
});
