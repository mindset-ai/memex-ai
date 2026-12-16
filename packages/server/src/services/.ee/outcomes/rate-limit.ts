// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-2 — the per-Memex limit on accepted Outcome events per minute (capacity (b)
// in t-2: events here may outnumber test results by orders of magnitude). A fixed
// one-minute window per Memex, counted in this process.
//
// PER INSTANCE, deliberately. The count lives in memory, so N serving instances admit up
// to N × OUTCOME_EVENTS_MAX_ACCEPTED_PER_MINUTE between them. That is the bound this unit
// needs: it caps what one runaway sender can push through one instance, at zero database
// cost per call, and the backlog gate (admission.ts) is the shared bound behind it. A
// shared counter is later work if one instance's share is ever not enough.
//
// Quota is taken before the write and the unused part handed back after it, so a
// duplicate (already counted) does not use any.

import { OUTCOME_EVENTS_MAX_ACCEPTED_PER_MINUTE } from "@memex/shared";

const WINDOW_MS = 60_000;
/** A backstop on remembered Memexes; entries are keyed on authenticated Memex ids only. */
const MAX_MEMEXES = 10_000;

interface Window {
  start: number;
  used: number;
}

export class OutcomeRateLimiter {
  readonly limit: number;
  readonly #now: () => number;
  readonly #windows = new Map<string, Window>();

  constructor(opts: { limit?: number; now?: () => number } = {}) {
    this.limit = opts.limit ?? OUTCOME_EVENTS_MAX_ACCEPTED_PER_MINUTE;
    this.#now = opts.now ?? Date.now;
  }

  #window(memexId: string): Window {
    const now = this.#now();
    const start = now - (now % WINDOW_MS);
    let w = this.#windows.get(memexId);
    if (!w || w.start !== start) {
      if (!w && this.#windows.size >= MAX_MEMEXES) {
        for (const [id, e] of this.#windows) if (e.start !== start) this.#windows.delete(id);
        if (this.#windows.size >= MAX_MEMEXES) {
          const oldest = this.#windows.keys().next().value;
          if (oldest !== undefined) this.#windows.delete(oldest);
        }
      }
      w = { start, used: 0 };
      this.#windows.set(memexId, w);
    }
    return w;
  }

  /** How many more events this Memex may have accepted in the current minute. */
  remaining(memexId: string): number {
    return Math.max(0, this.limit - this.#window(memexId).used);
  }

  /** Take up to `wanted` from this minute's quota; returns how many were granted. */
  take(memexId: string, wanted: number): number {
    const w = this.#window(memexId);
    const granted = Math.max(0, Math.min(wanted, this.limit - w.used));
    w.used += granted;
    return granted;
  }

  /** Hand back quota taken but not used (to the current minute; a call spanning a minute boundary may hand back to the next one, which only errs towards admitting). */
  giveBack(memexId: string, n: number): void {
    if (n <= 0) return;
    const w = this.#window(memexId);
    w.used = Math.max(0, w.used - n);
  }
}

let limiter = new OutcomeRateLimiter();

/** The process-wide limiter the route uses. */
export function outcomeRateLimiter(): OutcomeRateLimiter {
  return limiter;
}

/** Swap the limiter, or reset it with `null`. Test seam. */
export function __setOutcomeRateLimiterForTest(next: OutcomeRateLimiter | null): void {
  limiter = next ?? new OutcomeRateLimiter();
}
