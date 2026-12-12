// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-2 — reading the stored counts back: the functions the agent's view and the
// hidden page's read (t-4) call, typed against the shared OutcomePageRead shapes.
// t-4 (ac-22) adds the number of accepted events beside each count of people, in the window
// and per day, from outcome_daily_counts.event_count (each event id is counted once there).
//
// NONE OF THESE READ RAW EVENTS. The count for the window ending today is worked out from
// outcome_subject_days (a window is at most 90 days and that table keeps 181), the daily
// series and the last event time come from outcome_daily_counts (kept for good), so no
// number here moves when a raw partition is dropped (ac-6). Every read is for named
// behaviours of one Memex, by primary-key prefix, inside the Memex's RLS context.
//
// MEMBERS ONLY (dec-2). These functions do not check who is asking: the caller (t-4's REST
// read and `get` view) must have established that the caller passes canWriteMemex first.

import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import {
  OUTCOME_PAGE_RECENT_REFUSALS_MAX,
  OUTCOME_PAGE_SERIES_MAX_DAYS,
  type OutcomeDailyPoint,
  type OutcomePageBehaviour,
  type OutcomePageRead,
} from "@memex/shared";
import { db, runWithMemexId } from "../../../db/connection.js";
import { milestoneAcs } from "../../../db/schema.js";
import { readRecentRefusals, readRefusalsLast24h } from "./refusals.js";

const DAY_MS = 86_400_000;

/** `YYYY-MM-DD` of the UTC day `at` falls in. */
export function utcDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

const uuidList = (ids: readonly string[]) => sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);

/** A behaviour to count: its id and its window in days. */
export interface BehaviourWindow {
  behaviourId: string;
  windowDays: number;
}

export interface BehaviourCount {
  /** Distinct subjects in the window ending today; null if no event has ever been counted. */
  count: number | null;
  /** Accepted events in the same window; null exactly when `count` is. */
  eventCount: number | null;
  /** When the latest counted event was received (ISO-8601), or null. */
  lastEventAt: string | null;
}

/**
 * For each behaviour: its count of distinct subjects in the window of `windowDays` days
 * ending today (UTC), and when its latest event arrived. A behaviour no event has ever
 * been counted for has count null, never 0, so a page cannot show a zero as a result.
 */
export async function readBehaviourCounts(
  memexId: string,
  behaviours: readonly BehaviourWindow[],
  opts: { now?: Date } = {},
): Promise<Map<string, BehaviourCount>> {
  const out = new Map<string, BehaviourCount>();
  if (behaviours.length === 0) return out;
  const today = utcDay(opts.now ?? new Date());
  return runWithMemexId(memexId, async () => {
    const rows = (await db.execute<{ behaviour_id: string; count: number; event_count: number; last_received_at: string | null; ever: boolean }>(sql`
      SELECT v.behaviour_id,
             (SELECT count(DISTINCT s.subject)::int FROM outcome_subject_days s
              WHERE s.memex_id = ${memexId}::uuid AND s.behaviour_id = v.behaviour_id
                AND s.day BETWEEN ${today}::date - (v.window_days - 1) AND ${today}::date) AS count,
             (SELECT coalesce(sum(c.event_count), 0)::int FROM outcome_daily_counts c
              WHERE c.memex_id = ${memexId}::uuid AND c.behaviour_id = v.behaviour_id
                AND c.day BETWEEN ${today}::date - (v.window_days - 1) AND ${today}::date) AS event_count,
             d.last_received_at,
             d.last_received_at IS NOT NULL AS ever
      FROM (VALUES ${sql.join(
        behaviours.map((b) => sql`(${b.behaviourId}::uuid, ${b.windowDays}::int)`),
        sql`, `,
      )}) AS v(behaviour_id, window_days)
      LEFT JOIN LATERAL (
        SELECT max(c.last_received_at) AS last_received_at FROM outcome_daily_counts c
        WHERE c.memex_id = ${memexId}::uuid AND c.behaviour_id = v.behaviour_id
      ) d ON true
    `)) as unknown as Array<{ behaviour_id: string; count: number; event_count: number; last_received_at: string | Date | null; ever: boolean }>;
    for (const r of rows) {
      out.set(r.behaviour_id, {
        count: r.ever ? Number(r.count) : null,
        eventCount: r.ever ? Number(r.event_count) : null,
        lastEventAt: r.last_received_at === null ? null : new Date(r.last_received_at).toISOString(),
      });
    }
    return out;
  });
}

/**
 * Each behaviour's distinct subjects and accepted events per UTC day for the `days` days
 * ending today, oldest first, every day present (a day with nothing stored is a point with
 * 0 and 0). `days` is
 * clamped to 1..OUTCOME_PAGE_SERIES_MAX_DAYS.
 */
