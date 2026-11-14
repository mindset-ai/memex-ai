#!/usr/bin/env node
// spec-243: continuous canary — fast probes against one live environment.
//
// Usage: node scripts/canary/probe.mjs <prod|int>
//
// Probes (dec-3):
//   page      GET  <base>/                      → 200 after redirects
//   emission  POST <base>/api/test-events       → 201 (hidden:true, real key)
//   mcp_read  POST <base>/mcp  tools/call       → result present (real mxt_ token)
//   partitions GET <base>/api/ops/test-events-partitions → 200 + healthy state
//             (spec-622 dec-2; same mxt_ token — see probePartitions below)
//
// Each probe does the smallest REAL authenticated unit of work. /health-style
// pings are deliberately absent: the 2026-06-10 outage returned 200 on every
// public surface all day while every authenticated emission 401'd.
//
// A missing credential is a FAILURE, not a skip. std-17's authed smoke tier
// silently skipping (describe.skipIf(!SMOKE_MCP_TOKEN)) is part of how the
// 2026-06-10 outage stayed dark for 12 hours; the canary does not repeat that.
//
// Output: human lines to stderr, one JSON summary line to stdout, and (when
// running in GitHub Actions) the summary written to $GITHUB_OUTPUT as
// `results`. Exit code 0 = all probes green, 1 = at least one red.

const ENVS = {
  prod: {
    baseUrl: "https://memex.ai",
    emitKeyVar: "CANARY_EMIT_KEY_PROD",
    mcpTokenVar: "CANARY_MCP_TOKEN_PROD",
    acUidVar: "CANARY_AC_UID_PROD",
  },
  int: {
    baseUrl: "https://int.memex.ai",
    emitKeyVar: "CANARY_EMIT_KEY_INT",
    mcpTokenVar: "CANARY_MCP_TOKEN_INT",
    acUidVar: "CANARY_AC_UID_INT",
  },
};

const PROBE_TIMEOUT_MS = 10_000;
// One in-run retry after a short pause absorbs transient 5xx/network blips
// (dec-4); the retry's result is what counts.
const RETRY_DELAY_MS = 10_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function timedFetch(url, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  const startedAt = Date.now();
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const text = await res.text();
    return { status: res.status, text, ms: Date.now() - startedAt };
  } finally {
    clearTimeout(timer);
  }
}

function snippet(text) {
  return (text ?? "").replace(/\s+/g, " ").slice(0, 200);
}

// ── The probes. Each returns {ok, detail, body} and throws nothing. ─────────

async function probePage(cfg) {
  const res = await timedFetch(`${cfg.baseUrl}/`, { redirect: "follow" });
  return {
    ok: res.status === 200,
    detail: `GET / → ${res.status} (${res.ms}ms)`,
    body: res.status === 200 ? "" : snippet(res.text),
  };
}

async function probeEmission(cfg, env) {
  const key = process.env[cfg.emitKeyVar];
  if (!key) {
    return { ok: false, detail: `missing credential ${cfg.emitKeyVar}`, body: "" };
  }
  const acUid = process.env[cfg.acUidVar];
  if (!acUid) {
    return { ok: false, detail: `missing config ${cfg.acUidVar}`, body: "" };
  }
  const res = await timedFetch(`${cfg.baseUrl}/api/test-events`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      ac_uid: acUid,
      status: "pass",
      hidden: true,
      test_identifier: "canary/probe.mjs",
      run_id: `canary-${env}-${process.env.GITHUB_RUN_ID ?? "local"}`,
      metadata: { source: "spec-243 canary", env },
    }),
  });
  return {
    ok: res.status === 201,
    detail: `POST /api/test-events → ${res.status} (${res.ms}ms)`,
    body: res.status === 201 ? "" : snippet(res.text),
  };
}

