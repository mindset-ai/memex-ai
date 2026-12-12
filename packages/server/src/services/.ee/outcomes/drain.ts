// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-2 — the drain that counts accepted Outcome events (dec-3, dec-6, ac-6, ac-12,
// ac-16), on the pattern of services/test-event-drain.ts: Postgres is the queue
// (outcome_events.count_pending, on its partial index), a chunk is claimed FOR UPDATE SKIP
// LOCKED under a per-Memex transaction advisory lock, and the claim, the counts and the
// flag clear commit together, so a crash loses nothing and nothing is counted twice.
//
// WHAT ONE CHUNK DOES, for one Memex, in one transaction (0225's header has the design):
//   1. outcome_subject_days ← (behaviour, UTC day of occurred_at, subject), ON CONFLICT DO
//      NOTHING: one row per subject per day however many events it sent.
//   2. outcome_daily_counts ← for each (behaviour, day) the chunk touched: distinct_subjects
//      RECOUNTED from outcome_subject_days, event_count added to, last_received_at moved on.
//   3. outcome_window_counts ← for each behaviour the chunk touched that still has a
//      measure: the window ending TODAY (UTC) with its current length, recounted from
//      outcome_subject_days. A window that ended before today is never written again: it
//      is frozen as it was last worked out.
//   4. count_pending ← false on the claimed rows.
// The raw rows are never read again after this, so dropping their partition 90 days on
// cannot change any stored number (ac-6, ac-12).
//
// WHERE IT RUNS. In the same process as the test-result drain: only where
// MEMEX_INGEST_WORKER=1 (memex-ingest, local dev, e2e). memex-api serves the route and
// writes the queue; the worker counts it. Memexes with work are found through
// outcome_events_backlog(), the one cross-Memex read (it returns ids and pending counts,
// nothing else); each Memex is then drained inside its own RLS context [per std-36].

import { sql } from "drizzle-orm";
import { db, runWithMemexId } from "../../../db/connection.js";
import { mutate } from "../../mutate.js";

/** Events counted per Memex per round. */
export const OUTCOME_DRAIN_CHUNK_SIZE = 500;
/** First key of the two-int advisory lock: this Spec's number. */
const ADVISORY_NAMESPACE = 692;
/** Memexes visited per round, oldest backlog first. */
const MEMEXES_PER_ROUND = 100;
const DEFAULT_IDLE_MS = 1_000;

type PendingEvent = {
  id: string;
  received_at: string;
  behaviour_id: string;
  subject: string;
  day: string;
};

const uuidList = (ids: readonly string[]) => sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);

/**
 * Count one chunk of one Memex's pending events. Returns how many were counted; 0 when
 * there were none or another worker holds the Memex.
 */