export async function readDailySeries(
  memexId: string,
  behaviourIds: readonly string[],
  opts: { days?: number; now?: Date } = {},
): Promise<Map<string, OutcomeDailyPoint[]>> {
  const days = Math.min(Math.max(Math.floor(opts.days ?? OUTCOME_PAGE_SERIES_MAX_DAYS), 1), OUTCOME_PAGE_SERIES_MAX_DAYS);
  const now = opts.now ?? new Date();
  const todayMs = Date.parse(`${utcDay(now)}T00:00:00Z`);
  const dayList = Array.from({ length: days }, (_, i) => utcDay(new Date(todayMs - (days - 1 - i) * DAY_MS)));
  const out = new Map<string, OutcomeDailyPoint[]>();
  if (behaviourIds.length === 0) return out;
  const stored = await runWithMemexId(memexId, async () =>
    (await db.execute<{ behaviour_id: string; day: string; n: number; e: number }>(sql`
      SELECT behaviour_id, to_char(day, 'YYYY-MM-DD') AS day, distinct_subjects AS n, event_count AS e
      FROM outcome_daily_counts
      WHERE memex_id = ${memexId}::uuid AND behaviour_id IN (${uuidList(behaviourIds)})
        AND day BETWEEN ${dayList[0]}::date AND ${dayList[dayList.length - 1]}::date
    `)) as unknown as Array<{ behaviour_id: string; day: string; n: number; e: number }>,
  );
  const byKey = new Map(stored.map((r) => [`${r.behaviour_id}|${r.day}`, { n: Number(r.n), e: Number(r.e) }]));
  for (const id of behaviourIds) {
    out.set(
      id,
      dayList.map((day) => {
        const hit = byKey.get(`${id}|${day}`);
        return { day, count: hit?.n ?? 0, eventCount: hit?.e ?? 0 };
      }),
    );
  }
  return out;
}

/** When the latest event for any of these behaviours was received (ISO-8601), or null. */
export async function readLastEventAt(memexId: string, behaviourIds: readonly string[]): Promise<string | null> {
  if (behaviourIds.length === 0) return null;
  return runWithMemexId(memexId, async () => {
    const [row] = (await db.execute<{ at: string | Date | null }>(sql`
      SELECT max(last_received_at) AS at FROM outcome_daily_counts
      WHERE memex_id = ${memexId}::uuid AND behaviour_id IN (${uuidList(behaviourIds)})
    `)) as unknown as Array<{ at: string | Date | null }>;
    return row?.at ? new Date(row.at).toISOString() : null;
  });
}

/**
 * One Outcome's measured behaviours as the page and the agent's view show them: active
 * criteria with a measure, in criterion order, each with its count, target, window, daily
 * series and last event time. `outcomeId` is the Outcome's document id
 * (milestones.document_id).
 */
export async function readMeasuredBehaviours(
  memexId: string,
  outcomeId: string,
  opts: { now?: Date; seriesDays?: number } = {},
): Promise<OutcomePageBehaviour[]> {
  const rows = await runWithMemexId(memexId, async () =>
    db
      .select({
        id: milestoneAcs.id,
        seq: milestoneAcs.seq,
        statement: milestoneAcs.statement,
        eventKey: milestoneAcs.measureEventKey,
        target: milestoneAcs.measureTarget,
        windowDays: milestoneAcs.measureWindowDays,
      })
      .from(milestoneAcs)
      .where(
        and(
          eq(milestoneAcs.memexId, memexId),
          eq(milestoneAcs.milestoneId, outcomeId),
          eq(milestoneAcs.status, "active"),
          isNotNull(milestoneAcs.measureEventKey),
        ),
      )
      .orderBy(asc(milestoneAcs.seq)),
  );
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const [counts, series] = await Promise.all([
    readBehaviourCounts(
      memexId,
      rows.map((r) => ({ behaviourId: r.id, windowDays: r.windowDays as number })),
      opts,
    ),
    readDailySeries(memexId, ids, { days: opts.seriesDays, now: opts.now }),
  ]);
  return rows.map((r) => ({
    handle: `ac-${r.seq}`,
    seq: r.seq,
    statement: r.statement,
    eventKey: r.eventKey as string,
    target: r.target as number,
    windowDays: r.windowDays as number,
    count: counts.get(r.id)?.count ?? null,
    eventCount: counts.get(r.id)?.eventCount ?? null,
    // The line covers the behaviour's own window, the one the page names beside it.
    dailySeries: (series.get(r.id) ?? []).slice(-(r.windowDays as number)),
    lastEventAt: counts.get(r.id)?.lastEventAt ?? null,
  }));
}

/**
 * The health line for an Outcome's behaviours: the latest event time across them, the
 * events refused for the Memex in the last 24 hours, and the Memex's latest refusal entries.
 */
export async function readOutcomeHealth(
  memexId: string,
  behaviours: readonly Pick<OutcomePageBehaviour, "eventKey" | "lastEventAt">[],
  opts: { now?: Date; recentRefusals?: number } = {},
): Promise<OutcomePageRead["health"]> {
  const lastEventAt = behaviours.reduce<string | null>(
    (latest, b) => (b.lastEventAt !== null && (latest === null || b.lastEventAt > latest) ? b.lastEventAt : latest),
    null,
  );
  const [refusalsLast24h, recentRefusals] = await Promise.all([
    readRefusalsLast24h(memexId, opts),
    // Every refusal for the Memex, not only these event keys: the refusal most worth
    // seeing is often an event key no measure uses (a typo at the sender).
    readRecentRefusals(memexId, { limit: opts.recentRefusals ?? OUTCOME_PAGE_RECENT_REFUSALS_MAX }),
  ]);
  return { lastEventAt, refusalsLast24h, recentRefusals };
}
