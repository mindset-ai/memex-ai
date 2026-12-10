#!/usr/bin/env node
// spec-676 t-6 — large-tenant board-read load test (ac-11). The sibling of ingest-burst.mjs.
//
// Fires CONCURRENCY simultaneous Specs board reads at ONE large Memex, round after round,
//   GET /api/<ns>/<memex>/docs?type=spec&include=acHealth,assignees,lastActivity,openDecisions,qaReport
// while probing the paths OTHER tenants hit (/api/health, another tenant's docs list, /mcp),
// the same three probes ingest-burst.mjs runs. On 2026-12-10 one such read against 243,411
// `test_event_latest` rows crashed memex-api for every tenant.
//
// PASS = every board read 200, zero 5xx / timeouts / network errors on board reads and
// probes, and every probe's p95 at or under PROBE_P95_MAX_MS. Exit 0 on pass, 1 on fail,
// 2 when it could not start (bad config, or the first read is not a 200).
// Instance restarts are NOT visible from here: count them from the logs (below).
//
// Usage (int), after scripts/load/seed-large-tenant.sh has seeded the Memex:
//   BASE_URL=https://int.memex.ai BOARD_MEMEX=<namespace>/<memex> MEMEX_BEARER=<token> \
//   PROBE_TENANT=<another namespace>/<memex> node scripts/load/board-read.mjs
//
// Env:
//   BASE_URL           required
//   BOARD_MEMEX        required: <namespace>/<memex> of the seeded Memex
//   MEMEX_BEARER       required: an access token of a user who is a member of BOARD_MEMEX,
//                      sent as `Authorization: Bearer`. Copy it from a signed-in int browser
//                      session (the Authorization header of any /api request). It is read
//                      from the environment only, and never printed, logged or written. It
//                      expires: a 401 mid-run fails the run, so take a fresh one.
//   CONCURRENCY        default 20    simultaneous board reads per round
//   ROUNDS             default 10
//   ROUND_PAUSE_MS     default 1000  pause between rounds
//   READ_TIMEOUT_MS    default 30000 a board read slower than this counts as a failure
//   PROBE_TENANT       optional: <namespace>/<memex> of a DIFFERENT Memex for the docs probe.
//                      Without PROBE_BEARER it must be public; a 401/404 is not a 5xx and
//                      would time nothing useful.
//   PROBE_BEARER       optional: a token for the probes, when PROBE_TENANT is private
//   PROBE_EVERY_MS     default 250   as ingest-burst.mjs
//   PROBE_P95_MAX_MS   default 5000  the only latency ceiling ingest-burst.mjs enforces (its
//                      5 s acknowledgement bound). spec-665 set no probe p95 of its own, so
//                      tighten this if a healthy int shows a much lower p95.
//   I_MEAN_PROD=1      required to point at prod. Do not: 20 heavy reads at once is the
//                      incident, on purpose.
//
// Counting instance restarts for the run (ac-11 wants zero). The report prints these two
// commands with the run's window filled in. Read-only; P is the GCP project:
//   gcloud logging read 'resource.type="cloud_run_revision" AND resource.labels.service_name="memex-api"
//     AND textPayload:"Starting new instance" AND timestamp>="<start>" AND timestamp<="<end>"'
//     --project "$P" --format='value(timestamp,textPayload)'
//   gcloud logging read 'resource.type="cloud_run_revision" AND resource.labels.service_name="memex-api"
//     AND (textPayload:"JavaScript heap out of memory" OR textPayload:"Container terminated on signal 6"
//     OR textPayload:"Memory limit of") AND timestamp>="<start>" AND timestamp<="<end>"'
//     --project "$P" --format='value(timestamp,textPayload)'
// The second must print nothing. Each line of the first is one instance start, with its
// reason: a start with reason AUTOSCALING and no crash line beside it is Cloud Run adding
// capacity for the load, not a restart; say which it was in the QA report. Logs can lag a
// minute behind the run. The same window on jsonPayload.event="docs_list_timing" shows
// counts.acHealthRows and totalMs for the reads this script made.