async function probeMcpRead(cfg) {
  const token = process.env[cfg.mcpTokenVar];
  if (!token) {
    return { ok: false, detail: `missing credential ${cfg.mcpTokenVar}`, body: "" };
  }
  // mxt_ tokens are user-scoped, not Memex-scoped — so the read must name the
  // canary Memex explicitly. Derive `<namespace>/<memex>` from the ac_uid the
  // emission probe already targets; one config value drives both probes.
  const acUid = process.env[cfg.acUidVar] ?? "";
  const canaryMemex = acUid.split("/").slice(0, 2).join("/");
  if (!canaryMemex.includes("/")) {
    return { ok: false, detail: `cannot derive canary memex from ${cfg.acUidVar}`, body: "" };
  }
  const res = await timedFetch(`${cfg.baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "list_docs", arguments: { memex: canaryMemex } },
    }),
  });
  // The MCP streamable-HTTP transport may reply as plain JSON OR an SSE frame
  // (same handling as __smoke__/smoke-env.ts callMcpTool).
  let body = {};
  try {
    const dataLine = res.text.split("\n").find((l) => l.startsWith("data:"));
    body = JSON.parse(dataLine ? dataLine.slice(5).trim() : res.text);
  } catch {
    body = {};
  }
  const ok = res.status === 200 && body.result !== undefined && body.error === undefined;
  return {
    ok,
    detail: `POST /mcp list_docs → ${res.status}${body.error ? ` rpc-error: ${snippet(JSON.stringify(body.error))}` : ""} (${res.ms}ms)`,
    body: ok ? "" : snippet(res.text),
  };
}

// ── spec-622 dec-2 (c): test_events partition state ────────────────────────
//
// The alert that is RELIED ON for partition maintenance. It reads the outcome
// (which partitions exist) through GET /api/ops/test-events-partitions, so a
// failed run, a run that never started, a paused or deleted schedule and a
// manual change all trip it alike. It rides the same 2-consecutive-failure
// alerting as every other probe; nothing about that changes.
//
// Fails when any of:
//   • the oldest partition's upper bound is more than (R_lag + 1) days before
//     checkedAt — one missed daily run;
//   • the job's run record (lastRun) is missing, or more than 26 h old. Its
//     status is reported but NOT judged: a transient "failed" from deploy step 1c
//     must not hold the canary red while the partitions are healthy;
//   • the oldest partition's lower bound is later than checkedAt − R_early — data
//     inside the window was dropped too early. Armed only once the record's
//     firstRunAt is at least (R_early + 1) days old, so a new database does not
//     raise a warm-up false alarm;
//   • fewer than PARTITION_MIN_DAYS_AHEAD days of partitions exist ahead;
//   • the integrity check is not clean, or any orphan exists (dated or not).
//
// R_lag = min(retentionDays, lastRun.retentionDays) and R_early = max(…) of the
// same two (review round 2, R5). retentionDays is the server's own constant; the
// record's value comes from a table comment anyone owning the table can write, so
// it may only tighten a check, never loosen one. A missing record is a failure, so
// clearing the comment cannot switch the staleness check off.
//
// The +1 day is the allowance for the window between 00:00 UTC, when the next
// partition becomes droppable, and the 01:00 UTC run that drops it. A missed run
// therefore trips the canary at its first pass after 00:00 the following day.

const DAY_MS = 86_400_000;
const PARTITION_LAG_ALLOWANCE_DAYS = 1;
const PARTITION_MIN_DAYS_AHEAD = 45;
// R5: the daily run is at 01:00 UTC; a record older than a day plus two hours of slack
// means at least one run did not complete, whatever the partitions look like.
const LAST_RUN_MAX_AGE_HOURS = 26;
const HOUR_MS = 3_600_000;

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 16) + "Z";

// Pure: the endpoint's JSON in, {ok, detail} out. Anything that is not the
// contract shape is a failure — a malformed state must never read as healthy.
export function evaluatePartitionState(state) {
  if (!state || typeof state !== "object") {
    return { ok: false, detail: "malformed partition state: not an object" };
  }
  const { retentionDays, daysAhead, checkedAt, oldest } = state;
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) {
    return { ok: false, detail: "malformed partition state: retentionDays" };
  }
  if (!Number.isFinite(daysAhead)) {
    return { ok: false, detail: "malformed partition state: daysAhead" };
  }
  const checkedMs = Date.parse(checkedAt);
  if (!Number.isFinite(checkedMs)) {
    return { ok: false, detail: "malformed partition state: checkedAt" };
  }
  if (oldest === null) {
    return { ok: false, detail: "no test_events partition exists — every emission insert fails" };
  }
  const oldestToMs = Date.parse(oldest?.to);
  const oldestFromMs = Date.parse(oldest?.from);
  if (!oldest || typeof oldest !== "object" || !Number.isFinite(oldestToMs) || !Number.isFinite(oldestFromMs)) {
    return { ok: false, detail: "malformed partition state: oldest" };
  }
  const { integrity, orphans } = state;
  if (!integrity || typeof integrity.clean !== "boolean" || !Array.isArray(integrity.findings)) {
    return { ok: false, detail: "malformed partition state: integrity" };
  }
  if (!orphans || !Number.isFinite(orphans.count)) {
    return { ok: false, detail: "malformed partition state: orphans" };
  }
  const run = readRunRecord(state.lastRun);
  if (run === undefined) {
    return { ok: false, detail: "malformed partition state: lastRun" };
  }

  // R5: the record is written by whoever holds the table's ownership, so it may only
  // TIGHTEN a check, never loosen one. The missed-run limit takes the smaller window, the
  // too-early check the larger.
  const recordRetention = run?.retentionDays ?? retentionDays;
  const lagWindowDays = Math.min(retentionDays, recordRetention);
  const earlyWindowDays = Math.max(retentionDays, recordRetention);

  const lagMs = checkedMs - oldestToMs;
  const limitDays = lagWindowDays + PARTITION_LAG_ALLOWANCE_DAYS;
  const lagDays = (lagMs / DAY_MS).toFixed(2);
  const lastRunText = run ? `; last run ${run.status} at ${isoDay(run.atMs)}` : "; no run record";
  const summary =
    `oldest ${oldest.name} ended ${isoDay(oldestToMs)} (${lagDays}d before check, limit ${limitDays}d ` +
    `at ${lagWindowDays}d retention); ${daysAhead}d ahead (min ${PARTITION_MIN_DAYS_AHEAD})${lastRunText}`;

  if (!integrity.clean) {
    return {
      ok: false,
      detail: `partition integrity check failed: ${snippet(integrity.findings.join(", ")) || "(no findings listed)"}`,
    };
  }
  if (orphans.count > 0) {
    return { ok: false, detail: `orphaned test_events tables: ${describeOrphans(orphans)} — left in place, not dropped` };
  }
  // Required: without it the staleness check below could be switched off by clearing
  // the table comment. Deploy step 1c writes a record before this canary ships.
  if (run === null) {
    return { ok: false, detail: `no maintenance run record: ${summary}` };
  }
  // A "failed" status alone is NOT a failure here: a transient lock-timeout written by
  // deploy step 1c would hold the canary red for a day while the partitions are fine.
  // The job self-reports its final failures; real harm is caught by the checks around it.
  if (checkedMs - run.atMs > LAST_RUN_MAX_AGE_HOURS * HOUR_MS) {
    return {
      ok: false,
      detail: `partition maintenance run record older than ${LAST_RUN_MAX_AGE_HOURS}h: ${summary}`,
    };
  }
  if (lagMs > limitDays * DAY_MS) {
    return { ok: false, detail: `partition maintenance missed: ${summary}` };
  }
  // Armed only after a full window (+1 day) of runs, so a new database — whose oldest
  // partition is legitimately inside the window — does not raise a warm-up false alarm.
  const armed = run.firstRunMs !== undefined && checkedMs - run.firstRunMs >= (earlyWindowDays + 1) * DAY_MS;
  if (armed && oldestFromMs > checkedMs - earlyWindowDays * DAY_MS) {
    // A server/job disagreement is the likeliest cause; say so in the alert.
    const mismatch =
      run.retentionDays !== undefined && run.retentionDays !== retentionDays
        ? ` (server retention ${retentionDays}d vs job ${run.retentionDays}d)`
        : "";
    return {
      ok: false,
      detail: `partition dropped too early: oldest ${oldest.name} starts ${isoDay(oldestFromMs)}, inside the ${earlyWindowDays}d window${mismatch}; ${summary}`,
    };
  }
  if (daysAhead < PARTITION_MIN_DAYS_AHEAD) {
    return { ok: false, detail: `partition horizon short: ${summary}` };
  }
  return { ok: true, detail: `partitions ok: ${summary}` };
}

// null → no record (allowed); undefined → malformed; otherwise the parsed record.
function readRunRecord(lastRun) {
  if (lastRun === null || lastRun === undefined) return null;
  if (typeof lastRun !== "object") return undefined;
  const atMs = Date.parse(lastRun.at);
  if (!Number.isFinite(atMs) || typeof lastRun.status !== "string") return undefined;
  const { retentionDays } = lastRun;
  if (retentionDays !== undefined && (!Number.isFinite(retentionDays) || retentionDays <= 0)) return undefined;
  let firstRunMs;
  if (lastRun.firstRunAt !== undefined && lastRun.firstRunAt !== null) {
    firstRunMs = Date.parse(lastRun.firstRunAt);
    if (!Number.isFinite(firstRunMs)) return undefined;
  }
  return { atMs, status: lastRun.status, retentionDays, firstRunMs };
}

function describeOrphans(orphans) {
  const parts = [`${orphans.count}`];
  if (Number.isFinite(orphans.bytes)) parts.push(`${(orphans.bytes / 1e9).toFixed(2)} GB`);
  if (Number.isFinite(orphans.insideWindow)) parts.push(`inside window ${orphans.insideWindow}`);
  if (Number.isFinite(orphans.undatable)) parts.push(`undatable ${orphans.undatable}`);
  return parts.join(", ");
}

export async function probePartitions(cfg) {
  const token = process.env[cfg.mcpTokenVar];
  if (!token) {
    return { ok: false, detail: `missing credential ${cfg.mcpTokenVar}`, body: "" };
  }
  let res;
  try {
    res = await timedFetch(`${cfg.baseUrl}/api/ops/test-events-partitions`, {
      method: "GET",
      headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
    });
  } catch (err) {
    return { ok: false, detail: `GET /api/ops/test-events-partitions threw: ${snippet(String(err))}`, body: "" };
  }
  const head = `GET /api/ops/test-events-partitions → ${res.status} (${res.ms}ms)`;
  if (res.status !== 200) {
    return { ok: false, detail: head, body: snippet(res.text) };
  }
  let state;
  try {
    state = JSON.parse(res.text);
  } catch {
    return { ok: false, detail: `${head}: body is not JSON`, body: snippet(res.text) };
  }
  const verdict = evaluatePartitionState(state);
  return {
    ok: verdict.ok,
    detail: `${head}: ${verdict.detail}`,
    body: verdict.ok ? "" : snippet(res.text),
  };
}

const PROBES = [
  ["page", probePage],
  ["emission", probeEmission],
  ["mcp_read", probeMcpRead],
  ["partitions", probePartitions],
];

async function runProbe(name, fn, cfg, env) {
  let result;
  try {
    result = await fn(cfg, env);
  } catch (err) {
    result = { ok: false, detail: `threw: ${snippet(String(err))}`, body: "" };
  }
  if (result.ok) return result;
  // A missing credential/config is deterministic — retrying can't change it.
  if (result.detail.startsWith("missing ")) return result;
  console.error(`[canary:${env}] ${name} FAILED (${result.detail}) — retrying in ${RETRY_DELAY_MS / 1000}s`);
  await sleep(RETRY_DELAY_MS);
  try {
    return await fn(cfg, env);
  } catch (err) {
    return { ok: false, detail: `threw on retry: ${snippet(String(err))}`, body: "" };
  }
}

// Run all probes for one env and return the summary. Reusable by both the CLI
// (below) and the Cloud Run Job orchestrator (run-job.mjs).
export async function runEnvProbes(env) {
  const cfg = ENVS[env];
  if (!cfg) throw new Error(`unknown env "${env}" (expected ${Object.keys(ENVS).join("|")})`);

  const results = {};
  for (const [name, fn] of PROBES) {
    const r = await runProbe(name, fn, cfg, env);
    results[name] = { ok: r.ok, detail: r.detail, body: r.body ?? "" };
    console.error(`[canary:${env}] ${r.ok ? "✅" : "❌"} ${name}: ${r.detail}`);
  }
  const allOk = Object.values(results).every((r) => r.ok);
  return { env, ok: allOk, results };
}

export { ENVS };

async function main() {
  const env = process.argv[2];
  if (!ENVS[env]) {
    console.error(`usage: probe.mjs <${Object.keys(ENVS).join("|")}>`);
    process.exit(2);
  }

  const summary = await runEnvProbes(env);
  console.log(JSON.stringify(summary));

  if (process.env.GITHUB_OUTPUT) {
    const { appendFileSync } = await import("node:fs");
    appendFileSync(process.env.GITHUB_OUTPUT, `results=${JSON.stringify(summary)}\n`);
  }

  process.exit(summary.ok ? 0 : 1);
}

// Only run the CLI when invoked directly, so run-job.mjs can import runEnvProbes
// without triggering a probe pass + process.exit.
if (process.argv[1] && process.argv[1].endsWith("probe.mjs")) {
  main();
}
