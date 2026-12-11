// Load .env as early as possible so downstream module-load code sees the vars.
import "dotenv/config";
import { serve } from "@hono/node-server";
import { app } from "./app.js";
import { cleanupExpiredDomainVerificationTokens } from "./services/domain-verification.js";
import { warnIfLlmNotConfigured } from "./agent/anthropic-client.js";
import { startBusObservability } from "./services/bus-observability.js";
import { startEmissionGateHeartbeat } from "./observability/emission-shed-log.js";
import { emissionGate } from "./middleware/emission-admission.js";
import { startActivityLogSink } from "./services/activity-log.js";
import { startUsageBackendSink } from "./services/usage-backend-sink.js";
import { startMemexFeatureTriggers } from "./services/memex-features.js";
import { startUsageForwarder } from "./services/usage-forwarder.js";
import { startActivityLogSweep } from "./services/activity-log-sweep.js";
import { startCommsLogPrune } from "./services/comms-log.js";
import { startExperimentSweep } from "./services/experiment-sweep.js";
import { startSessionClaimsSweep } from "./services/session-claims-sweep.js";
import { ensureDefaultExperiment } from "./db/seed-experiments.js";
import { startScaffoldAdditionsCacheInvalidation } from "./services/scaffold-additions-cache.js";
import { startBusRelay } from "./services/bus-relay.js";
import { bus } from "./services/bus.js";
import { sqlClient } from "./db/connection.js";
import { startDbTelemetry } from "./observability/otel/index.js";
import {
  ingestWorkerEnabled,
  startIngestWorker,
  type IngestWorkerHandle,
} from "./services/test-event-drain.js";
// spec-692 t-2 (Enterprise Edition): counts accepted Outcome events, beside the test-event drain.
import { startOutcomeDrain, type OutcomeDrainHandle } from "./services/.ee/outcomes/drain.js";
import { mindsetConfig } from "./mindset/config.js";
import { logMindset } from "./mindset/logger.js";
import { withUi } from "./selfhost/ui.js";

// Re-export database layer for use by other packages
export { db } from "./db/connection.js";
export { documents, docSections } from "./db/schema.js";
export type { Doc, DocSection } from "./db/schema.js";

// Re-export app for testing
export { app } from "./app.js";

// spec-585 (dec-8, std-50): a partial Mindset config throws here, before the
// server listens. All four absent is the explicit agents-off mode, logged once.
const mindset = mindsetConfig();
logMindset(mindset.status === "on" ? "config.agents_on" : "config.agents_off",
  mindset.status === "on" ? { host: mindset.host, org: mindset.org, env: mindset.env } : {});

const port = parseInt(process.env.PORT ?? "8080", 10);

// spec-673 (dec-4): a self-hosted instance serves its UI bundle on the API's origin.
// Hosted deploys never set MEMEX_UI_DIR (the SPA is on a CDN), so they get app.fetch as-is.
const uiDir = process.env.MEMEX_UI_DIR?.trim();
const fetchHandler = uiDir ? withUi(app.fetch, uiDir) : app.fetch;
if (uiDir) console.log(`[selfhost] serving the UI bundle from ${uiDir}`);