export async function drainOutcomeMemexChunk(
  memexId: string,
  opts: { chunkSize?: number } = {},
): Promise<number> {
  const chunkSize = opts.chunkSize ?? OUTCOME_DRAIN_CHUNK_SIZE;
  return runWithMemexId(memexId, () =>
    mutate(
      { channel: "server" },
      [],
      () =>
        db.transaction(async (tx) => {
          const [lock] = await tx.execute<{ locked: boolean }>(
            sql`SELECT pg_try_advisory_xact_lock(${ADVISORY_NAMESPACE}::int, hashtext(${memexId}::text)) AS locked`,
          );
          if (lock?.locked !== true) return 0;

          const rows = (await tx.execute<PendingEvent>(sql`
            SELECT id, received_at::text AS received_at, behaviour_id, subject,
                   to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day
            FROM outcome_events
            WHERE count_pending AND memex_id = ${memexId}::uuid
            ORDER BY received_at
            LIMIT ${chunkSize}
            FOR UPDATE SKIP LOCKED
          `)) as unknown as PendingEvent[];
          if (rows.length === 0) return 0;

          // A behaviour deleted since its events were accepted (its Outcome was deleted)
          // has nothing left to count against; its events are cleared, not counted.
          const behaviourIds = [...new Set(rows.map((r) => r.behaviour_id))];
          const live = new Set(
            ((await tx.execute<{ id: string }>(sql`
              SELECT id FROM milestone_acs
              WHERE memex_id = ${memexId}::uuid AND id IN (${uuidList(behaviourIds)})
            `)) as unknown as Array<{ id: string }>).map((r) => r.id),
          );
          const counted = rows.filter((r) => live.has(r.behaviour_id));

          if (counted.length > 0) {
            // 1. One row per subject per behaviour per day.
            const subjectDays = new Map<string, PendingEvent>();
            for (const r of counted) subjectDays.set(`${r.behaviour_id}|${r.day}|${r.subject}`, r);
            await tx.execute(sql`
              INSERT INTO outcome_subject_days (memex_id, behaviour_id, day, subject)
              VALUES ${sql.join(
                [...subjectDays.values()].map(
                  (r) => sql`(${memexId}::uuid, ${r.behaviour_id}::uuid, ${r.day}::date, ${r.subject})`,
                ),
                sql`, `,
              )}
              ON CONFLICT DO NOTHING
            `);

            // 2. The days this chunk touched, recounted.
            const days = new Map<string, { behaviourId: string; day: string; events: number; lastReceived: string }>();
            for (const r of counted) {
              const k = `${r.behaviour_id}|${r.day}`;
              const d = days.get(k);
              if (d) {
                d.events += 1;
                if (r.received_at > d.lastReceived) d.lastReceived = r.received_at;
              } else days.set(k, { behaviourId: r.behaviour_id, day: r.day, events: 1, lastReceived: r.received_at });
            }
            // Update the days already stored, then add the new ones. Two statements and not one
            // upsert: the CHECK (event_count >= distinct_subjects) is applied to the row an
            // INSERT proposes before ON CONFLICT is consulted, and that row would carry this
            // chunk's events against the day's whole distinct count. The per-Memex advisory
            // lock above means no other drain can add the same day in between.
            const dayValues = sql.join(
              [...days.values()].map(
                (d) => sql`(${d.behaviourId}::uuid, ${d.day}::date, ${d.events}::int, ${d.lastReceived}::timestamptz)`,
              ),
              sql`, `,
            );
            const recount = sql`(SELECT count(*)::int FROM outcome_subject_days s
                      WHERE s.memex_id = ${memexId}::uuid AND s.behaviour_id = v.behaviour_id AND s.day = v.day)`;
            await tx.execute(sql`
              UPDATE outcome_daily_counts c SET
                distinct_subjects = ${recount},
                event_count = c.event_count + v.events,
                last_received_at = greatest(c.last_received_at, v.last_received),
                updated_at = now()
              FROM (VALUES ${dayValues}) AS v(behaviour_id, day, events, last_received)
              WHERE c.memex_id = ${memexId}::uuid AND c.behaviour_id = v.behaviour_id AND c.day = v.day
            `);
            await tx.execute(sql`
              INSERT INTO outcome_daily_counts
                (memex_id, behaviour_id, day, distinct_subjects, event_count, last_received_at)
              SELECT ${memexId}::uuid, v.behaviour_id, v.day, ${recount}, v.events, v.last_received
              FROM (VALUES ${dayValues}) AS v(behaviour_id, day, events, last_received)
              WHERE NOT EXISTS (
                SELECT 1 FROM outcome_daily_counts c
                WHERE c.memex_id = ${memexId}::uuid AND c.behaviour_id = v.behaviour_id AND c.day = v.day
              )
            `);

            // 3. Today's window for each behaviour touched that still has a measure.
            const touched = [...new Set(counted.map((r) => r.behaviour_id))];
            await tx.execute(sql`
              INSERT INTO outcome_window_counts
                (memex_id, behaviour_id, window_end_day, window_days, distinct_subjects, computed_at)
              SELECT a.memex_id, a.id, t.today, a.measure_window_days,
                     (SELECT count(DISTINCT s.subject)::int FROM outcome_subject_days s
                      WHERE s.memex_id = a.memex_id AND s.behaviour_id = a.id
                        AND s.day BETWEEN t.today - (a.measure_window_days - 1) AND t.today),
                     now()
              FROM milestone_acs a
              CROSS JOIN (SELECT (now() AT TIME ZONE 'UTC')::date AS today) t
              WHERE a.memex_id = ${memexId}::uuid
                AND a.id IN (${uuidList(touched)})
                AND a.measure_window_days IS NOT NULL
              ON CONFLICT (memex_id, behaviour_id, window_end_day, window_days) DO UPDATE SET
                distinct_subjects = excluded.distinct_subjects,
                computed_at = excluded.computed_at
            `);
          }

          // 4. Counted. The received_at range lets Postgres prune to the partitions involved.
          const received = rows.map((r) => r.received_at).sort();
          await tx.execute(sql`
            UPDATE outcome_events SET count_pending = false
            WHERE memex_id = ${memexId}::uuid
              AND received_at BETWEEN ${received[0]}::timestamptz AND ${received[received.length - 1]}::timestamptz
              AND id IN (${uuidList(rows.map((r) => r.id))})
              AND count_pending
          `);
          return rows.length;
        }),
      { silent: true },
    ),
  );
}

