// spec-665 t-3 (dec-4) — the admission gate for AC-emission ingest: a per-Memex brake on
// the UNAPPLIED BACKLOG, and nothing else.
//
// WHAT IT REPLACED. spec-525 built this gate against connection scarcity: a per-key
// in-flight slice, an instance ceiling derived from the pool, an events budget and a
// bounded wait — every one of them a bound on requests IN FLIGHT. Under accept-and-queue
// (spec-665) an ingest request costs one insert; a drain worker applies the summary work
// later. Refusing a request because another one from the same key is in flight would now
// refuse cheap work and drop verification results for nothing (dec-4). Those rules are
// deleted here rather than flagged off (std-51: a dead branch is not a module).
//
// WHAT IT STOPS. A runaway or looping CI growing `test_events` without bound. The resource
// is now the queue, so the bound is on the queue: when a Memex's pending rows pass a
// high-water mark, new batches FOR THAT MEMEX get a 429 (which the emitter treats as
// "drop, don't retry"). Other Memexes are untouched (spec-665 ac-15).
//
// THIS MODULE STAYS IMPORT-FREE. The post-deploy smoke imports `EMISSION_GATE_HEADER`
// from here, and the smoke runs with no DATABASE_URL — `smoke-import-safety` fails if this
// file ever reaches db/connection. So the depth lookup is INJECTED (`PendingDepthLookup`);
// the default query lives in `pending-depth.ts` and is wired in the middleware.

/**
 * The marker header naming the gate's effective mode (spec-525 dec-5, ac-20).
 *
 * Lives here, not in the middleware, because the post-deploy smoke needs only the NAME and
 * the middleware reaches db/connection, which throws at module load without DATABASE_URL.
 */
export const EMISSION_GATE_HEADER = "x-memex-emission-gate";

/**
 * Why a shed happened — the vocabulary, as DATA so consumers iterate it rather than name
 * its members (spec-525 ac-26). Since spec-665 dec-4 there is exactly one cause.
 */
export const SHED_CAUSES = ["backlog_mark"] as const;

export type ShedCause = (typeof SHED_CAUSES)[number];

/** A per-cause counter map with every member at zero. */
export function zeroByCause(): Record<ShedCause, number> {
  return Object.fromEntries(SHED_CAUSES.map((cause) => [cause, 0])) as Record<
    ShedCause,
    number
  >;
}

/**
 * What the gate DOES with its decision.
 *
 * `shadow` — the backlog is read and a would-be refusal is logged, and the batch is
 *   accepted anyway. The default, and dec-4's stated fallback while the mark is being set
 *   from shadow readings.
 * `enforcing` — over the mark is a 429 for that Memex.
 */
export type GateMode = "shadow" | "enforcing";

/** Shadow: a wiring mistake under-protects rather than refusing on an unmeasured mark. */
export const DEFAULT_GATE_MODE: GateMode = "shadow";

type Env = Record<string, string | undefined>;

/** Read the mode from the environment. Anything but an exact `enforcing` means shadow. */
export function resolveGateMode(env: Env = process.env): GateMode {
  return env.MEMEX_EMISSION_GATE_MODE === "enforcing" ? "enforcing" : DEFAULT_GATE_MODE;
}

/**
 * The default per-Memex backlog high-water mark, in PENDING ROWS.
 *
 * dec-4 sets the starting point at "roughly 30 minutes of drain". The conservative drain
 * rate assumed here is 50 rows/s for one Memex: the summary apply was measured at 26–49 ms
 * per emission when it ran inline on the request (2026-08-11), i.e. ~20–40/s serially on
 * ONE connection, and the drain worker batches rows per Memex, so 50/s is a floor rather
 * than a hope. 50 rows/s × 1 800 s = 90 000 rows.
 *
 * For scale: prod's peak ingest was ~2 063 POST/min at ~8 emissions per request, about
 * 275 emissions/s across ALL Memexes — so one Memex reaching 90 000 pending rows means it
 * has outrun the drain for many minutes, which is the runaway CI dec-4 names, not a burst.
 *
 * A starting value, to be re-set from the `emission_shed` shadow log (dec-4) via
 * `MEMEX_INGEST_BACKLOG_MARK` — configuration, never a code change.
 */
