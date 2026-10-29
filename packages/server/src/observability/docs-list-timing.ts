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
// VOLUME. One line per docs list read: ~3.3 k board reads/day on prod (pg_stat_statements,
// 2026-10-29) plus the other list callers, at ~350 bytes — a few MB/day.

/** The marker every record carries, so the window is filtered by name, not by shape. */
export const DOCS_LIST_TIMING_EVENT = "docs_list_timing";

/** What a step of the read reports into. `listDocs` and the AC-health aggregator take this. */
export interface ListTiming {
  /** Run `fn`, recording its wall time under `name` (also when it throws). */
  step<T>(name: string, fn: () => Promise<T>): Promise<T>;
  /** Add `n` to the counter `name`. */
  add(name: string, n: number): void;
}

/** A recorder for one read: a {@link ListTiming} whose totals can be read back. */
export interface ListTimingRecorder extends ListTiming {
  snapshot(): { totalMs: number; steps: Record<string, number>; counts: Record<string, number> };
}

/** A recorder that records nothing — what an untimed caller of `listDocs` gets. */
export const NO_TIMING: ListTiming = {
  step: (_name, fn) => fn(),
  add: () => {},
};

const round = (ms: number) => Math.round(ms * 10) / 10;

/** Start timing one read. `now` is injectable so tests can drive exact durations. */
export function startListTiming(now: () => number = () => performance.now()): ListTimingRecorder {
  const start = now();
  const steps: Record<string, number> = {};
  const counts: Record<string, number> = {};
  return {
    async step(name, fn) {
      const t0 = now();
      try {
        return await fn();
      } finally {
        steps[name] = round((steps[name] ?? 0) + now() - t0);
      }
    },
    add(name, n) {
      counts[name] = (counts[name] ?? 0) + n;
    },
    snapshot() {
      return { totalMs: round(now() - start), steps: { ...steps }, counts: { ...counts } };
    },
  };
}

/** One read's record. */
export interface DocsListTimingRecord {
  memexId: string;
  docType: string | null;
  include: readonly string[];
  docCount: number;
  totalMs: number;
  steps: Record<string, number>;
  counts: Record<string, number>;
}

/** Write one read's record to stdout as a single line of JSON. */
export function logDocsListTiming(record: DocsListTimingRecord): void {
  console.log(JSON.stringify({ severity: "INFO", event: DOCS_LIST_TIMING_EVENT, ...record }));
}