const server = serve({ fetch: fetchHandler, port }, (info) => {
  console.log(`Server listening on http://localhost:${info.port}`);
  warnIfLlmNotConfigured();
  // doc-16 dec-3: passive observability for write-vs-emit divergence. The
  // timer is .unref()'d so it doesn't keep the process alive during shutdown.
  startBusObservability()?.unref();
  // spec-525 t-11 / ac-21: the emission gate's window record. Same cadence and the same
  // .unref() discipline as the line above — but it NEVER skips a quiet window, because a
  // window with nothing shed is the observation it exists to make readable. Records with
  // zero counters mean the instrument works and nothing was refused; no records at all
  // mean it is broken. The gate is passed lazily so it is still built on first use.
  startEmissionGateHeartbeat({ gate: () => emissionGate() })?.unref();
  // b-60 t-3: the activity_log sink — one bus subscriber that persists every
  // interaction for Pulse. Advisory: insert failures are swallowed, writes are
  // detached from the emit path.
  startActivityLogSink();
  // spec-244 t-3 (dec-8): the back-end outcome sink — a second bus subscriber that
  // mirrors whitelisted mutate() outcomes (document.created, …) into usage_events,
  // so analytics funnels see confirmed outcomes, not just front-end intents.
  startUsageBackendSink();
  // spec-630: content events switch on the matching feature of a cut-down Memex.
  startMemexFeatureTriggers();
  // spec-244 t-5 (dec-3): the outbox forwarder — drains usage_events to the
  // configured AnalyticsSink (Mixpanel by default). No-op when MIXPANEL_TOKEN is
  // unset (rollout step one: capture-only, events queryable in SQL). Per-env token
  // (dec-9) gives the int→memex-int / prod→memex-prod project separation.
  startUsageForwarder();
  // b-68 t-11: short-TTL projection cache for per-Org scaffold additions, with
  // bus-driven invalidation so admin edits become visible without a process
  // restart. Single subscriber filtered on `org_scaffold_addition`.
  startScaffoldAdditionsCacheInvalidation();
  // spec-156 W1: cross-instance change-bus relay (Postgres LISTEN/NOTIFY). Lets
  // an event emitted on one Cloud Run instance reach SSE subscribers pinned to
  // another (--max-instances 3, no session affinity). Initial LISTEN failure is
  // non-fatal — start() routes it into capped-backoff reconnect and the NOTIFY
  // write path works regardless, so the server still boots if LISTEN is down.
  startBusRelay({ bus, pooledSql: sqlClient }).catch((err) => {
    console.error("[bus-relay] failed to start (server continues; reconnect loop active):", err);
  });
  // Database observability: register the out-of-band backends / pool observable
  // gauges on the shared meter. No-op unless OTEL_EXPORTER_OTLP_ENDPOINT is
  // configured, so local dev and tests are untouched. Query latency / throughput
  // instrumentation is wired separately at the db/connection.ts seam.
  startDbTelemetry({ sqlClient });
  // spec-665 t-2: the test-event drain worker. ONLY where MEMEX_INGEST_WORKER=1 —
  // memex-ingest, and local dev / e2e (Makefile `dev`, playwright webServer). memex-api
  // never sets it, so it never spends a page-serving connection on ingest (dec-2).
  if (ingestWorkerEnabled()) ingestWorker = startIngestWorker();
  // spec-692 t-2: the Outcome events drain runs where the test-event drain does.
  if (ingestWorkerEnabled()) outcomeDrain = startOutcomeDrain();
});

let ingestWorker: IngestWorkerHandle | null = null;
let outcomeDrain: OutcomeDrainHandle | null = null;

// Hourly cleanup of expired domain-verification tokens (t-6).
//
// NOTE: invite tokens are intentionally NOT purged on a schedule anymore — see
// the comment in services/invite-tokens.ts. Deleting expired invite rows made
// an expired link look "invalid" instead of "expired"; rows are now retained so
// consumeInviteToken can still report reason:"expired".
const ONE_HOUR_MS = 60 * 60 * 1000;
setInterval(async () => {
  try {
    const deleted = await cleanupExpiredDomainVerificationTokens();
    if (deleted > 0) {
      console.log(`[domain-verification-cleanup] deleted ${deleted} expired token(s)`);
    }
  } catch (err) {
    console.error("[domain-verification-cleanup] failed:", err);
  }
}, ONE_HOUR_MS).unref();

// b-60 t-8: hourly activity_log retention sweep (PULSE_RETENTION_DAYS, default 30).
// Bounded (10k rows/pass), idempotent across instances; self-scheduling hourly. The
// timer is .unref()'d so it never blocks shutdown.
startActivityLogSweep().unref();

// spec-341 t-3: comms_log retention prune — daily, .unref()'d (mirrors the sweep).
startCommsLogPrune().unref();

