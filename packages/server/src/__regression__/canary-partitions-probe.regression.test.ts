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
// Round-2 endpoint contract (R5): firstRunAt is carried forward from the first run record.
type LastRun = { at: string; status: string; retentionDays: number; firstRunAt?: string };

/**
 * A run record written an hour before `checkedAt`, by a job enforcing the same window.
 * No firstRunAt, so the too-early check stays unarmed unless a case arms it.
 */
function recentRecord(checkedAt: string, retentionDays: number): LastRun {
  const checked = Date.parse(checkedAt);
  const at = Number.isFinite(checked) ? new Date(checked - 3_600_000).toISOString() : "2026-11-14T01:00:30.000Z";
  return { at, status: "ok", retentionDays };
}

/** The endpoint's contract shape, with the defaults of a healthy prod. */
function state(overrides: {
  checkedAt: string;
  oldest: Bounds | null;
  daysAhead?: number;
  retentionDays?: number;
  integrity?: { clean: boolean; findings: string[] };
  orphans?: { count: number; bytes: number | null; insideWindow?: number; undatable?: number };
  lastRun?: LastRun | null;
}) {
  return {
    retentionDays: 3,
    horizonDays: 60,
    newest: { name: "test_events_20270113", from: "2027-01-13T00:00:00.000Z", to: "2027-01-14T00:00:00.000Z" },
    daysAhead: 61,
    integrity: { clean: true, findings: [] as string[] },
    orphans: { count: 0, bytes: 0 },
    lastRun: recentRecord(overrides.checkedAt, overrides.retentionDays ?? 3) as LastRun | null,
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

// A database whose maintenance has run daily for weeks: the too-early check is armed.
const LONG_AGO = "2026-10-01T01:00:31.000Z";
const RUN_SECONDS = 30_000; // a run finishes ~30 s after its 01:00 UTC start

/**
 * The healthy state at instant `t` under the real schedule: one run a day at 01:00 UTC that
 * finishes ~30 s later, dropping every partition whose upper bound is at or before
 * (run time − retention), then writing its run record. The oldest left is the day whose
 * range contains that cutoff, and lastRun is that run.
 */
function healthyAt(t: number, retentionDays = 3) {
  const midnight = Math.floor(t / DAY) * DAY;
  const todaysRunDone = midnight + HOUR + RUN_SECONDS;
  const runDone = t >= todaysRunDone ? todaysRunDone : todaysRunDone - DAY;
  const cutoff = runDone - RUN_SECONDS - retentionDays * DAY;
  const from = Math.floor(cutoff / DAY) * DAY;
  return state({
    checkedAt: new Date(t).toISOString(),
    oldest: { name: "test_events_oldest", from: new Date(from).toISOString(), to: new Date(from + DAY).toISOString() },
    retentionDays,
    lastRun: { at: new Date(runDone).toISOString(), status: "ok", retentionDays, firstRunAt: LONG_AGO },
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

describe("spec-622 ac-14: dropped too early (C4, gated and bounded by R5)", () => {
  const NOON = "2026-11-14T12:00:00.000Z";
  const D_MINUS_2 = day("2026-11-12", "test_events_20261112", "2026-11-13");
  const fresh = (o: Partial<LastRun> = {}): LastRun => ({
    at: "2026-11-14T01:00:30.000Z",
    status: "ok",
    retentionDays: 3,
    firstRunAt: LONG_AGO,
    ...o,
  });

  it("fails when the oldest partition starts inside the retention window", () => {
    tagAc(AC_PROBE);
    tagAc(AC_MISSED_RUN_ALERTS);
    // At D 12:00 with 3 days' retention, data from D-3 12:00 onward must still exist.
    // An oldest partition starting D-2 means D-3 was dropped a day early.
    const r = evaluatePartitionState(state({ checkedAt: NOON, oldest: D_MINUS_2, lastRun: fresh() }));
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("too early");
  });

  it("a forged record claiming retentionDays 1 cannot hide a premature drop", () => {
    tagAc(AC_PROBE);
    tagAc(AC_MISSED_RUN_ALERTS);
    // Judged by the record's 1 day alone, an oldest of D-2 would look fine. The check uses
    // max(server, record), so the server's 3 days still flag it.
    const r = evaluatePartitionState(state({ checkedAt: NOON, oldest: D_MINUS_2, lastRun: fresh({ retentionDays: 1 }) }));
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("too early");
    // …and the same forged record does not turn a healthy state red through this check.
    const healthy = evaluatePartitionState(state({ checkedAt: NOON, oldest: D_MINUS_3, lastRun: fresh({ retentionDays: 1 }) }));
    expect(healthy.detail).not.toContain("too early");
  });

  it("a forged record claiming retentionDays 90 cannot loosen the missed-run limit", () => {
    tagAc(AC_PROBE);
    tagAc(AC_MISSED_RUN_ALERTS);
    // D's run was missed but the record is fresh and claims 90 days. The limit is
    // min(server, record) + 1 = 4 days, so D-4 at D+1 00:20 is still a missed run.
    const r = evaluatePartitionState(
      state({
        checkedAt: "2026-11-15T00:20:00.000Z",
        oldest: D_MINUS_4,
        lastRun: fresh({ at: "2026-11-15T00:00:00.000Z", retentionDays: 90 }),
      }),
    );
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("missed");
  });

  it("warm-up: a database whose first run was today does not fire the too-early check", () => {
    tagAc(AC_PROBE);
    // A fresh database only has partitions from the day it was created, so its oldest is
    // legitimately inside the window. The check waits (max + 1) days from firstRunAt.
    const r = evaluatePartitionState(
      state({ checkedAt: NOON, oldest: D_MINUS_2, lastRun: fresh({ firstRunAt: "2026-11-14T01:00:30.000Z" }) }),
    );
    expect(r.ok, r.detail).toBe(true);
    // Armed once (max + 1) = 4 days have passed since the first run.
    const armed = evaluatePartitionState(
      state({ checkedAt: NOON, oldest: D_MINUS_2, lastRun: fresh({ firstRunAt: "2026-11-10T12:00:00.000Z" }) }),
    );
    expect(armed.ok).toBe(false);
    expect(armed.detail).toContain("too early");
  });

  it("names a retention mismatch between the server and the job when it fires", () => {
    tagAc(AC_PROBE);
    // Server says 7 days, the job's record says 3: the job dropped D-3 under its own
    // window, and the alert should read as a config mismatch, not a mystery.
    const r = evaluatePartitionState(
      state({ checkedAt: NOON, oldest: D_MINUS_2, retentionDays: 7, lastRun: fresh({ retentionDays: 3 }) }),
    );
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("too early");
    expect(r.detail).toContain("server retention 7d vs job 3d");
    // Matching values: no mismatch wording.
    const same = evaluatePartitionState(state({ checkedAt: NOON, oldest: D_MINUS_2, lastRun: fresh() }));
    expect(same.detail).toContain("too early");
    expect(same.detail).not.toContain(" vs job ");
  });

  // Every hour of a healthy day, at the top, the half and the last minute of the hour, with
  // a realistic run record from the 01:00 run — so neither the lag check, the too-early
  // check nor the staleness check fires on a working schedule, including the 00:00–01:00
  // window when D-4 is legitimately still attached and yesterday's record is ~24 h old.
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
    // D's 01:00 run never happened: the state (and its run record) is frozen at D-1's run.
    const frozen = healthyAt(Date.UTC(2026, 10, 14, 0, 30));
    const t = Date.UTC(2026, 10, 15, h, 20);
    const r = evaluatePartitionState({ ...frozen, checkedAt: new Date(t).toISOString() });
    expect(r.ok, r.detail).toBe(false);
  });
});

describe("spec-622 ac-14: the job's run record (R5)", () => {
  const base = { checkedAt: "2026-11-14T12:00:00.000Z", oldest: D_MINUS_3 };
  const record = (o: Partial<LastRun>): LastRun => ({
    at: "2026-11-14T01:00:30.000Z",
    status: "ok",
    retentionDays: 3,
    firstRunAt: LONG_AGO,
    ...o,
  });

  it("fails when the last run record is more than 26 hours old", () => {
    tagAc(AC_PROBE);
    tagAc(AC_MISSED_RUN_ALERTS);
    const stale = evaluatePartitionState(state({ ...base, lastRun: record({ at: "2026-11-13T09:59:00.000Z" }) }));
    expect(stale.ok).toBe(false);
    expect(stale.detail).toContain("26h");
    // Exactly 26 hours is still on time.
    const edge = evaluatePartitionState(state({ ...base, lastRun: record({ at: "2026-11-13T10:00:00.000Z" }) }));
    expect(edge.ok, edge.detail).toBe(true);
  });

  it("fails when there is no run record — clearing the comment must not switch the stale check off", () => {
    tagAc(AC_PROBE);
    tagAc(AC_MISSED_RUN_ALERTS);
    const r = evaluatePartitionState(state({ ...base, lastRun: null }));
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("no maintenance run record");
  });

  it("a 'failed' status alone does not fail the probe when the partitions are healthy", () => {
    tagAc(AC_PROBE);
    // A transient lock-timeout `failed` from deploy step 1c must not hold the canary red
    // for a day. Real harm is still caught by the lag, orphan, integrity, horizon,
    // too-early and staleness checks; the job self-reports its own final failures.
    const r = evaluatePartitionState(state({ ...base, lastRun: record({ status: "failed" }) }));
    expect(r.ok, r.detail).toBe(true);
    expect(r.detail).toContain("failed");
  });

  it("accepts the orphan breakdown fields, and still fails on any orphan", () => {
    tagAc(AC_PROBE);
    const clean = evaluatePartitionState(
      state({ ...base, lastRun: record({}), orphans: { count: 0, bytes: 0, insideWindow: 0, undatable: 0 } }),
    );
    expect(clean.ok, clean.detail).toBe(true);
    const undatable = evaluatePartitionState(
      state({ ...base, lastRun: record({}), orphans: { count: 1, bytes: 8192, insideWindow: 0, undatable: 1 } }),
    );
    expect(undatable.ok).toBe(false);
    expect(undatable.detail).toContain("undatable 1");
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
