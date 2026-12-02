// spec-665 t-3 — the DEFAULT pending-depth lookup behind the admission gate's seam.
//
// DEPENDS ON THE accept-and-queue SCHEMA. `test_events.summary_pending` (true until the
// drain worker has applied the row) and its partial index on pending rows per memex land
// in a sibling task of spec-665. Until that column exists this query errors, and the gate
// fails OPEN on a lookup error (logged), so ingest is never refused by its absence. When
// the queue work exports its own cheap per-Memex depth function, wire THAT into
// `emissionGate()` in middleware/emission-admission.ts in place of this one.
//
// BOUNDED: it counts at most `cap` rows through a LIMIT subquery, so a Memex with a
// million-row backlog costs the same index walk as one sitting just over the mark —
// counting past the mark buys the gate nothing (std-39).

import { sql } from "drizzle-orm";
import { db, runWithMemexId } from "../../db/connection.js";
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
  return (memexId) =>
    runWithMemexId(memexId, async () => {
      const rows = (await db.execute(sql`
        SELECT count(*)::int AS n FROM (
          SELECT 1 FROM test_events
          WHERE memex_id = ${memexId} AND summary_pending
          LIMIT ${cap}
        ) pending
      `)) as unknown as Array<{ n: number }>;
      return Number(rows[0]?.n ?? 0);
    });
}