// spec-426 dec-1: experiment verdict sweep — 3-hourly, .unref()'d (mirrors the sweep).
startExperimentSweep().unref();

// spec-510 issue-5: agent_session_claims retention — rows idle > 7 days, hourly,
// .unref()'d (mirrors the sweep). No index on updated_at by design (0153).
startSessionClaimsSweep().unref();

// spec-453 t-6 (dec-11): the daily activation drip + the "Connect with people" Day-12
// pass are NO LONGER driven by an in-process setInterval — that was unreliable on
// scale-to-zero Cloud Run (counter reset on cold start/deploy, multi-instance duplicate
// race; spec-427 issue-4). Their sole trigger is now the deterministic Cloud Scheduler →
// POST /api/internal/lifecycle-tick endpoint (routes/internal-lifecycle.ts). Nothing to
// boot here.

// spec-426 dec-5 / s-5: ensure the canonical provisioning A/B experiment + its A/B
// variants exist as data before the provisioning branch resolves assignments against
// them. Idempotent on every boot; best-effort so a seed fault degrades to "experiment
// absent → control fallback" (dec-4), never a failed boot.
ensureDefaultExperiment().catch((err) => {
  console.error("[seed-experiments] failed to ensure default experiment (server continues):", err);
});

// Graceful shutdown (spec-251 follow-up, found 2026-06-12).
//
// Cloud Run sends SIGTERM on every instance teardown — deploy rollover (old
// revision drained as traffic shifts) and scale-in — then waits a termination
// grace period (~10s) before SIGKILL. Node's DEFAULT SIGTERM behaviour is to
// exit the process IMMEDIATELY, which severs every in-flight response mid-write.
// For the guide's streaming SSE `/chat` turns that means the browser sees
// `net::ERR_CONNECTION_CLOSED` ("Failed to fetch") with no HTTP status and no
// app-level error — exactly the symptom a live mindset-website visitor hit when
// this release's rollout recycled the instance their turn was pinned to.
//
// Drain instead: stop accepting new connections, close idle keep-alives so only
// ACTIVE requests keep us alive, let those finish (guide turns are ~2-3s, well
// inside the grace window), then exit cleanly. A hard backstop force-closes
// anything still streaming just before SIGKILL so shutdown never hangs.
const SHUTDOWN_GRACE_MS = parseInt(process.env.SHUTDOWN_GRACE_MS ?? "8000", 10);
let shuttingDown = false;
function gracefulShutdown(signal: NodeJS.Signals): void {
  if (shuttingDown) return; // a second signal must not race two close()/exit paths
  shuttingDown = true;
  // spec-665: stop claiming new chunks. A chunk in flight either commits or, killed, rolls
  // back with its rows still pending — nothing to wait for.
  void ingestWorker?.stop();
  void outcomeDrain?.stop();
  console.log(
    `[shutdown] ${signal} received — draining in-flight requests (grace ${SHUTDOWN_GRACE_MS}ms)`,
  );
  // serve() returns a union (http/http2); we run plain http, so narrow to
  // http.Server for the connection-draining methods (Node 18.2+ / 22 here).
  const httpServer = server as import("node:http").Server;
  // close() stops the listener and fires its callback once all connections end.
  httpServer.close(() => {
    console.log("[shutdown] all connections drained — exiting cleanly");
    process.exit(0);
  });
  // Idle keep-alive sockets would otherwise hold close() open indefinitely; drop
  // them now so close() is gated only on requests actually in flight.
  httpServer.closeIdleConnections?.();
  // Backstop: anything still streaming past the grace window gets force-closed so
  // we exit before Cloud Run's SIGKILL (a clean exit beats an abrupt kill).
  setTimeout(() => {
    console.warn(
      "[shutdown] grace window elapsed — force-closing remaining connections",
    );
    httpServer.closeAllConnections?.();
    process.exit(0);
  }, SHUTDOWN_GRACE_MS).unref();
}
process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));
