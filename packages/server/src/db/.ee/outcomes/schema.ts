// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-1 — Drizzle definitions for the Outcome events store (migration 0225, whose
// header carries the design: why received_at is the partition key, how one event id is
// counted once, why the counts are stored the way they are, retention and RLS).
//
// These tables live HERE and not in db/schema.ts because that file is bundled whole into
// the published @mindset-ai/db-schema package, which is core-licensed. connection.ts
// merges this module into the schema it hands Drizzle, so `db.query.outcomeEvents` and the
// rest work like any core table. The measure columns on a behaviour and the sending key's
// `kind` are columns of existing core tables and so are declared in db/schema.ts.
//
// Vocabulary: an Outcome is today's milestone (`milestones.document_id`), a behaviour is
// one of its criteria (`milestone_acs.id`).
//
// Every table carries memex_id and the `<table>_memex_isolation` policy [per std-36]:
// read and write them inside runWithMemexId. The one cross-Memex read is the SQL function
// outcome_events_backlog(), which returns Memex ids and pending counts only.

import {
  pgTable,
  text,
  uuid,
  timestamp,
  integer,
  boolean,
  date,
  index,
  check,
  primaryKey,
  foreignKey,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { memexes, milestoneAcs } from "../../schema.js";

// The raw events. Range-partitioned by day on received_at (the partitions are made by the
// migration and then by the daily partition job; Drizzle sees only the parent). Rows leave
// when their partition is dropped, 90 days after they arrived. No foreign keys, by design.
export const outcomeEvents = pgTable(
  "outcome_events",
  {
    id: uuid("id").notNull().defaultRandom(),
    memexId: uuid("memex_id").notNull(),
    // The Outcome and the behaviour the event was counted against, resolved from the
    // event key when the event was accepted.
    outcomeId: uuid("outcome_id").notNull(),
    behaviourId: uuid("behaviour_id").notNull(),
    // The sender's own id for the event. Uniqueness per Memex is held by outcome_event_ids,
    // not here: a unique constraint on this table would have to include received_at.
    eventId: text("event_id").notNull(),
    eventKey: text("event_key").notNull(),
    // An opaque string the sender has already hashed. Never an email, a name or a user id.
    subject: text("subject").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    // The Spec that sent the event, where the sender named one.
    specRef: text("spec_ref"),
    // The sending key (memex_emission_keys.id) the event arrived under.
    sendingKeyId: uuid("sending_key_id"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    // True from accept until the drain has counted the row.
    countPending: boolean("count_pending").notNull().default(true),
  },
  (table) => [
    primaryKey({ name: "outcome_events_pkey", columns: [table.id, table.receivedAt] }),
    // The queue: only rows still to be counted, in arrival order per Memex.
    index("outcome_events_count_pending_idx")
      .on(table.memexId, table.receivedAt)
      .where(sql`${table.countPending}`),
  ],
);

// One event id is counted once per Memex, whatever day a repeat arrives. The accept path
// inserts here first (ON CONFLICT DO NOTHING) and writes a raw row only for the ids that
// were new. occurred_at is kept so a row can be pruned once its event is too old to be
// accepted again.
export const outcomeEventIds = pgTable(
  "outcome_event_ids",
  {
    memexId: uuid("memex_id")
      .notNull()
      .references(() => memexes.id, { onDelete: "cascade" }),
    eventId: text("event_id").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ name: "outcome_event_ids_pkey", columns: [table.memexId, table.eventId] }),
    index("outcome_event_ids_occurred_at_idx").on(table.occurredAt),
  ],
);

// One row per behaviour, UTC day of occurred_at, and subject: the working set both stored
// counts are worked out from. A day's distinct count is its rows; a window's is the
// distinct subjects across its days. Written with ON CONFLICT DO NOTHING; pruned by day.
export const outcomeSubjectDays = pgTable(
  "outcome_subject_days",
  {
    memexId: uuid("memex_id")
      .notNull()
      .references(() => memexes.id, { onDelete: "cascade" }),
    behaviourId: uuid("behaviour_id").notNull(),
    day: date("day").notNull(),
    subject: text("subject").notNull(),
  },
  (table) => [
    primaryKey({
      name: "outcome_subject_days_pkey",
      columns: [table.memexId, table.behaviourId, table.day, table.subject],
    }),
    foreignKey({
      columns: [table.behaviourId, table.memexId],
      foreignColumns: [milestoneAcs.id, milestoneAcs.memexId],
      name: "outcome_subject_days_behaviour_fk",
    }).onDelete("cascade"),
    index("outcome_subject_days_day_idx").on(table.day),
  ],
);

