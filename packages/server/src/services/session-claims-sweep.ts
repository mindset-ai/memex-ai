// spec-510 issue-5 / t-17: retention sweep for `agent_session_claims`.
//
// One row per agent session (migration 0152), and nothing deleted them: rows
// accrued at the session rate — ~150k a year at the spec-472 volume — with no
// natural expiry. Unlike `rate_limit_counters`, a claim row is meaningful exactly
// as long as its session might still be alive, and nothing says when that stops.
// So we age rows out on idleness.
//
// THE HORIZON IS A CORRECTNESS CHOICE. Deleting a LIVE session's row re-grants
// every claim it held: the agent is re-sent guidance it already has, once. That
// is benign — it is what a brand-new session receives — but it should be rare,
// so the horizon is days, far past the handoff's 30-minute idle backstop. At
// ~420 sessions/day, 7 days bounds the table near ~3,000 rows.
//
// NO INDEX ON `updated_at`, deliberately — 0153 removed it and this sweep does
// not bring it back. Every claim statement writes `updated_at = now()`, so an
// index on it makes HOT updates impossible (measured: 0% HOT with it, 87% on
// prod without it). Bounded by this sweep, the table stays small enough that an
// hourly sequential scan is cheaper than paying index maintenance on every one
// of the ~10k claim writes a day. Revisit only if the table stops being small.
//
// Shape mirrors services/activity-log-sweep.ts: raw SQL so the cutoff is
// computed in-DB (instances agree regardless of clock skew), a capped
// `ctid IN (… LIMIT n)` batch so one pass cannot hold locks on a backlog, and a
// plain `number` return — the table is not a bus ChangeEntity and nothing
// subscribes to its deletes, so there is no mutate() key to use [per std-8].

import { sql } from "drizzle-orm";
import { db } from "../db/connection.js";

/** Rows untouched for longer than this are deleted (spec-510 issue-5). */
export const CLAIMS_IDLE_HORIZON_DAYS = 7;

const SWEEP_BATCH_LIMIT = 10_000;

/**
 * Deletes claim rows idle past the horizon, at most `limit` per call. Returns the
 * number deleted. Idempotent and safe across instances: two concurrent passes
 * serialise on row locks and no row is counted twice.
 */
export async function sweepSessionClaims(
  idleDays: number = CLAIMS_IDLE_HORIZON_DAYS,
  limit: number = SWEEP_BATCH_LIMIT,
): Promise<number> {
  const deleted = (await db.execute(sql`
    DELETE FROM agent_session_claims
     WHERE ctid IN (
       SELECT ctid FROM agent_session_claims
        WHERE updated_at < now() - (${idleDays} * INTERVAL '1 day')
        LIMIT ${limit}
     )
    RETURNING 1
  `)) as unknown as unknown[];
  return deleted.length;
}

const ONE_HOUR_MS = 60 * 60 * 1000;

/**
 * Hourly, in-process, `.unref()`'d by the caller — the activity-log-sweep pattern.
 * Best-effort on scale-to-zero Cloud Run (a recycled instance skips a tick), which
 * is acceptable for housekeeping: the next tick catches up, and a late sweep costs
 * only a few extra rows.
 */
export function startSessionClaimsSweep(): NodeJS.Timeout {
  return setInterval(async () => {
    try {
      const deleted = await sweepSessionClaims();
      if (deleted > 0) {
        console.log(
          `[session-claims-sweep] deleted ${deleted} row(s) idle > ${CLAIMS_IDLE_HORIZON_DAYS}d`,
        );
      }
    } catch (err) {
      // The error OBJECT, never a message [per std-14] — a failing sweep is the
      // only signal that the table has started growing again.
      console.error("[session-claims-sweep] failed:", err);
    }
  }, ONE_HOUR_MS);
}