export const DEFAULT_BACKLOG_MARK = 90_000;

/**
 * Read the mark from the environment. Junk (non-numeric, zero, negative) falls back to the
 * default rather than yielding NaN — a bound whose every comparison is false is no bound.
 */
export function resolveBacklogMark(env: Env = process.env): number {
  const raw = env.MEMEX_INGEST_BACKLOG_MARK;
  if (raw === undefined) return DEFAULT_BACKLOG_MARK;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_BACKLOG_MARK;
}

/**
 * How long one depth reading is reused for a Memex. A few seconds: at most one depth
 * query per Memex per window, however many batches that Memex sends, while a backlog
 * that drains below the mark re-opens the Memex within the same few seconds.
 */
export const DEFAULT_DEPTH_CACHE_MS = 5_000;

/**
 * Backstop on cached Memexes. Entries are keyed on AUTHENTICATED memex ids (the gate runs
 * after the emission key is verified), so the set is bounded by real Memexes — this only
 * stops a future change from making it unbounded.
 */
const MAX_CACHED_MEMEXES = 10_000;

/**
 * The injected seam: how many unapplied rows a Memex has pending.
 *
 * Implementations may cap the count (counting past the mark buys nothing), so the gate
 * treats any value above the mark as "over" without needing it exact.
 */
export type PendingDepthLookup = (memexId: string) => Promise<number>;

export type Admission =
  | { readonly ok: true }
  | { readonly ok: false; readonly cause: ShedCause; readonly depth: number };

/** What a shed (real or shadow) reports to the injected observers. */
export interface ShedReport {
  readonly memexId: string;
  /** EMISSIONS in the refused (or would-be refused) request — the batch's length. */
  readonly events: number;
  readonly cause: ShedCause;
  /** The pending depth that crossed the mark (possibly capped by the lookup). */
  readonly depth: number;
  readonly mode: GateMode;
}

export interface EmissionGateOptions {
  readonly depthOf: PendingDepthLookup;
  readonly mark?: number;
  readonly mode?: GateMode;
  readonly cacheMs?: number;
  /** Clock seam for tests. */
  readonly now?: () => number;
  /** Called on every shed, real AND shadow. Wired to the counter + the JSON shed log. */
  readonly onShed?: (report: ShedReport) => void;
  /** Called when the depth lookup throws — the gate then admits (fail open). */
  readonly onLookupError?: (err: unknown, memexId: string) => void;
}

/** Arrivals and would-sheds on both axes, for the heartbeat (spec-525 t-12/t-14). */
export interface ArrivalCount {
  readonly events: number;
  readonly requests: number;
}

export interface WouldShedCount {
  readonly events: number;
  readonly requests: number;
  readonly eventsByCause: Record<ShedCause, number>;
  readonly requestsByCause: Record<ShedCause, number>;
}

interface CachedDepth {
  readonly at: number;
  /** null = the lookup failed; admitted until the entry expires. */
  readonly depth: number | null;
}

/**
 * Per-Memex backlog admission for one instance's emission ingest.
 */
export class EmissionGate {
  readonly mode: GateMode;
  readonly mark: number;
  readonly #depthOf: PendingDepthLookup;
  readonly #cacheMs: number;
  readonly #now: () => number;
  readonly #onShed?: (report: ShedReport) => void;
  readonly #onLookupError?: (err: unknown, memexId: string) => void;

  readonly #cache = new Map<string, CachedDepth>();
  /** Single-flight: concurrent requests for one Memex share ONE lookup. */
  readonly #inFlight = new Map<string, Promise<number | null>>();