/** The Memexes with events waiting to be counted, oldest backlog first. */
export async function listOutcomePendingMemexes(max = MEMEXES_PER_ROUND): Promise<string[]> {
  const rows = (await db.execute<{ memex_id: string }>(
    sql`SELECT memex_id FROM outcome_events_backlog(${max}::int)`,
  )) as unknown as Array<{ memex_id: string }>;
  return rows.map((r) => r.memex_id);
}

/** One round: one chunk for every Memex with work. Returns how many events were counted. */
export async function runOutcomeDrainRound(opts: { chunkSize?: number } = {}): Promise<number> {
  let counted = 0;
  for (const memexId of await listOutcomePendingMemexes()) {
    counted += await drainOutcomeMemexChunk(memexId, opts);
  }
  return counted;
}

/**
 * Drain until nothing is pending (or `maxRounds`): the worker's rounds without the sleep,
 * for tests, scripts and anything that must see counts now.
 */
export async function drainAllOutcomePending(opts: { maxRounds?: number; chunkSize?: number } = {}): Promise<number> {
  let total = 0;
  for (let i = 0; i < (opts.maxRounds ?? 1_000); i++) {
    const n = await runOutcomeDrainRound(opts);
    if (n === 0) break;
    total += n;
  }
  return total;
}

export interface OutcomeDrainHandle {
  stop(): Promise<void>;
}

let wake: (() => void) | null = null;

/** Cut the drain's idle sleep short; the accept path calls it after a write. */
export function nudgeOutcomeDrain(): void {
  wake?.();
}

/**
 * Start the drain loop: rounds back to back while there is work, then sleep `idleMs` or
 * until nudged. One lane: it holds at most one pooled connection at a time.
 */
export function startOutcomeDrain(opts: { idleMs?: number } = {}): OutcomeDrainHandle {
  const idleMs = opts.idleMs ?? DEFAULT_IDLE_MS;
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const done = () => {
        if (timer) clearTimeout(timer);
        timer = null;
        wake = null;
        resolve();
      };
      wake = done;
      timer = setTimeout(done, ms);
      timer.unref?.();
    });

  const loop = (async () => {
    console.log(JSON.stringify({ event: "outcome_drain_started" }));
    while (!stopped) {
      let counted = 0;
      try {
        counted = await runOutcomeDrainRound();
      } catch (err) {
        console.error("[outcome-drain] round failed — retrying after the idle interval:", err);
      }
      if (!stopped && counted === 0) await sleep(idleMs);
    }
  })();

  return {
    async stop() {
      stopped = true;
      wake?.();
      await loop;
    },
  };
}
