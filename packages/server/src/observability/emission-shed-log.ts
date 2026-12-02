// spec-525 t-11 / ac-21 — the shed record that survives the process.
//
// WHY THIS EXISTS ALONGSIDE ac-13's COUNTER, rather than instead of it. `recordEmissionShed`
// returns at `if (!config.enabled) return;` unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set,
// and on 2026-08-16 it was set in NEITHER environment — checked against the running prod
// revision `memex-api-00131-zk5`, whose 40 env vars do not include it. The only other
// record, `EmissionGate.wouldShed`, is an in-process getter no route exposes, held in the
// memory of instances that recycle. So the shadow window opened on 2026-08-14 13:10:19 UTC
// and counted into a void, leaving t-10 — "read the counter by cause, set the wait interval
// and waiter bound from that data" — with no input at all.
//
// THIS IS NOT ac-13, AND CLOSING ac-21 MUST NOT CLOSE IT. ac-13 states that "a log line
// alone fails this" and is right: the 2026-08-11 incident had `writesFailed: 251` sitting
// in the logs and was still found by a person saying the app was broken. ac-13 wants an
// ALERTABLE metric and stays unsatisfied until an OTLP endpoint exists. This wants a
// READABLE measurement — the one-time read that lets ac-2's ceiling and wait interval come
// from shadow data instead of being chosen in advance. Different needs; this serves one.
//
// WHY ENTIRELY-JSON, DEPARTING FROM THE REPO'S `console.log("[domain] …")` STYLE. Cloud Run
// ships stdout to Cloud Logging, which lifts a line into a queryable `jsonPayload` only when
// the WHOLE line parses as JSON — a `[emission-gate] ` prefix leaves it an opaque
// textPayload. Aggregating by cause is the entire point, so the prefix loses more than the
// consistency gains. `severity` is likewise a field Cloud Logging reads out of the payload.
//
// NOT std-14's domain logger. That one fans out to `packages/server/.logs/<domain>.log`,
// which is a local-dev debugging aid: on Cloud Run the filesystem is ephemeral, and a file
// write per shed would put I/O on the exact path this Spec exists to keep cheap.
//
// spec-665 t-3 (dec-4): the only cause is now `backlog_mark`, and each record names the
// Memex and the pending depth that crossed the mark — the shadow readings the mark is set
// from. A memex id is an opaque internal identifier, not a credential.
//
// VOLUME, stated so a reviewer can check it rather than discover it. One line per shed,
// bounded by request rate — peak measured 2 063 POST/min. Worst case ≈3M lines/day at
// ~200 bytes ≈ 600 MB/day, under $1/day of Cloud Logging ingest, for a window of days.
// Re-judge if the window is extended or if enforcing mode runs indefinitely.

import type {
  ArrivalCount,
  GateMode,
  ShedCause,
  ShedReport,
  WouldShedCount,
} from "../services/admission/emission-gate.js";
import { SHED_CAUSES, zeroByCause } from "../services/admission/emission-gate.js";

/**
 * Per-cause delta over the whole vocabulary (ac-26).
 *
 * Kept here rather than exported from the gate: the heartbeat is its only consumer, and a
 * symbol with one consumer belongs in that consumer [per std-51].
 */
function deltaByCause(
  now: Record<ShedCause, number>,
  before: Record<ShedCause, number>,
): Record<ShedCause, number> {
  const out = zeroByCause();
  for (const cause of SHED_CAUSES) out[cause] = now[cause] - before[cause];
  return out;
}

/** The marker every record carries, so the window can be filtered by name not by shape. */
export const SHED_LOG_EVENT = "emission_shed";

/**
 * Write one shed to stdout as a single line of JSON.
 *
 * **The credential is never written**, in any form — the record carries the Memex the
 * verified key belongs to, never the key. Logs are retained and broadly readable.
 */
