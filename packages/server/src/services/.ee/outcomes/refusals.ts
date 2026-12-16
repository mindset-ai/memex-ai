// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-2 — refused Outcome events, recorded and read back (ac-3, ac-15, ac-21).
//
// AS AN AGGREGATE, never a row per event (capacity (c) in t-2). One row per Memex, UTC
// hour, sending key prefix, reason and event key, holding how many events it covers, when
// the first and last arrived, and one sample detail. A request writes ONE statement however
// many events it refused: the refusals are folded into buckets in memory first, then
// upserted together. The sender controls one dimension, the event key, so a Memex may open
// at most OUTCOME_REFUSAL_BUCKETS_PER_HOUR_MAX buckets in an hour; past that, a refusal is
// counted against the bucket with no event key, and made-up event names cannot grow the
// table.
//
// A refusal is recorded only once the key is known (so never `unknown_key` or
// `wrong_key_kind`: there is no Memex to file it under that the caller has proved).
//
// Recording never fails the response it explains (std-53): a failed write is logged with
// the original error and the sender still gets its refusal.

import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import {
  OUTCOME_EVENT_REFUSAL_DETAIL_MAX,
  OUTCOME_PAGE_RECENT_REFUSALS_MAX,
  OUTCOME_REFUSAL_BUCKETS_PER_HOUR_MAX,
  type OutcomeEventRefusalReason,
  type OutcomeEventRefusalView,
} from "@memex/shared";
import { db, runWithMemexId } from "../../../db/connection.js";
import { outcomeEventRefusals } from "../../../db/.ee/outcomes/schema.js";
import { mutate } from "../../mutate.js";

/** One refusal, or several alike, to record. `eventKey` null for a refusal of a whole call. */
export interface RefusalToRecord {
  reason: OutcomeEventRefusalReason;
  eventKey: string | null;
  detail?: string;
  /** How many events this covers (1 if omitted). */
  count?: number;
}

const HOUR_MS = 3_600_000;

/** The start of the UTC hour `at` falls in. */
export function hourOf(at: Date): Date {
  return new Date(at.getTime() - (at.getTime() % HOUR_MS));
}

interface Bucket {
  reason: OutcomeEventRefusalReason;
  eventKey: string;
  count: number;
  sample: string | null;
}

function clip(detail: string | undefined): string | null {
  if (!detail) return null;
  return detail.length > OUTCOME_EVENT_REFUSAL_DETAIL_MAX
    ? detail.slice(0, OUTCOME_EVENT_REFUSAL_DETAIL_MAX)
    : detail;
}

/**
 * Record refusals for one Memex and one sending key. One read of this hour's buckets (for
 * the cap) and one upsert, both by the primary key's leading columns.
 */
