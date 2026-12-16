// spec-676 t-1 (ac-9, std-17) — the running instance's REAL V8 heap limit matches the ceiling
// the repo declares, proven over real HTTP after every deploy.
//
// Every other check on the heap reads the source: scripts/deploy-config.sh's values, deploy.sh's
// flags, the pre-flight's arithmetic. On 2026-12-10 the source said `--memory 512Mi` and no heap
// ceiling while the live prod service carried 2Gi and NODE_OPTIONS=--max-old-space-size=1536,
// set by hand. Nothing that reads the source can see that. This reads the outcome: app.ts stamps
// `x-memex-heap-limit-mb` (v8.getHeapStatistics().heap_size_limit, whole MB) beside
// `x-memex-service` on the paths probed here, and the declared ceiling arrives from the SAME
// declaration deploy.sh applies.
//
// HOW THE DECLARED VALUE GETS HERE. scripts/deploy-config.sh assigns and exports API_HEAP_MB and
// INGEST_HEAP_MB. `make smoke-<env>` sources that file (under `set -a`) in the shell that starts
// vitest, and smoke-with-db.sh sources it too, so the numbers below are that file's — there is no
// second copy to drift. heap-declaration.spec-676.regression.test.ts pins the path.
//
// THE COMPARISON is not equality: V8 reports old generation plus young generation, so the limit
// sits a little above --max-old-space-size. See HEAP_LIMIT_TOLERANCE_MB for the measurements.
//
// SKIPS, visibly (std-26 Gotcha #8: skipped ≠ passed):
//   - no declared value AND no SMOKE_ENV: a bare `vitest run` outside `make smoke-<env>`.
//     Under `make smoke-<env>` a missing declaration is a FAILURE, not a skip.
//   - the memex-ingest check, until the env declares the route live (INGEST_ROUTE=live), exactly
//     as ingest-route.smoke.test.ts does: before that, /api/test-events is answered by memex-api
//     and there is no way to reach memex-ingest from outside.

import { describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { SMOKE_BASE_URL, SMOKE_ENV } from "./smoke-env.js";
import { HEAP_LIMIT_TOLERANCE_MB, heapLimitMatches } from "../deploy/heap-declaration.js";

const AC9 = "mindset-prod/memex-building-itself/specs/spec-676/acs/ac-9";
const SERVICE_HEADER = "x-memex-service";
const HEAP_HEADER = "x-memex-heap-limit-mb";
const API_SERVICE = process.env.SMOKE_API_SERVICE || "memex-api";
const INGEST_SERVICE = process.env.SMOKE_INGEST_SERVICE || "memex-ingest";
const ROUTE_LIVE = process.env.SMOKE_INGEST_ROUTE === "live";
const DECLARED_API = process.env.API_HEAP_MB ?? "";
const DECLARED_INGEST = process.env.INGEST_HEAP_MB ?? "";
/** A bare ad-hoc run has neither; `make smoke-<env>` always sets SMOKE_ENV. */
const AD_HOC = SMOKE_ENV === "";

function declaredMb(name: string, raw: string): number {
  if (!/^[1-9][0-9]*$/.test(raw)) {
    throw new Error(
      `${name}='${raw}' did not reach the smoke as a positive integer. It is declared in ` +
        `scripts/deploy-config.sh and exported to this run by \`make smoke-<env>\`.`,
    );
  }
  return Number(raw);
}

function expectDeclaredLimit(res: Response, service: string, declared: number): void {
  expect(res.headers.get(SERVICE_HEADER)).toBe(service);
  const raw = res.headers.get(HEAP_HEADER);
  expect(raw ?? "", `${service} sent no usable ${HEAP_HEADER} header`).toMatch(/^[1-9][0-9]*$/);
  const actual = Number(raw);
  expect(
    heapLimitMatches(actual, declared),
    `${service} is running with a ${actual} MB heap limit; scripts/deploy-config.sh declares ` +
      `${declared} MB (accepted: ${declared}..${declared + HEAP_LIMIT_TOLERANCE_MB} MB)`,
  ).toBe(true);
}

describe(`heap limit smoke @ ${SMOKE_BASE_URL}`, () => {
  it.skipIf(AD_HOC && DECLARED_API === "")(
    `${API_SERVICE} runs with the declared heap ceiling (API_HEAP_MB=${DECLARED_API || "unset"})`,
    async () => {
      tagAc(AC9);
      const declared = declaredMb("API_HEAP_MB", DECLARED_API);
      const res = await fetch(`${SMOKE_BASE_URL}/api/health`);
      expect(res.status).toBe(200);
      expectDeclaredLimit(res, API_SERVICE, declared);
    },
  );

  it.skipIf(!ROUTE_LIVE || (AD_HOC && DECLARED_INGEST === ""))(
    `${INGEST_SERVICE} runs with the declared heap ceiling (INGEST_HEAP_MB=${DECLARED_INGEST || "unset"})`,
    async () => {
      tagAc(AC9);
      const declared = declaredMb("INGEST_HEAP_MB", DECLARED_INGEST);
      // No credential: non-destructive, refused with a 401 — by memex-ingest, which is the point.
      const res = await fetch(`${SMOKE_BASE_URL}/api/test-events/batch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ events: [] }),
      });
      expect(res.status).toBeLessThan(500);
      expectDeclaredLimit(res, INGEST_SERVICE, declared);
    },
  );
});
