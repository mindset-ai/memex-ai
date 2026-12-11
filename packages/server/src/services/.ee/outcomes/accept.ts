// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-2 — accepting Outcome events (dec-6, ac-2, ac-3, ac-16, ac-21). The route has
// already checked the key, the body's size and shape and the backlog; this module decides
// each event and writes the ones it accepts, then records the ones it refused.
//
// PER EVENT, in this order:
//   1. Shape (invalid_event): every field present, within its limit, of its pattern.
//   2. Time (occurred_at_out_of_range): not more than OUTCOME_EVENT_MAX_AGE_DAYS old and not
//      more than OUTCOME_EVENT_MAX_FUTURE_MS ahead. The age bound is what lets a stored day
//      be final (0225's header).
//   3. THE OFF SWITCH (unknown_event_key): the event key must be the measure of an active
//      behaviour in this Memex whose Outcome is not archived — at any stage, Done included.
//      One read for the whole request, on milestone_acs_measure_event_key_key and the
//      Outcome's document row. Removing the measure or archiving the Outcome turns
//      collection off; setting a measure turns it on.
//   4. The rate (rate_limited): at most OUTCOME_EVENTS_MAX_ACCEPTED_PER_MINUTE accepted per
//      Memex per minute; the events past the quota are refused, the rest still land.
//   5. Once per Memex (duplicate): the id is inserted into outcome_event_ids with
//      ON CONFLICT DO NOTHING, and a raw row is written only for an id that was new. A
//      repeat inside one batch is a duplicate of its first occurrence.
// The writes are one transaction: the ids, then the raw rows, two statements however many
// events. The refusals are one more statement (refusals.ts).

import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  OUTCOME_EVENT_ID_MAX,
  OUTCOME_EVENT_KEY_PATTERN,
  OUTCOME_EVENT_MAX_AGE_DAYS,
  OUTCOME_EVENT_MAX_FUTURE_MS,
  OUTCOME_EVENT_SPEC_REF_MAX,
  OUTCOME_EVENT_SUBJECT_MAX,
  OUTCOME_EVENT_TOKEN_PATTERN,
  type OutcomeEventBatchItemResult,
  type OutcomeEventItemRefusalReason,
} from "@memex/shared";
import { db, runWithMemexId } from "../../../db/connection.js";
import { documents, milestoneAcs } from "../../../db/schema.js";
import { outcomeEventIds, outcomeEvents } from "../../../db/.ee/outcomes/schema.js";
import { mutate } from "../../mutate.js";
import { outcomeRateLimiter, type OutcomeRateLimiter } from "./rate-limit.js";
import { recordRefusals, type RefusalToRecord } from "./refusals.js";

const DAY_MS = 86_400_000;
// ISO-8601 date-time with an explicit zone: Z or ±hh:mm.
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/** An event that passed the shape check. */
export interface ValidOutcomeEvent {
  eventId: string;
  eventKey: string;
  subject: string;
  occurredAt: Date;
  specRef: string | null;
}

export type EventCheck =
  | { ok: true; event: ValidOutcomeEvent }
  | { ok: false; reason: "invalid_event" | "occurred_at_out_of_range"; detail: string; eventKey: string | null };