export async function recordRefusals(
  memexId: string,
  keyPrefix: string,
  refusals: readonly RefusalToRecord[],
  opts: { now?: Date } = {},
): Promise<void> {
  if (refusals.length === 0) return;
  const now = opts.now ?? new Date();
  const hour = hourOf(now);
  try {
    await runWithMemexId(memexId, async () => {
      // Fold by (reason, event key) first, so the cap is applied to distinct buckets.
      const wanted = new Map<string, Bucket>();
      for (const r of refusals) {
        const eventKey = r.eventKey ?? "";
        const id = `${r.reason}\u0000${eventKey}`;
        const b = wanted.get(id);
        if (b) b.count += r.count ?? 1;
        else wanted.set(id, { reason: r.reason, eventKey, count: r.count ?? 1, sample: clip(r.detail) });
      }

      const existing = await db
        .select({
          keyPrefix: outcomeEventRefusals.keyPrefix,
          reason: outcomeEventRefusals.reason,
          eventKey: outcomeEventRefusals.eventKey,
        })
        .from(outcomeEventRefusals)
        .where(and(eq(outcomeEventRefusals.memexId, memexId), eq(outcomeEventRefusals.hour, hour)))
        // The table holds at most the cap plus a few keyless buckets per Memex-hour; the
        // limit only stops a future change from making this read unbounded.
        .limit(OUTCOME_REFUSAL_BUCKETS_PER_HOUR_MAX * 4);
      const seen = new Set(existing.map((e) => `${e.keyPrefix}\u0000${e.reason}\u0000${e.eventKey}`));
      let open = existing.length;

      const rows = new Map<string, Bucket>();
      for (const b of wanted.values()) {
        let eventKey = b.eventKey;
        if (eventKey !== "" && !seen.has(`${keyPrefix}\u0000${b.reason}\u0000${eventKey}`)) {
          if (open >= OUTCOME_REFUSAL_BUCKETS_PER_HOUR_MAX) eventKey = "";
          else {
            open += 1;
            seen.add(`${keyPrefix}\u0000${b.reason}\u0000${eventKey}`);
          }
        }
        const id = `${b.reason}\u0000${eventKey}`;
        const row = rows.get(id);
        if (row) row.count += b.count;
        else rows.set(id, { ...b, eventKey });
      }

      await mutate(
        { channel: "server" },
        [],
        () =>
          db
            .insert(outcomeEventRefusals)
            .values(
              [...rows.values()].map((b) => ({
                memexId,
                hour,
                keyPrefix,
                reason: b.reason,
                eventKey: b.eventKey,
                refusedCount: b.count,
                firstSeenAt: now,
                lastSeenAt: now,
                sampleDetail: b.sample,
              })),
            )
            .onConflictDoUpdate({
              target: [
                outcomeEventRefusals.memexId,
                outcomeEventRefusals.hour,
                outcomeEventRefusals.keyPrefix,
                outcomeEventRefusals.reason,
                outcomeEventRefusals.eventKey,
              ],
              set: {
                refusedCount: sql`${outcomeEventRefusals.refusedCount} + excluded.refused_count`,
                lastSeenAt: sql`greatest(${outcomeEventRefusals.lastSeenAt}, excluded.last_seen_at)`,
                sampleDetail: sql`coalesce(${outcomeEventRefusals.sampleDetail}, excluded.sample_detail)`,
              },
            }),
        { silent: true },
      );
    });
  } catch (err) {
    console.error("[outcome-events] could not record refusals; the sender was still told", {
      memexId,
      keyPrefix,
      reasons: [...new Set(refusals.map((r) => r.reason))],
      err,
    });
  }
}

function toView(row: typeof outcomeEventRefusals.$inferSelect): OutcomeEventRefusalView {
  return {
    reason: row.reason as OutcomeEventRefusalReason,
    eventKey: row.eventKey === "" ? null : row.eventKey,
    keyPrefix: row.keyPrefix,
    hour: row.hour.toISOString(),
    count: row.refusedCount,
    firstSeenAt: row.firstSeenAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
    sampleDetail: row.sampleDetail,
  };
}

/**
 * The latest refusal entries for a Memex, newest hour first, at most `limit`
 * (OUTCOME_PAGE_RECENT_REFUSALS_MAX). With `eventKeys`, only entries for those event keys
 * and for whole calls (no event key).
 */
export async function readRecentRefusals(
  memexId: string,
  opts: { limit?: number; eventKeys?: readonly string[] } = {},
): Promise<OutcomeEventRefusalView[]> {
  const limit = Math.min(Math.max(opts.limit ?? OUTCOME_PAGE_RECENT_REFUSALS_MAX, 1), 100);
  return runWithMemexId(memexId, async () => {
    const rows = await db
      .select()
      .from(outcomeEventRefusals)
      .where(
        and(
          eq(outcomeEventRefusals.memexId, memexId),
          opts.eventKeys ? inArray(outcomeEventRefusals.eventKey, ["", ...opts.eventKeys]) : undefined,
        ),
      )
      .orderBy(desc(outcomeEventRefusals.hour), desc(outcomeEventRefusals.lastSeenAt))
      .limit(limit);
    return rows.map(toView);
  });
}

/** How many events were refused for this Memex in the last 24 hours (by hour bucket). */
export async function readRefusalsLast24h(memexId: string, opts: { now?: Date } = {}): Promise<number> {
  const now = opts.now ?? new Date();
  const since = hourOf(new Date(now.getTime() - 24 * HOUR_MS));
  return runWithMemexId(memexId, async () => {
    const [row] = await db
      .select({ n: sql<number>`coalesce(sum(${outcomeEventRefusals.refusedCount}), 0)::int` })
      .from(outcomeEventRefusals)
      .where(and(eq(outcomeEventRefusals.memexId, memexId), gte(outcomeEventRefusals.hour, since)));
    return Number(row?.n ?? 0);
  });
}
