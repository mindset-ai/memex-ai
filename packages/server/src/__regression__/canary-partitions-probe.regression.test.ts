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
  integrity?: { clean: boolean; findings: string[] };
  orphans?: { count: number; bytes: number | null };
  lastRun?: { at: string; status: string; retentionDays: number } | null;
}) {
  return {
    retentionDays: 3,
    horizonDays: 60,
    newest: { name: "test_events_20270113", from: "2027-01-13T00:00:00.000Z", to: "2027-01-14T00:00:00.000Z" },
    daysAhead: 61,
    integrity: { clean: true, findings: [] as string[] },
    orphans: { count: 0, bytes: 0 },
    lastRun: null as null | { at: string; status: string; retentionDays: number },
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
      // spec-622 review fixes (C2, C3): the integrity and orphan reports are required.
      { ...state({ checkedAt: "2026-11-14T12:00:00.000Z", oldest: D_MINUS_3 }), integrity: undefined },
      { ...state({ checkedAt: "2026-11-14T12:00:00.000Z", oldest: D_MINUS_3 }), integrity: { clean: "yes", findings: [] } },
      { ...state({ checkedAt: "2026-11-14T12:00:00.000Z", oldest: D_MINUS_3 }), orphans: undefined },
      { ...state({ checkedAt: "2026-11-14T12:00:00.000Z", oldest: D_MINUS_3 }), orphans: { count: "0", bytes: 0 } },
    ]) {
      const r = evaluatePartitionState(bad);
      expect(r.ok, JSON.stringify(bad)).toBe(false);
    }
  });
});

// ── Review fixes C2–C4 ────────────────────────────────────────────────────────────────

const HOUR = 3_600_000;
const DAY = 86_400_000;

/**
 * The healthy state at instant `t` under the real schedule: one run a day at 01:00 UTC,
 * which drops every partition whose upper bound is at or before (run time − retention).
 * The oldest left is the day whose range contains that cutoff.
 */
function healthyAt(t: number, retentionDays = 3) {
  const midnight = Math.floor(t / DAY) * DAY;
  const lastRun = t >= midnight + HOUR ? midnight + HOUR : midnight - DAY + HOUR;
  const cutoff = lastRun - retentionDays * DAY;
  const from = Math.floor(cutoff / DAY) * DAY;
  return state({
    checkedAt: new Date(t).toISOString(),
    oldest: { name: "test_events_oldest", from: new Date(from).toISOString(), to: new Date(from + DAY).toISOString() },
    retentionDays,
    lastRun: { at: new Date(lastRun).toISOString(), status: "ok", retentionDays },
  });
}

describe("spec-622 ac-14: integrity and orphans (review fixes C2, C3)", () => {
  it("fails when the integrity check is not clean, naming the findings", () => {
    tagAc(AC_PROBE);
    const r = evaluatePartitionState(
      state({
        checkedAt: "2026-11-14T12:00:00.000Z",
        oldest: D_MINUS_3,
        integrity: { clean: false, findings: ["trigger:test_events.audit", "function:public.f"] },
      }),
    );
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("trigger:test_events.audit");
  });

  it("fails when an orphaned day table exists, and passes at zero", () => {
    tagAc(AC_PROBE);
    tagAc(AC_MISSED_RUN_ALERTS);
    const base = { checkedAt: "2026-11-14T12:00:00.000Z", oldest: D_MINUS_3 };
    const orphaned = evaluatePartitionState(state({ ...base, orphans: { count: 2, bytes: 3_000_000_000 } }));
    expect(orphaned.ok).toBe(false);
    expect(orphaned.detail).toContain("orphan");
    // bytes may be null when the server cannot size them; the count alone decides.
    const unsized = evaluatePartitionState(state({ ...base, orphans: { count: 1, bytes: null } }));
    expect(unsized.ok).toBe(false);
    expect(evaluatePartitionState(state({ ...base, orphans: { count: 0, bytes: null } })).ok).toBe(true);
  });
});

describe("spec-622 ac-14: dropped too early (review fix C4)", () => {
  it("fails when the oldest partition starts inside the retention window", () => {
    tagAc(AC_PROBE);
    tagAc(AC_MISSED_RUN_ALERTS);
    // At D 12:00 with 3 days' retention, data from D-3 12:00 onward must still exist.
    // An oldest partition starting D-2 means D-3 was dropped a day early.
    const r = evaluatePartitionState(
      state({
        checkedAt: "2026-11-14T12:00:00.000Z",
        oldest: day("2026-11-12", "test_events_20261112", "2026-11-13"),
      }),
    );
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("too early");
  });

  it("judges 'too early' against the job's retention, which the endpoint reports", () => {
    tagAc(AC_PROBE);
    // The job ran with 2 days (lastRun), so the endpoint reports retentionDays 2 and an
    // oldest of D-2 is correct — not a premature drop.
    const r = evaluatePartitionState(
      state({
        checkedAt: "2026-11-14T12:00:00.000Z",
        oldest: day("2026-11-12", "test_events_20261112", "2026-11-13"),
        retentionDays: 2,
        lastRun: { at: "2026-11-14T01:00:03.000Z", status: "ok", retentionDays: 2 },
      }),
    );
    expect(r.ok, r.detail).toBe(true);
  });

  // Every hour of a healthy day, at the top, the half and the last minute of the hour —
  // so neither the lag check nor the too-early check can fire on a schedule that is
  // working, including the 00:00–01:00 window when D-4 is legitimately still attached.
  const hours = Array.from({ length: 24 }, (_, h) => h);
  it.each(hours)("passes in a healthy state at %i:00, :30 and :59 UTC", (h) => {
    tagAc(AC_PROBE);
    for (const minute of [0, 30, 59]) {
      const t = Date.UTC(2026, 10, 14, h, minute, 0);
      const r = evaluatePartitionState(healthyAt(t));
      expect(r.ok, `${h}:${minute} ${r.detail}`).toBe(true);
    }
  });

  it.each(hours)("fails at %i:20 UTC on the day after a missed run", (h) => {
    tagAc(AC_PROBE);
    tagAc(AC_MISSED_RUN_ALERTS);
    // D's 01:00 run never happened: the state is frozen at D-1's run.
    const frozen = healthyAt(Date.UTC(2026, 10, 14, 0, 30));
    const t = Date.UTC(2026, 10, 15, h, 20);
    const r = evaluatePartitionState({ ...frozen, checkedAt: new Date(t).toISOString() });
    expect(r.ok, r.detail).toBe(false);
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
      from: new Date(now - 3.5 * 86_400_000).toISOString(),
      to: new Date(now - 2.5 * 86_400_000).toISOString(),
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
