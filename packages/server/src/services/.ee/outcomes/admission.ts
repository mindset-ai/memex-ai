// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-2 — admission for /api/outcome-events: a per-Memex brake on the backlog of
// events accepted but not yet counted (capacity (d) in t-2).
//
// ITS OWN GATE, ITS OWN QUEUE. This is a second instance of the admission gate in
// services/admission/emission-gate.ts, given a depth lookup over outcome_events instead of
// test_events. It shares no state with the test-result gate: its own cache, its own
// counters, its own mark. A flood of Outcome events can therefore never raise the depth the
// test-result route is judged by, nor the reverse (ac-21).
//
// THE DEPTH. One Memex's pending rows, counted on the partial queue index
// outcome_events_count_pending_idx and capped at mark + 1 (counting past the mark buys
// nothing [per std-39]), inside that Memex's RLS context. The cross-Memex function
// outcome_events_backlog() is the drain's view and is not used here: it ranks up to 1,000
// Memexes per call, which is the wrong cost for a question about one.
//
// ENFORCING FROM THE START. The test-result gate defaults to shadow because it was added
// in front of traffic whose shape was already set; this route is new, so its mark is a
// rule from day one. Over the mark a call is refused as `backlog_full` (429), and recorded.

import { sql } from "drizzle-orm";
import { db, runWithMemexId } from "../../../db/connection.js";
import { EmissionGate, type ShedReport } from "../../admission/emission-gate.js";

/**
 * The default per-Memex backlog mark, in pending events. The drain counts a chunk of 500
 * in a handful of statements, so 50,000 is many minutes of drain: reaching it means a
 * sender has outrun the drain for a long time, not a burst. Configuration through
 * MEMEX_OUTCOME_EVENTS_BACKLOG_MARK, never a code change.
 */
export const DEFAULT_OUTCOME_BACKLOG_MARK = 50_000;

export function resolveOutcomeBacklogMark(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.MEMEX_OUTCOME_EVENTS_BACKLOG_MARK;
  if (raw === undefined || raw === "") return DEFAULT_OUTCOME_BACKLOG_MARK;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_OUTCOME_BACKLOG_MARK;
}

/** One Memex's pending Outcome events, counting at most `cap`. Call inside its RLS context. */
export async function getOutcomePendingDepth(memexId: string, opts: { cap?: number } = {}): Promise<number> {
  const limit = opts.cap !== undefined ? sql`LIMIT ${opts.cap}` : sql``;
  const rows = await db.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM (
      SELECT 1 FROM outcome_events
      WHERE count_pending AND memex_id = ${memexId}::uuid
      ${limit}
    ) pending
  `);
  return Number(rows[0]?.n ?? 0);
}

let gate: EmissionGate | null = null;

/** The gate /api/outcome-events uses, built on first use. */
export function outcomeEventsGate(): EmissionGate {
  if (!gate) {
    const mark = resolveOutcomeBacklogMark();
    gate = new EmissionGate({
      mark,
      mode: "enforcing",
      depthOf: (memexId) => runWithMemexId(memexId, () => getOutcomePendingDepth(memexId, { cap: mark + 1 })),
      onShed: (report: ShedReport) => {
        console.warn(
          JSON.stringify({
            severity: "WARNING",
            event: "outcome_events_shed",
            memex_id: report.memexId,
            events: report.events,
            depth: report.depth,
            mark,
          }),
        );
      },
      onLookupError: (err, memexId) => {
        // Fail open, never silently (std-50 / std-53): the original error object.
        console.error("[outcome-events] pending-depth lookup failed; admitting", { memexId, err });
      },
    });
  }
  return gate;
}

/** Swap the gate, or reset it to the environment-derived default with `null`. Test seam. */
export function __setOutcomeEventsGateForTest(next: EmissionGate | null): void {
  gate = next;
}