// The stored count for one behaviour on one UTC day. Kept for good, so the number shown
// for a past day does not depend on the raw events or on outcome_subject_days.
export const outcomeDailyCounts = pgTable(
  "outcome_daily_counts",
  {
    memexId: uuid("memex_id")
      .notNull()
      .references(() => memexes.id, { onDelete: "cascade" }),
    behaviourId: uuid("behaviour_id").notNull(),
    day: date("day").notNull(),
    distinctSubjects: integer("distinct_subjects").notNull(),
    eventCount: integer("event_count").notNull(),
    // When the latest event counted into this day was received.
    lastReceivedAt: timestamp("last_received_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "outcome_daily_counts_pkey",
      columns: [table.memexId, table.behaviourId, table.day],
    }),
    foreignKey({
      columns: [table.behaviourId, table.memexId],
      foreignColumns: [milestoneAcs.id, milestoneAcs.memexId],
      name: "outcome_daily_counts_behaviour_fk",
    }).onDelete("cascade"),
    check(
      "outcome_daily_counts_counts_valid",
      sql`${table.distinctSubjects} >= 0 AND ${table.eventCount} >= ${table.distinctSubjects}`,
    ),
  ],
);

// The stored count of distinct subjects for one behaviour over the window of
// `window_days` days ending on `window_end_day`. The window length is part of the key, so
// changing a behaviour's window never rewrites what an earlier window said. Kept for good.
export const outcomeWindowCounts = pgTable(
  "outcome_window_counts",
  {
    memexId: uuid("memex_id")
      .notNull()
      .references(() => memexes.id, { onDelete: "cascade" }),
    behaviourId: uuid("behaviour_id").notNull(),
    windowEndDay: date("window_end_day").notNull(),
    windowDays: integer("window_days").notNull(),
    distinctSubjects: integer("distinct_subjects").notNull(),
    computedAt: timestamp("computed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: "outcome_window_counts_pkey",
      columns: [table.memexId, table.behaviourId, table.windowEndDay, table.windowDays],
    }),
    foreignKey({
      columns: [table.behaviourId, table.memexId],
      foreignColumns: [milestoneAcs.id, milestoneAcs.memexId],
      name: "outcome_window_counts_behaviour_fk",
    }).onDelete("cascade"),
    check(
      "outcome_window_counts_valid",
      sql`${table.distinctSubjects} >= 0 AND ${table.windowDays} BETWEEN 1 AND 90`,
    ),
  ],
);

// Refusals once the sending key is known, as an aggregate: one row per Memex, hour, key
// prefix, reason and event key, with how many events it covers. A flood of refused events
// is one upsert per bucket (ON CONFLICT on the primary key: add to refused_count, move
// last_seen_at), never a row per event. `reason` is a code from
// OUTCOME_EVENT_REFUSAL_REASONS in @memex/shared; `key_prefix` is the key's display
// prefix, never the key or its hash; `event_key` is '' where the refusal has none; `hour`
// is the start of the UTC hour.
export const outcomeEventRefusals = pgTable(
  "outcome_event_refusals",
  {
    memexId: uuid("memex_id")
      .notNull()
      .references(() => memexes.id, { onDelete: "cascade" }),
    hour: timestamp("hour", { withTimezone: true }).notNull(),
    keyPrefix: text("key_prefix").notNull(),
    reason: text("reason").notNull(),
    eventKey: text("event_key").notNull().default(""),
    refusedCount: integer("refused_count").notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    sampleDetail: text("sample_detail"),
  },
  (table) => [
    primaryKey({
      name: "outcome_event_refusals_pkey",
      columns: [table.memexId, table.hour, table.keyPrefix, table.reason, table.eventKey],
    }),
    // spec-692 t-2 (0226): the daily prune deletes by hour across every Memex.
    index("outcome_event_refusals_hour_idx").on(table.hour),
    check(
      "outcome_event_refusals_valid",
      sql`${table.hour} = date_trunc('hour', ${table.hour} AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AND length(btrim(${table.reason})) > 0 AND char_length(${table.reason}) <= 64 AND char_length(${table.eventKey}) <= 128 AND ${table.refusedCount} >= 1 AND ${table.lastSeenAt} >= ${table.firstSeenAt} AND (${table.sampleDetail} IS NULL OR char_length(${table.sampleDetail}) <= 500)`,
    ),
  ],
);
