// spec-622 t-4 (dec-2 option c) — the memex-canary `partitions` probe.
//
// The canary is the alert that is RELIED ON for partition maintenance: it checks the
// outcome (what partitions exist) rather than the job, so a failed run, a run that never
// started, a paused or deleted schedule and a manual change all trip it alike.
//
// The predicate is a pure function (`evaluatePartitionState`) so the timing rules are
// pinned here with fixed clocks. The probe itself (`probePartitions`) is driven with a
// stubbed fetch for the transport failures: a non-200, a malformed body and a missing
// credential must all be FAILURES, never a skip (spec-243's rule).
//
// Retention 3 days, the daily run at 01:00 UTC. D is the day of the check. A partition
// becomes droppable once its whole range ended more than 72h before the run, so:
//   • after D's run, the oldest left is D-3 (upper bound D-2 00:00);
//   • between 00:00 and D's run, D-4 (upper bound D-3 00:00) is legitimately still there;
//   • if D's run is missed, D-4 is still there the next day, and the probe fails once
//     its upper bound is more than (3 + 1) days old — about 00:20 UTC on D+1, when the
//     canary first runs past 00:00.

import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  evaluatePartitionState,
  probePartitions,
  ENVS,
  // @ts-expect-error - untyped canary build script (no .d.ts)
} from "../../../../scripts/canary/probe.mjs";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-622";
const AC_PROBE = `${SPEC}/acs/ac-14`;
const AC_MISSED_RUN_ALERTS = `${SPEC}/acs/ac-2`;

const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
const PROBE_MJS = readFileSync(join(REPO_ROOT, "scripts", "canary", "probe.mjs"), "utf-8");

type Bounds = { name: string; from: string; to: string };

/** The endpoint's contract shape, with the defaults of a healthy prod. */
function state(overrides: {
  checkedAt: string;
  oldest: Bounds | null;
  daysAhead?: number;
  retentionDays?: number;
}) {
  return {
    retentionDays: 3,
    horizonDays: 60,
    newest: { name: "test_events_20270113", from: "2027-01-13T00:00:00.000Z", to: "2027-01-14T00:00:00.000Z" },
    daysAhead: 61,
    ...overrides,
  };
}

const day = (iso: string, name: string, nextIso: string): Bounds => ({
  name,
  from: `${iso}T00:00:00.000Z`,
  to: `${nextIso}T00:00:00.000Z`,
});

// D = 2026-11-14.
const D_MINUS_4 = day("2026-11-10", "test_events_20261110", "2026-11-11"); // upper bound D-3 00:00
const D_MINUS_3 = day("2026-11-11", "test_events_20261111", "2026-11-12"); // upper bound D-2 00:00

