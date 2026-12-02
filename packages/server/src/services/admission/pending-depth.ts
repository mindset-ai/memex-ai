// spec-665 t-3 — the DEFAULT pending-depth lookup behind the admission gate's seam.
//
// It delegates to the drain worker's own `getPendingDepth` (services/test-event-drain.ts),
// so the gate and the worker read the queue through one query on the partial index
// `test_events_summary_pending_idx`. The gate still fails OPEN on a lookup error (logged).
//
// BOUNDED: it counts at most `cap` rows, so a Memex with a million-row backlog costs the
// same index walk as one sitting just over the mark — counting past the mark buys the
// gate nothing (std-39).

import { runWithMemexId } from "../../db/connection.js";
import { getPendingDepth } from "../test-event-drain.js";
import type { PendingDepthLookup } from "./emission-gate.js";

/**
 * Build the default lookup, counting up to `mark + 1` pending rows — enough to tell
 * "over the mark" from "at or under it", and no more.
 *
 * Runs inside `runWithMemexId` so the tenant RLS context matches the Memex counted
 * (std-36); the `memex_id` predicate is still explicit so the partial index is usable.
 */
export function boundedPendingDepth(mark: number): PendingDepthLookup {
  const cap = mark + 1;
  return (memexId) => runWithMemexId(memexId, () => getPendingDepth(memexId, { cap }));
}
