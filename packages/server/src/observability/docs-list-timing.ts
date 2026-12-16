// spec-610 t-1 / ac-8 — what one docs list read costs, step by step.
//
// WHY THIS EXISTS. On 2026-10-29 the Specs board read (`GET /api/<ns>/<mx>/docs?type=spec
// &include=acHealth,…`) took 2–3 s on the largest Memex and drove the prod p95 to 2.5–5.3 s
// during CI bursts. A local benchmark explained 0.1–0.6 s of it (spec-610 s-5); the rest was
// unattributed. This line attributes it: one record per read with each step's duration and
// the counts that make two reads comparable (grounding queries run, AC-health rows fetched).
// It is the baseline spec-610 dec-2 requires before the fixes ship, and the evidence dec-3
// (AC health in SQL, or not) is decided on.
//
// SAME SHAPE AS `emission-shed-log.ts`, for the same reason: the whole line is JSON so Cloud
// Logging lifts it into `jsonPayload` and the steps can be aggregated by field. Not std-14's
// domain logger — that writes a local file, which on Cloud Run is ephemeral I/O on the path
// this exists to measure.
//
// WHAT IS NEVER WRITTEN. Ids and counts only — no Spec titles, handles or tenant slugs
// (std-31: these records are read into a public Memex).
//
// READING IT UNDER LOAD (review round 1). A step's wall time during a burst cannot by itself
// separate "this step is slow" from "the event loop was busy decoding other reads", so each
// record also carries how many other docs list reads were in flight when it started
// (`concurrentReads`, per instance) and the event-loop utilisation over the read. `totalMs`
// covers the handler including JSON serialisation, not middleware or queueing before it;
// `traceId` (from `x-cloud-trace-context`) joins the line to the request log's
// `httpRequest.latency` to get that remainder.
//
// VOLUME. One line per docs list read: ~3.3 k board reads/day on prod (pg_stat_statements,
// 2026-10-29) plus the other list callers, at ~350 bytes — a few MB/day.

import { performance } from "node:perf_hooks";

/** The marker every record carries, so the window is filtered by name, not by shape. */
export const DOCS_LIST_TIMING_EVENT = "docs_list_timing";

/** What a step of the read reports into. `listDocs` and the AC-health aggregator take this. */
export interface ListTiming {
  /** Run `fn`, recording its wall time under `name` (also when it throws). */
  step<T>(name: string, fn: () => Promise<T>): Promise<T>;
  /** Add `n` to the counter `name`. */
  add(name: string, n: number): void;
  /** Add an already-measured duration (ms) under `name` — for a step that is not one callback. */
  record(name: string, ms: number): void;
}

/** A recorder for one read: a {@link ListTiming} whose totals can be read back. */
export interface ListTimingRecorder extends ListTiming {
  snapshot(): { totalMs: number; steps: Record<string, number>; counts: Record<string, number> };
  /** End the read: its snapshot plus the load context. Releases its in-flight slot once. */
  finish(): ReturnType<ListTimingRecorder["snapshot"]> & {
    concurrentReads: number;
    eventLoopUtilization: number;
  };
}

/** A recorder that records nothing — what an untimed caller of `listDocs` gets. */
export const NO_TIMING: ListTiming = {
  step: (_name, fn) => fn(),
  add: () => {},
  record: () => {},
};

const round = (ms: number) => Math.round(ms * 10) / 10;

// Docs list reads in flight on THIS instance — read at start so each record says how many
// other reads it was competing with.
let inFlight = 0;

/** Start timing one read. `now` is injectable so tests can drive exact durations. */
export function startListTiming(now: () => number = () => performance.now()): ListTimingRecorder {
  const start = now();
  const steps: Record<string, number> = {};
  const counts: Record<string, number> = {};
  const concurrentReads = inFlight++;
  const elu0 = performance.eventLoopUtilization();
  let finished = false;
  const record = (name: string, ms: number) => {
    steps[name] = round((steps[name] ?? 0) + ms);
  };
  const snapshot = () => ({ totalMs: round(now() - start), steps: { ...steps }, counts: { ...counts } });
  return {
    async step(name, fn) {
      const t0 = now();
      try {
        return await fn();
      } finally {
        record(name, now() - t0);
      }
    },
    add(name, n) {
      counts[name] = (counts[name] ?? 0) + n;
    },
    record,
    snapshot,
    finish() {
      if (!finished) {
        finished = true;
        inFlight--;
      }
      const utilization = performance.eventLoopUtilization(elu0).utilization;
      return { ...snapshot(), concurrentReads, eventLoopUtilization: Math.round(utilization * 1000) / 1000 };
    },
  };
}

/** One read's record. */
export interface DocsListTimingRecord {
  /** Null when the read failed before its Memex was resolved. */
  memexId: string | null;
  docType: string | null;
  include: readonly string[];
  /** Null when the read failed. */
  docCount: number | null;
  /** True when the handler threw — the line is still written so failures are not invisible. */
  error: boolean;
  /**
   * spec-676 t-3: true when this request ran no read — an identical one was in flight and
   * it awaited that result. Its `steps` are then `sharedWait` alone and its `counts` empty;
   * the request that ran the read carries the steps, the row counts and
   * `counts.sharedWaiters` (how many requests it served besides itself). So the reads that
   * actually ran are the lines with `shared: false`. A waiting request still holds a slot
   * in other lines' `concurrentReads`: that figure counts list requests in the handler,
   * running or waiting.
   */
  shared: boolean;
  /** The Cloud trace id from `x-cloud-trace-context`, null outside Cloud Run. */
  traceId: string | null;
  concurrentReads: number;
  eventLoopUtilization?: number;
  totalMs: number;
  steps: Record<string, number>;
  counts: Record<string, number>;
}

/** Write one read's record to stdout as a single line of JSON. */
export function logDocsListTiming(record: DocsListTimingRecord): void {
  console.log(JSON.stringify({ severity: "INFO", event: DOCS_LIST_TIMING_EVENT, ...record }));
}