describe("spec-622 ac-14: the partitions predicate", () => {
  it("passes in the normal state, after the day's run has dropped D-4", () => {
    tagAc(AC_PROBE);
    const r = evaluatePartitionState(state({ checkedAt: "2026-11-14T12:00:00.000Z", oldest: D_MINUS_3 }));
    expect(r.ok).toBe(true);
  });

  it("passes at 00:30 UTC before the 01:00 run, while D-4 (upper bound D-3 00:00) is still attached", () => {
    tagAc(AC_PROBE);
    const r = evaluatePartitionState(state({ checkedAt: "2026-11-14T00:30:00.000Z", oldest: D_MINUS_4 }));
    expect(r.ok, r.detail).toBe(true);
  });

  it("passes up to the limit itself: an upper bound exactly (retention + 1) days old", () => {
    tagAc(AC_PROBE);
    const r = evaluatePartitionState(state({ checkedAt: "2026-11-15T00:00:00.000Z", oldest: D_MINUS_4 }));
    expect(r.ok, r.detail).toBe(true);
  });

  it("fails at 00:20 UTC the day after a missed run, while D-4 is still attached", () => {
    tagAc(AC_PROBE);
    tagAc(AC_MISSED_RUN_ALERTS);
    // D's 01:00 run never happened. By D+1 00:20, D-4's upper bound is 4d 20m old.
    const r = evaluatePartitionState(state({ checkedAt: "2026-11-15T00:20:00.000Z", oldest: D_MINUS_4 }));
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("test_events_20261110");
  });

  it("scales the lag limit with the configured retention", () => {
    tagAc(AC_PROBE);
    // At retention 5, D-4 is well inside the window: the limit is 6 days, not 4.
    const r = evaluatePartitionState(
      state({ checkedAt: "2026-11-15T00:20:00.000Z", oldest: D_MINUS_4, retentionDays: 5 }),
    );
    expect(r.ok, r.detail).toBe(true);
  });

  it("fails when only 44 days of partitions exist ahead", () => {
    tagAc(AC_PROBE);
    const r = evaluatePartitionState(
      state({ checkedAt: "2026-11-14T12:00:00.000Z", oldest: D_MINUS_3, daysAhead: 44 }),
    );
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("44");
  });

  it("passes at exactly 45 days ahead", () => {
    tagAc(AC_PROBE);
    const r = evaluatePartitionState(
      state({ checkedAt: "2026-11-14T12:00:00.000Z", oldest: D_MINUS_3, daysAhead: 45 }),
    );
    expect(r.ok, r.detail).toBe(true);
  });

  it("fails when there is no partition at all", () => {
    tagAc(AC_PROBE);
    const r = evaluatePartitionState(state({ checkedAt: "2026-11-14T12:00:00.000Z", oldest: null, daysAhead: 0 }));
    expect(r.ok).toBe(false);
  });

  it("fails on a malformed state rather than passing it", () => {
    tagAc(AC_PROBE);
    for (const bad of [
      null,
      "nope",
      {},
      state({ checkedAt: "not a date", oldest: D_MINUS_3 }),
      state({ checkedAt: "2026-11-14T12:00:00.000Z", oldest: { name: "x", from: "a", to: "b" } }),
      { ...state({ checkedAt: "2026-11-14T12:00:00.000Z", oldest: D_MINUS_3 }), retentionDays: "3" },
      { ...state({ checkedAt: "2026-11-14T12:00:00.000Z", oldest: D_MINUS_3 }), daysAhead: undefined },
    ]) {
      const r = evaluatePartitionState(bad);
      expect(r.ok, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("spec-622 ac-14: the partitions probe over HTTP", () => {
  const TOKEN_VAR = "CANARY_MCP_TOKEN_SPEC622_TEST";
  const cfg = { baseUrl: "https://canary.test", mcpTokenVar: TOKEN_VAR };
  const savedToken = process.env[TOKEN_VAR];

  afterEach(() => {
    vi.unstubAllGlobals();
    if (savedToken === undefined) delete process.env[TOKEN_VAR];
    else process.env[TOKEN_VAR] = savedToken;
  });

  function stubFetch(status: number, body: string) {
    const fetchMock = vi.fn(async () => new Response(body, { status }));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("calls the endpoint with the canary's mxt_ token and passes on a healthy state", async () => {
    tagAc(AC_PROBE);
    process.env[TOKEN_VAR] = "mxt_canary";
    const healthy = state({ checkedAt: new Date().toISOString(), oldest: null });
    const now = Date.now();
    healthy.oldest = {
      name: "test_events_x",
      from: new Date(now - 3 * 86_400_000).toISOString(),
      to: new Date(now - 2 * 86_400_000).toISOString(),
    };
    const fetchMock = stubFetch(200, JSON.stringify(healthy));

    const r = await probePartitions(cfg);

    expect(r.ok, r.detail).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://canary.test/api/ops/test-events-partitions");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer mxt_canary");
  });

  it("fails on a non-200 response", async () => {
    tagAc(AC_PROBE);
    process.env[TOKEN_VAR] = "mxt_canary";
    stubFetch(404, '{"error":"Not found"}');
    const r = await probePartitions(cfg);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("404");
  });

  it("fails on a 200 whose body is not JSON", async () => {
    tagAc(AC_PROBE);
    process.env[TOKEN_VAR] = "mxt_canary";
    stubFetch(200, "<html>oops</html>");
    const r = await probePartitions(cfg);
    expect(r.ok).toBe(false);
  });

  it("fails, without calling out, when the credential is missing", async () => {
    tagAc(AC_PROBE);
    delete process.env[TOKEN_VAR];
    const fetchMock = stubFetch(200, "{}");
    const r = await probePartitions(cfg);
    expect(r.ok).toBe(false);
    // The "missing " prefix is what runProbe reads to skip its pointless retry.
    expect(r.detail).toBe(`missing credential ${TOKEN_VAR}`);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never throws: a network error is a failure result", async () => {
    tagAc(AC_PROBE);
    process.env[TOKEN_VAR] = "mxt_canary";
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("ECONNRESET"); }));
    const r = await probePartitions(cfg);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("ECONNRESET");
  });
});

describe("spec-622 ac-14: the probe rides the canary's existing alerting", () => {
  it("is in the one PROBES list runEnvProbes iterates, so its result reaches notify.mjs", () => {
    tagAc(AC_PROBE);
    // runEnvProbes builds `results` from PROBES; run-job.mjs hands that summary to
    // decideNotification, whose 2-consecutive-failure table is unchanged.
    expect(PROBE_MJS).toMatch(/const PROBES = \[[\s\S]*\["partitions", probePartitions\][\s\S]*\];/);
  });

  it("uses the token each env's canary already holds — no new secret", () => {
    tagAc(AC_PROBE);
    expect(ENVS.prod.mcpTokenVar).toBe("CANARY_MCP_TOKEN_PROD");
    expect(ENVS.int.mcpTokenVar).toBe("CANARY_MCP_TOKEN_INT");
    expect(PROBE_MJS).toContain("process.env[cfg.mcpTokenVar]");
  });
});
