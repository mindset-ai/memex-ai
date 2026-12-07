#!/usr/bin/env node
// spec-665 t-7 — burst load test for test-event ingest (ac-1, ac-3, ac-14).
//
// Replays a CI upload burst at least the size of the 2026-12-01 incident (~6,000 events a
// minute) against an environment's /api/test-events/batch, while probing the paths users
// hit — /api/health, a tenant-scoped API read, and /mcp — and counting every 5xx.
//
// PASS = zero 5xx on the probes, every batch acknowledged (2xx) with p99 ack well inside the
// emitter's 5 s per-request timeout. Backlog drain is read separately from the
// `ingest_backlog` log line on memex-ingest.
//
// Usage (int):
//   BASE_URL=https://int.memex.ai MEMEX_EMIT_KEY=mxk_… AC_UIDS=<ref>,<ref>,… \
//   EVENTS_PER_MIN=6000 DURATION_S=300 BATCH=100 \
//   PROBE_TENANT=<namespace>/<memex> node scripts/load/ingest-burst.mjs
//
// Never point this at prod without an agreed window: it writes real test_events rows.

const BASE_URL = (process.env.BASE_URL ?? "").replace(/\/$/, "");
const KEY = process.env.MEMEX_EMIT_KEY ?? "";
const AC_UIDS = (process.env.AC_UIDS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const EVENTS_PER_MIN = Number(process.env.EVENTS_PER_MIN ?? 6000);
const DURATION_S = Number(process.env.DURATION_S ?? 300);
const BATCH = Number(process.env.BATCH ?? 100);
const PROBE_TENANT = process.env.PROBE_TENANT ?? "";
const PROBE_EVERY_MS = Number(process.env.PROBE_EVERY_MS ?? 250);

if (!BASE_URL || !KEY || AC_UIDS.length === 0) {
  console.error("BASE_URL, MEMEX_EMIT_KEY and AC_UIDS are required");
  process.exit(2);
}
if (/(^|\/\/)memex\.ai/.test(BASE_URL) && process.env.I_MEAN_PROD !== "1") {
  console.error("refusing to run against prod without I_MEAN_PROD=1");
  process.exit(2);
}

const stats = { ingest: new Map(), probes: new Map(), ackMs: [], probeMs: new Map(), services: new Map() };
const bump = (m, k) => m.set(k, (m.get(k) ?? 0) + 1);
const pct = (xs, p) => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};

let seq = 0;
function batchBody() {
  const events = [];
  for (let i = 0; i < BATCH; i++) {
    const ac_uid = AC_UIDS[seq % AC_UIDS.length];
    events.push({
      ac_uid,
      status: seq % 17 === 0 ? "fail" : "pass",
      test_identifier: `spec-665-burst/test-${seq % 500}`,
      duration_ms: 5 + (seq % 40),
    });
    seq++;
  }
  return JSON.stringify({ events });
}

async function sendBatch() {
  const t0 = performance.now();
  try {
    const res = await fetch(`${BASE_URL}/api/test-events/batch`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
      body: batchBody(),
      signal: AbortSignal.timeout(5000),
    });
    stats.ackMs.push(performance.now() - t0);
    bump(stats.ingest, String(res.status));
    bump(stats.services, res.headers.get("x-memex-service") ?? "(none)");
    await res.arrayBuffer();
  } catch (e) {
    bump(stats.ingest, e?.name === "TimeoutError" ? "timeout" : "neterr");
  }
}

const PROBES = [
  { name: "health", method: "GET", path: "/api/health" },
  ...(PROBE_TENANT ? [{ name: "tenant-docs", method: "GET", path: `/api/${PROBE_TENANT}/docs?type=spec` }] : []),
  { name: "mcp", method: "POST", path: "/mcp", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) },
];

async function probe(p) {
  const t0 = performance.now();
  let code;
  try {
    const res = await fetch(`${BASE_URL}${p.path}`, {
      method: p.method,
      headers: p.body ? { "content-type": "application/json", accept: "application/json, text/event-stream" } : {},
      body: p.body,
      signal: AbortSignal.timeout(10000),
    });
    code = res.status;
    await res.arrayBuffer();
  } catch (e) {
    code = e?.name === "TimeoutError" ? "timeout" : "neterr";
  }
  bump(stats.probes, `${p.name} ${code}`);
  if (!stats.probeMs.has(p.name)) stats.probeMs.set(p.name, []);
  stats.probeMs.get(p.name).push(performance.now() - t0);
}

const batchesPerSec = EVENTS_PER_MIN / 60 / BATCH;
const intervalMs = 1000 / batchesPerSec;
console.log(
  `▸ ${BASE_URL}: ${EVENTS_PER_MIN} events/min as ${BATCH}-event batches (one every ${intervalMs.toFixed(0)} ms) for ${DURATION_S}s; probes every ${PROBE_EVERY_MS} ms`,
);

const inflight = new Set();
const track = (p) => {
  inflight.add(p);
  p.finally(() => inflight.delete(p));
};
const end = Date.now() + DURATION_S * 1000;
const sendTimer = setInterval(() => track(sendBatch()), intervalMs);
const probeTimer = setInterval(() => PROBES.forEach((p) => track(probe(p))), PROBE_EVERY_MS);
const progress = setInterval(() => {
  const sent = [...stats.ingest.values()].reduce((a, b) => a + b, 0);
  console.log(`  t+${Math.round((DURATION_S * 1000 - (end - Date.now())) / 1000)}s batches=${sent} p99ack=${pct(stats.ackMs, 99).toFixed(0)}ms inflight=${inflight.size}`);
}, 30000);

await new Promise((r) => setTimeout(r, DURATION_S * 1000));
clearInterval(sendTimer);
clearInterval(probeTimer);
clearInterval(progress);
await Promise.allSettled([...inflight]);

const probe5xx = [...stats.probes].filter(([k]) => /\s5\d\d$|timeout|neterr/.test(k)).reduce((a, [, v]) => a + v, 0);
const ingestBad = [...stats.ingest].filter(([k]) => !/^2\d\d$/.test(k)).reduce((a, [, v]) => a + v, 0);
const report = {
  config: { BASE_URL, EVENTS_PER_MIN, DURATION_S, BATCH },
  ingest: Object.fromEntries(stats.ingest),
  ingest_served_by: Object.fromEntries(stats.services),
  ack_ms: { p50: pct(stats.ackMs, 50), p95: pct(stats.ackMs, 95), p99: pct(stats.ackMs, 99), max: pct(stats.ackMs, 100) },
  events_sent: seq,
  probes: Object.fromEntries(stats.probes),
  probe_p99_ms: Object.fromEntries([...stats.probeMs].map(([k, v]) => [k, pct(v, 99)])),
  verdict: { probe_failures: probe5xx, ingest_non_2xx: ingestBad, pass: probe5xx === 0 && ingestBad === 0 && pct(stats.ackMs, 99) < 5000 },
};
console.log(JSON.stringify(report, null, 2));
process.exit(report.verdict.pass ? 0 : 1);