export function logEmissionShed(record: ShedReport): void {
  console.log(
    JSON.stringify({
      event: SHED_LOG_EVENT,
      // A real refusal loses verification results; a shadow one loses nothing.
      severity: record.mode === "enforcing" ? "WARNING" : "INFO",
      cause: record.cause,
      memexId: record.memexId,
      depth: record.depth,
      events: record.events,
      // The companion axis to `events`: one shed batch of 500 and 500 shed single POSTs
      // are identical on the event count and completely different situations.
      requests: 1,
      mode: record.mode,
    }),
  );
}

/** The shape the heartbeat reads. Structural, so the gate needs no knowledge of this file. */
export interface GateSnapshotSource {
  readonly mode: GateMode;
  /** The backlog high-water mark in force, so a window is readable on its own. */
  readonly mark: number;
  readonly wouldShed: WouldShedCount;
  /** TOTAL ARRIVALS — the denominator for a shed rate (spec-525 t-14, ac-28). */
  readonly arrivals: ArrivalCount;
}

export const GATE_WINDOW_EVENT = "emission_gate_window";

/** Same cadence as `[BUS METRICS]`, so the two read side by side in one log stream. */
const GATE_WINDOW_INTERVAL_MS = 60_000;

let heartbeat: ReturnType<typeof setInterval> | null = null;

/**
 * Start the periodic window record. Returns the timer so startup can `.unref()` it.
 *
 * **It NEVER skips a quiet window**: records with zero counters mean the instrument works
 * and nothing was refused; no records at all mean it is broken.
 *
 * **Deltas as well as a cumulative total**: the counters are per-instance and die when the
 * instance recycles, so summing per-window deltas across instances survives that.
 *
 * The gate is passed as an accessor rather than imported (the middleware imports this
 * file), and called lazily inside the tick so the gate is still built on first use.
 */
export function startEmissionGateHeartbeat(opts: {
  gate: () => GateSnapshotSource;
  intervalMs?: number;
}): ReturnType<typeof setInterval> | null {
  if (heartbeat) return heartbeat;
  const intervalMs = opts.intervalMs ?? GATE_WINDOW_INTERVAL_MS;
  type DeltaState = WouldShedCount & {
    arrivalEvents: number;
    arrivalRequests: number;
  };
  let previous: DeltaState | null = null;

  heartbeat = setInterval(() => {
    try {
      const g = opts.gate();
      const now = g.wouldShed;
      const before: DeltaState =
        previous ?? {
          events: 0,
          requests: 0,
          eventsByCause: zeroByCause(),
          requestsByCause: zeroByCause(),
          arrivalEvents: 0,
          arrivalRequests: 0,
        };
      previous = {
        events: now.events,
        requests: now.requests,
        eventsByCause: { ...now.eventsByCause },
        requestsByCause: { ...now.requestsByCause },
        arrivalEvents: g.arrivals.events,
        arrivalRequests: g.arrivals.requests,
      };

      console.log(
        JSON.stringify({
          event: GATE_WINDOW_EVENT,
          severity: "INFO",
          mode: g.mode,
          windowMs: intervalMs,
          mark: g.mark,
          wouldShedEvents: now.events - before.events,
          wouldShedRequests: now.requests - before.requests,
          // Built by ITERATING the vocabulary, never by naming its members (ac-26).
          wouldShedEventsByCause: deltaByCause(now.eventsByCause, before.eventsByCause),
          wouldShedRequestsByCause: deltaByCause(now.requestsByCause, before.requestsByCause),
          wouldShedEventsTotal: now.events,
          wouldShedRequestsTotal: now.requests,
          arrivalEvents: g.arrivals.events - before.arrivalEvents,
          arrivalRequests: g.arrivals.requests - before.arrivalRequests,
          arrivalEventsTotal: g.arrivals.events,
          arrivalRequestsTotal: g.arrivals.requests,
        }),
      );
    } catch (err) {
      // Catch INSIDE the tick so one bad tick cannot silence every later window.
      console.error("[emission-gate] heartbeat failed (passive — ignoring):", err);
    }
  }, intervalMs);

  return heartbeat;
}

/** Test-only: stop the timer and clear state so a suite can re-arm with a tighter interval. */
export function _resetEmissionGateHeartbeat(): void {
  if (heartbeat) clearInterval(heartbeat);
  heartbeat = null;
}