/** Steps 1 and 2: the event's own fields, with no database read. */
export function checkOutcomeEvent(input: unknown, now: Date): EventCheck {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, reason: "invalid_event", detail: "An event must be a JSON object.", eventKey: null };
  }
  const e = input as Record<string, unknown>;
  const keyForBucket =
    typeof e.event_key === "string" && OUTCOME_EVENT_KEY_PATTERN.test(e.event_key) ? e.event_key : null;
  const bad = (detail: string): EventCheck => ({ ok: false, reason: "invalid_event", detail, eventKey: keyForBucket });

  if (typeof e.event_id !== "string" || !OUTCOME_EVENT_TOKEN_PATTERN.test(e.event_id)) {
    return bad(`event_id must be 1 to ${OUTCOME_EVENT_ID_MAX} visible ASCII characters with no spaces.`);
  }
  if (keyForBucket === null) {
    return bad(
      "event_key must start with a letter or digit and hold only letters, digits, '.', '_', ':' or '-', at most 128 characters.",
    );
  }
  if (typeof e.subject !== "string" || !OUTCOME_EVENT_TOKEN_PATTERN.test(e.subject)) {
    return bad(
      `subject must be 1 to ${OUTCOME_EVENT_SUBJECT_MAX} visible ASCII characters with no spaces: a hash you made, never an email, a name or a raw user id.`,
    );
  }
  if (typeof e.occurred_at !== "string" || !ISO_WITH_ZONE.test(e.occurred_at) || !Number.isFinite(Date.parse(e.occurred_at))) {
    return bad("occurred_at must be an ISO-8601 time with a time zone, such as 2026-12-11T09:30:00Z.");
  }
  let specRef: string | null = null;
  if (e.spec_ref !== undefined && e.spec_ref !== null) {
    if (
      typeof e.spec_ref !== "string" ||
      e.spec_ref.length === 0 ||
      e.spec_ref.length > OUTCOME_EVENT_SPEC_REF_MAX ||
      /[\s\x00-\x1f\x7f]/.test(e.spec_ref)
    ) {
      return bad(`spec_ref, when sent, must be a Spec ref or handle of 1 to ${OUTCOME_EVENT_SPEC_REF_MAX} characters with no spaces.`);
    }
    specRef = e.spec_ref;
  }
  const occurredAt = new Date(Date.parse(e.occurred_at));
  if (occurredAt.getTime() < now.getTime() - OUTCOME_EVENT_MAX_AGE_DAYS * DAY_MS) {
    return {
      ok: false,
      reason: "occurred_at_out_of_range",
      detail: `occurred_at is more than ${OUTCOME_EVENT_MAX_AGE_DAYS} days ago; an event that old is not counted.`,
      eventKey: keyForBucket,
    };
  }
  if (occurredAt.getTime() > now.getTime() + OUTCOME_EVENT_MAX_FUTURE_MS) {
    return {
      ok: false,
      reason: "occurred_at_out_of_range",
      detail: "occurred_at is in the future; check the sender's clock.",
      eventKey: keyForBucket,
    };
  }
  return {
    ok: true,
    event: { eventId: e.event_id, eventKey: keyForBucket, subject: e.subject, occurredAt, specRef },
  };
}

/** A behaviour an event key is counted against, while collection is on. */
interface Counting {
  behaviourId: string;
  outcomeId: string;
}

/**
 * Step 3: the event keys in `keys` that are on, each with the behaviour and Outcome it is
 * counted against. Call inside the Memex's RLS context.
 */
async function countingEventKeys(memexId: string, keys: readonly string[]): Promise<Map<string, Counting>> {
  if (keys.length === 0) return new Map();
  const rows = await db
    .select({
      eventKey: milestoneAcs.measureEventKey,
      behaviourId: milestoneAcs.id,
      outcomeId: milestoneAcs.milestoneId,
    })
    .from(milestoneAcs)
    .innerJoin(documents, eq(documents.id, milestoneAcs.milestoneId))
    .where(
      and(
        eq(milestoneAcs.memexId, memexId),
        eq(milestoneAcs.status, "active"),
        inArray(milestoneAcs.measureEventKey, [...keys]),
        isNull(documents.archivedAt),
      ),
    );
  return new Map(rows.map((r) => [r.eventKey as string, { behaviourId: r.behaviourId, outcomeId: r.outcomeId }]));
}

export interface AcceptOptions {
  now?: Date;
  limiter?: OutcomeRateLimiter;
}

export interface AcceptResult {
  results: OutcomeEventBatchItemResult[];
  accepted: number;
  duplicates: number;
  refused: number;
}

const DETAIL: Record<"unknown_event_key" | "rate_limited", (key: string) => string> = {
  unknown_event_key: (key) =>
    `No measure in this Memex counts the event key "${key}": no behaviour uses it, or its Outcome is archived. Give a behaviour a measure with this event key to start counting it.`,
  rate_limited: () => "This Memex is over its limit of accepted events per minute. Send this event again in a minute.",
};