  #arrivalEvents = 0;
  #arrivalRequests = 0;
  #shedEvents = 0;
  #shedRequests = 0;
  #shedEventsByCause = zeroByCause();
  #shedRequestsByCause = zeroByCause();

  constructor(options: EmissionGateOptions) {
    this.#depthOf = options.depthOf;
    this.mark = options.mark ?? resolveBacklogMark();
    this.mode = options.mode ?? resolveGateMode();
    this.#cacheMs = options.cacheMs ?? DEFAULT_DEPTH_CACHE_MS;
    this.#now = options.now ?? Date.now;
    this.#onShed = options.onShed;
    this.#onLookupError = options.onLookupError;
  }

  get arrivals(): ArrivalCount {
    return { events: this.#arrivalEvents, requests: this.#arrivalRequests };
  }

  /** Sheds on both axes — real in enforcing, would-be in shadow. */
  get wouldShed(): WouldShedCount {
    return {
      events: this.#shedEvents,
      requests: this.#shedRequests,
      eventsByCause: { ...this.#shedEventsByCause },
      requestsByCause: { ...this.#shedRequestsByCause },
    };
  }

  /** Memexes with a cached depth reading right now (diagnostics and tests). */
  get cachedMemexes(): number {
    return this.#cache.size;
  }

  /**
   * Decide one request for `memexId`, carrying `events` emissions.
   *
   * Over the mark: enforcing refuses, shadow reports and admits. A lookup failure admits —
   * a brake that cannot read its gauge must not become the outage (the backlog bound is a
   * last resort; isolation already protects pages, dec-4).
   */
  async admit(memexId: string, events = 1): Promise<Admission> {
    this.#arrivalRequests += 1;
    this.#arrivalEvents += events;

    const depth = await this.#depth(memexId);
    if (depth === null || depth <= this.mark) return { ok: true };

    this.#shedRequests += 1;
    this.#shedEvents += events;
    this.#shedRequestsByCause.backlog_mark += 1;
    this.#shedEventsByCause.backlog_mark += events;
    this.#report({ memexId, events, cause: "backlog_mark", depth, mode: this.mode });

    if (this.mode === "shadow") return { ok: true };
    return { ok: false, cause: "backlog_mark", depth };
  }

  async #depth(memexId: string): Promise<number | null> {
    const now = this.#now();
    const hit = this.#cache.get(memexId);
    if (hit && now - hit.at < this.#cacheMs) return hit.depth;

    const pending = this.#inFlight.get(memexId);
    if (pending) return pending;

    const lookup = this.#depthOf(memexId)
      .then(
        (depth) => depth as number | null,
        (err) => {
          try {
            this.#onLookupError?.(err, memexId);
          } catch {
            // Telemetry must never break admission.
          }
          return null;
        },
      )
      .then((depth) => {
        this.#store(memexId, { at: this.#now(), depth });
        return depth;
      })
      .finally(() => {
        this.#inFlight.delete(memexId);
      });
    this.#inFlight.set(memexId, lookup);
    return lookup;
  }

  #store(memexId: string, entry: CachedDepth): void {
    this.#cache.delete(memexId);
    if (this.#cache.size >= MAX_CACHED_MEMEXES) {
      // Drop expired entries first; if none, the oldest (Map keeps insertion order).
      const now = this.#now();
      for (const [id, e] of this.#cache) {
        if (now - e.at >= this.#cacheMs) this.#cache.delete(id);
      }
      if (this.#cache.size >= MAX_CACHED_MEMEXES) {
        const oldest = this.#cache.keys().next().value;
        if (oldest !== undefined) this.#cache.delete(oldest);
      }
    }
    this.#cache.set(memexId, entry);
  }

  #report(report: ShedReport): void {
    if (!this.#onShed) return;
    try {
      this.#onShed(report);
    } catch {
      // A counter that throws would turn every shed into a 500.
    }
  }
}