const INCLUDE = "acHealth,assignees,lastActivity,openDecisions,qaReport";

/** The p-th percentile of `xs` (nearest-rank, as ingest-burst.mjs computes it); 0 when empty. */
function pct(xs, p) {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

/** A status key is a failure when it is a 5xx, a timeout or a network error. */
const isServerFailure = (code) => /^5\d\d$/.test(String(code)) || code === "timeout" || code === "neterr";

/** Read and validate the configuration. Returns `{ error }` instead of throwing. */
function readConfig(env) {
  const num = (name, fallback) => {
    const v = Number(env[name] ?? fallback);
    return Number.isFinite(v) && v > 0 ? v : Number.NaN;
  };
  const cfg = {
    BASE_URL: (env.BASE_URL ?? "").replace(/\/$/, ""),
    BOARD_MEMEX: (env.BOARD_MEMEX ?? "").replace(/^\/|\/$/g, ""),
    PROBE_TENANT: (env.PROBE_TENANT ?? "").replace(/^\/|\/$/g, ""),
    CONCURRENCY: num("CONCURRENCY", 20),
    ROUNDS: num("ROUNDS", 10),
    ROUND_PAUSE_MS: Number(env.ROUND_PAUSE_MS ?? 1000),
    READ_TIMEOUT_MS: num("READ_TIMEOUT_MS", 30000),
    PROBE_EVERY_MS: num("PROBE_EVERY_MS", 250),
    PROBE_P95_MAX_MS: num("PROBE_P95_MAX_MS", 5000),
  };
  if (!cfg.BASE_URL || !cfg.BOARD_MEMEX || !env.MEMEX_BEARER) return { error: "BASE_URL, BOARD_MEMEX and MEMEX_BEARER are required" };
  if (!/^[^/\s]+\/[^/\s]+$/.test(cfg.BOARD_MEMEX)) return { error: "BOARD_MEMEX must be <namespace>/<memex>" };
  if (cfg.PROBE_TENANT && !/^[^/\s]+\/[^/\s]+$/.test(cfg.PROBE_TENANT)) return { error: "PROBE_TENANT must be <namespace>/<memex>" };
  if (cfg.PROBE_TENANT === cfg.BOARD_MEMEX) return { error: "PROBE_TENANT must be a different Memex from BOARD_MEMEX: the probes stand for other tenants" };
  for (const k of ["CONCURRENCY", "ROUNDS", "READ_TIMEOUT_MS", "PROBE_EVERY_MS", "PROBE_P95_MAX_MS"]) {
    if (Number.isNaN(cfg[k])) return { error: `${k} must be a positive number` };
  }
  if (!Number.isFinite(cfg.ROUND_PAUSE_MS) || cfg.ROUND_PAUSE_MS < 0) return { error: "ROUND_PAUSE_MS must be zero or more" };
  if (/(^|\/\/)memex\.ai/.test(cfg.BASE_URL) && env.I_MEAN_PROD !== "1") return { error: "refusing to run against prod without I_MEAN_PROD=1" };
  return { cfg };
}

/** One round's summary from its `{ code, ms }` results. */
function summariseRound(results) {
  const statuses = {};
  for (const r of results) statuses[r.code] = (statuses[r.code] ?? 0) + 1;
  const ms = results.map((r) => r.ms);
  return {
    statuses,
    p50_ms: Math.round(pct(ms, 50)),
    p95_ms: Math.round(pct(ms, 95)),
    max_ms: Math.round(pct(ms, 100)),
    server_failures: results.filter((r) => isServerFailure(r.code)).length,
    non_200: results.filter((r) => r.code !== 200).length,
  };
}

/** The verdict: what PASS means, in one place. */
function verdict({ rounds, probeCounts, probeMs, probeP95MaxMs }) {
  const board_5xx = rounds.reduce((a, r) => a + r.server_failures, 0);
  const board_non_200 = rounds.reduce((a, r) => a + r.non_200, 0);
  const probe_failures = Object.entries(probeCounts)
    .filter(([k]) => isServerFailure(k.split(" ").pop()))
    .reduce((a, [, v]) => a + v, 0);
  const probe_p95_ms = Object.fromEntries(Object.entries(probeMs).map(([k, v]) => [k, Math.round(pct(v, 95))]));
  const probes_over_bound = Object.entries(probe_p95_ms).filter(([, v]) => v > probeP95MaxMs).map(([k]) => k);
  return {
    board_5xx,
    board_non_200,
    probe_failures,
    probe_p95_ms,
    probe_p95_max_ms: probeP95MaxMs,
    probes_over_bound,
    pass: board_5xx === 0 && board_non_200 === 0 && probe_failures === 0 && probes_over_bound.length === 0,
  };
}

async function main() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log(
      [
        "Large-tenant board-read load test (spec-676 ac-11).",
        "",
        "  BASE_URL=https://int.memex.ai BOARD_MEMEX=<namespace>/<memex> MEMEX_BEARER=<token> \\",
        "  PROBE_TENANT=<another namespace>/<memex> node scripts/load/board-read.mjs",
        "",
        "Optional: CONCURRENCY (20), ROUNDS (10), ROUND_PAUSE_MS (1000), READ_TIMEOUT_MS (30000),",
        "PROBE_BEARER, PROBE_EVERY_MS (250), PROBE_P95_MAX_MS (5000). --dry-run prints the plan and exits.",
        "Seeding, cleanup and the restart-count query: see the header of this file and of",
        "scripts/load/seed-large-tenant.sh.",
      ].join("\n"),
    );
    return 0;
  }
  const { cfg, error } = readConfig(process.env);
  if (error) {
    console.error(error);
    return 2;
  }
  // Credentials live only in these two closures: never in cfg, the report or a log line.
  const boardAuth = { authorization: `Bearer ${process.env.MEMEX_BEARER}` };
  const probeAuth = process.env.PROBE_BEARER ? { authorization: `Bearer ${process.env.PROBE_BEARER}` } : {};
  const boardPath = `/api/${cfg.BOARD_MEMEX}/docs?type=spec&include=${INCLUDE}`;

  console.log(
    `▸ ${cfg.BASE_URL}: ${cfg.ROUNDS} rounds of ${cfg.CONCURRENCY} simultaneous GET ${boardPath}; probes every ${cfg.PROBE_EVERY_MS} ms` +
      `${cfg.PROBE_TENANT ? ` (docs probe on ${cfg.PROBE_TENANT})` : " (no PROBE_TENANT: health and mcp only)"}; probe p95 bound ${cfg.PROBE_P95_MAX_MS} ms`,
  );
  if (process.argv.includes("--dry-run")) {
    console.log("ℹ dry run: nothing was sent.");
    return 0;
  }

  const services = {};
  async function boardRead() {
    const t0 = performance.now();
    let code;
    let bytes = 0;
    try {
      const res = await fetch(`${cfg.BASE_URL}${boardPath}`, { headers: boardAuth, signal: AbortSignal.timeout(cfg.READ_TIMEOUT_MS) });
      code = res.status;
      const served = res.headers.get("x-memex-service") ?? "(none)";
      services[served] = (services[served] ?? 0) + 1;
      bytes = (await res.arrayBuffer()).byteLength;
    } catch (e) {
      code = e?.name === "TimeoutError" ? "timeout" : "neterr";
    }
    return { code, ms: performance.now() - t0, bytes };
  }

  // The first read must work, or "zero 5xx" would pass on twenty 401s.
  const first = await boardRead();
  if (first.code !== 200) {
    console.error(
      `the first board read returned ${first.code}, not 200. 401: MEMEX_BEARER is missing, wrong or expired. 404: the user is not a member of ${cfg.BOARD_MEMEX}, or it does not exist. Nothing else was sent.`,
    );
    return 2;
  }
  console.log(`▸ first read: 200 in ${Math.round(first.ms)} ms, ${first.bytes} bytes`);

  const PROBES = [
    { name: "health", method: "GET", path: "/api/health" },
    ...(cfg.PROBE_TENANT ? [{ name: "tenant-docs", method: "GET", path: `/api/${cfg.PROBE_TENANT}/docs?type=spec` }] : []),
    { name: "mcp", method: "POST", path: "/mcp", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) },
  ];
  const probeCounts = {};
  const probeMs = {};
  const inflight = new Set();
  async function probe(p) {
    const t0 = performance.now();
    let code;
    try {
      const res = await fetch(`${cfg.BASE_URL}${p.path}`, {
        method: p.method,
        headers: { ...probeAuth, ...(p.body ? { "content-type": "application/json", accept: "application/json, text/event-stream" } : {}) },
        body: p.body,
        signal: AbortSignal.timeout(10000),
      });
      code = res.status;
      await res.arrayBuffer();
    } catch (e) {
      code = e?.name === "TimeoutError" ? "timeout" : "neterr";
    }
    probeCounts[`${p.name} ${code}`] = (probeCounts[`${p.name} ${code}`] ?? 0) + 1;
    (probeMs[p.name] ??= []).push(performance.now() - t0);
  }
  const track = (pr) => {
    inflight.add(pr);
    pr.finally(() => inflight.delete(pr));
  };

  const startedAt = new Date().toISOString();
  // One sweep at once, then on the interval: a run shorter than the interval still probes.
  const sweep = () => PROBES.forEach((p) => track(probe(p)));
  sweep();
  const probeTimer = setInterval(sweep, cfg.PROBE_EVERY_MS);
  const rounds = [];
  for (let i = 1; i <= cfg.ROUNDS; i++) {
    const results = await Promise.all(Array.from({ length: cfg.CONCURRENCY }, () => boardRead()));
    const summary = { round: i, ...summariseRound(results) };
    rounds.push(summary);
    console.log(
      `  round ${i}/${cfg.ROUNDS}: ${JSON.stringify(summary.statuses)} p50=${summary.p50_ms}ms p95=${summary.p95_ms}ms max=${summary.max_ms}ms 5xx=${summary.server_failures}`,
    );
    if (i < cfg.ROUNDS && cfg.ROUND_PAUSE_MS > 0) await new Promise((r) => setTimeout(r, cfg.ROUND_PAUSE_MS));
  }
  clearInterval(probeTimer);
  await Promise.allSettled([...inflight]);
  const endedAt = new Date().toISOString();

  const window = `timestamp>="${startedAt}" AND timestamp<="${endedAt}"`;
  const scope = 'resource.type="cloud_run_revision" AND resource.labels.service_name="memex-api"';
  const report = {
    config: cfg,
    window: { started_at: startedAt, ended_at: endedAt },
    rounds,
    board_served_by: services,
    probes: probeCounts,
    verdict: verdict({ rounds, probeCounts, probeMs, probeP95MaxMs: cfg.PROBE_P95_MAX_MS }),
    count_restarts: {
      note: 'Not measured here. Run both with --project <the GCP project>; the second must print nothing. Logs can lag a minute.',
      instance_starts: `gcloud logging read '${scope} AND textPayload:"Starting new instance" AND ${window}' --format='value(timestamp,textPayload)'`,
      crash_lines: `gcloud logging read '${scope} AND (textPayload:"JavaScript heap out of memory" OR textPayload:"Container terminated on signal 6" OR textPayload:"Memory limit of") AND ${window}' --format='value(timestamp,textPayload)'`,
    },
  };
  console.log(JSON.stringify(report, null, 2));
  return report.verdict.pass ? 0 : 1;
}

process.exit(await main());