/**
 * Decide and write a request's events for the Memex the key belongs to. Never throws for a
 * refused event: every event gets a result at its index.
 */
export async function acceptOutcomeEvents(
  key: { id: string; memexId: string; prefix: string },
  inputs: readonly unknown[],
  opts: AcceptOptions = {},
): Promise<AcceptResult> {
  const now = opts.now ?? new Date();
  const limiter = opts.limiter ?? outcomeRateLimiter();
  const memexId = key.memexId;
  const results: OutcomeEventBatchItemResult[] = new Array(inputs.length);
  const refusals: RefusalToRecord[] = [];
  const refuse = (index: number, reason: OutcomeEventItemRefusalReason, detail: string, eventKey: string | null) => {
    results[index] = { index, status: "refused", reason, detail };
    refusals.push({ reason, eventKey, detail });
  };

  // Steps 1 and 2.
  const valid: Array<{ index: number; event: ValidOutcomeEvent }> = [];
  inputs.forEach((input, index) => {
    const check = checkOutcomeEvent(input, now);
    if (check.ok) valid.push({ index, event: check.event });
    else refuse(index, check.reason, check.detail, check.eventKey);
  });

  await runWithMemexId(memexId, async () => {
    // Step 3.
    const counting = await countingEventKeys(memexId, [...new Set(valid.map((v) => v.event.eventKey))]);
    const eligible: Array<{ index: number; event: ValidOutcomeEvent; counting: Counting }> = [];
    const firstById = new Map<string, number>();
    for (const v of valid) {
      const c = counting.get(v.event.eventKey);
      if (!c) {
        refuse(v.index, "unknown_event_key", DETAIL.unknown_event_key(v.event.eventKey), v.event.eventKey);
        continue;
      }
      // A repeat inside this request is a duplicate of its first occurrence.
      if (firstById.has(v.event.eventId)) {
        results[v.index] = { index: v.index, status: "duplicate" };
        continue;
      }
      firstById.set(v.event.eventId, v.index);
      eligible.push({ ...v, counting: c });
    }

    // Step 4.
    const granted = limiter.take(memexId, eligible.length);
    const within = eligible.slice(0, granted);
    for (const over of eligible.slice(granted)) {
      refuse(over.index, "rate_limited", DETAIL.rate_limited(over.event.eventKey), over.event.eventKey);
    }

    // Step 5.
    let fresh = new Set<string>();
    if (within.length > 0) {
      fresh = await mutate(
        { channel: "server" },
        [],
        () =>
          db.transaction(async (tx) => {
            const inserted = await tx
              .insert(outcomeEventIds)
              .values(within.map((w) => ({ memexId, eventId: w.event.eventId, occurredAt: w.event.occurredAt })))
              .onConflictDoNothing({ target: [outcomeEventIds.memexId, outcomeEventIds.eventId] })
              .returning({ eventId: outcomeEventIds.eventId });
            const ids = new Set(inserted.map((r) => r.eventId));
            const rows = within.filter((w) => ids.has(w.event.eventId));
            if (rows.length > 0) {
              await tx.insert(outcomeEvents).values(
                rows.map((w) => ({
                  memexId,
                  outcomeId: w.counting.outcomeId,
                  behaviourId: w.counting.behaviourId,
                  eventId: w.event.eventId,
                  eventKey: w.event.eventKey,
                  subject: w.event.subject,
                  occurredAt: w.event.occurredAt,
                  specRef: w.event.specRef,
                  sendingKeyId: key.id,
                })),
              );
            }
            return ids;
          }),
        { silent: true },
      );
      limiter.giveBack(memexId, within.length - fresh.size);
    }
    for (const w of within) {
      results[w.index] = { index: w.index, status: fresh.has(w.event.eventId) ? "accepted" : "duplicate" };
    }
  });

  await recordRefusals(memexId, key.prefix, refusals, { now });

  let accepted = 0;
  let duplicates = 0;
  let refused = 0;
  for (const r of results) {
    if (r.status === "accepted") accepted++;
    else if (r.status === "duplicate") duplicates++;
    else refused++;
  }
  return { results, accepted, duplicates, refused };
}
