-- spec-692 t-1 — the Outcome events store: a measure on a behaviour, the raw events, the
-- structure that counts one event id once, the stored counts, the refusals, and the kind
-- of a sending key. Schema only; no row is written or backfilled here.
--
-- Vocabulary. An Outcome is today's milestone (`milestones.document_id`); a behaviour is
-- one of its criteria (`milestone_acs.id`). New names say Outcome and behaviour (dec-8);
-- only the two existing tables keep their names until the rename (unit 2).
--
-- ── WHAT THIS ADDS ──────────────────────────────────────────────────────────────────────
--
-- 1. milestone_acs — the measure (spec-684 dec-1, dec-4). All nullable, nothing backfilled.
--      measure_event_key           the event this behaviour counts
--      measure_target              the target number of distinct subjects
--      measure_window_days         the window, 1 to 90 days
--      measure_changed_at / measure_changed_by_user_id / measure_changed_by_name /
--      measure_change_reason       who last set or changed the target or window, when and
--                                  why [per std-32: the name is stamped at write]
--    The key, target and window are all set or all absent (milestone_acs_measure_complete),
--    so an incomplete measure cannot be stored. An event key names ONE active behaviour in
--    a Memex (milestone_acs_measure_event_key_key, a partial unique index over active rows
--    with a measure), which is what lets an event be recorded "against its behaviour, its
--    Outcome" without choosing between two. A removed criterion gives its key back.
--    THE OFF SWITCH needs no column: an event is accepted only while its key is the measure
--    of an active behaviour whose Outcome is not archived, at any stage, Done included.
--    Removing the measure or archiving the Outcome switches it off. The accept path answers
--    that with one probe of this index by (memex_id, measure_event_key) and one primary-key
--    read of the Outcome's document row (documents.archived_at).
--
-- 2. memex_emission_keys.kind — 'test_results' (the default, so every existing key keeps
--    its meaning) or 'outcome_events'. One table, one hash lookup, one revoke path; each
--    route accepts only its own kind (ac-4). The table stays outside RLS as before (0087):
--    it is read to establish the tenant, before a tenant context exists [per std-36 cl-10].
--
-- 3. outcome_events — the raw events, range-partitioned by day on received_at.
--      memex_id, outcome_id, behaviour_id   tenant, Outcome and behaviour, stamped at accept
--      event_id        the caller's own id for the event
--      event_key       the event's name
--      subject         an opaque string the sender has already hashed; never an email, a
--                      name or a raw user id
--      occurred_at     when it happened, from the sender
--      spec_ref        the Spec that sent it, where one is named
--      sending_key_id  the key that sent it (no FK: keys are never hard-deleted)
--      received_at     when Memex accepted it — THE PARTITION KEY
--      count_pending   true from accept until the drain has counted the row
--    WHY received_at AND NOT occurred_at. Partitions then only ever need to exist ahead of
--    today, exactly as for test_events, and "kept 90 days" means 90 days from arrival. A
--    replay of older events (dec-7) lands in today's partition; partitioning on occurred_at
--    would need partitions made in the past and would drop a replayed event at once.
--    Counting is by occurred_at day, from the tables below, so it does not depend on this.
--    Partitions are outcome_events_YYYYMMDD in `public`, made here for today and 60 days
--    ahead. NO DEFAULT PARTITION, for the reason 0142 measured. No foreign keys: every new
--    partition would have to take a lock on its parents when attached, and a deleted
--    Memex's rows are unreachable and leave with their partition within 90 days.
--
-- 4. outcome_event_ids — ONE EVENT ID COUNTS ONCE PER MEMEX, ACROSS DAYS.
--    A unique constraint on a partitioned table must include the partition key, so
--    outcome_events cannot itself refuse an id it saw on another day. This small table is
--    not partitioned and its primary key is (memex_id, event_id). The accept path inserts
--    here first with ON CONFLICT DO NOTHING and writes a raw row only for the ids that were
--    new, so a repeat in one batch, in another call or on another day is counted once, and
--    the same id from two Memexes counts once in each (ac-16).
--    It is bounded: an event older than 90 days is refused (below), so an id can be forgotten
--    once its occurred_at is more than 90 days past. occurred_at is kept here for that
--    prune and has an index for it. The promise this gives a sender: the same id with the
--    same time is never counted twice.
--
-- 5. The stored counts. A count of distinct subjects over a window is NOT the sum of the
--    daily distinct counts (a subject active on two days is one subject), so three tables:
--      outcome_subject_days   one row per behaviour, UTC day of occurred_at, subject. The
--                             working set both counts are worked out from. Written with
--                             ON CONFLICT DO NOTHING. Kept for the longest window plus the
--                             oldest event accepted, then pruned by day.
--      outcome_daily_counts   per behaviour per day: distinct_subjects, event_count and
--                             last_received_at. Kept for good.
--      outcome_window_counts  per behaviour, window end day and window length:
--                             distinct_subjects, computed_at. Kept for good. The window
--                             length is in the key, so changing a behaviour's window does
--                             not rewrite what an earlier window said.
--    TRADE-OFF, chosen deliberately. The alternative was to recount from the raw events
--    while they exist and freeze the number when they are dropped. That makes every count a
--    scan of raw rows (one per event, across up to 90 partitions), and makes "the number
--    does not change when raw is dropped" depend on a freeze step running before the drop.
--    Here raw events are never read to count: the counts come from outcome_subject_days,
--    which holds one row per subject per day however many events that subject sent, and
--    dropping a raw partition cannot change any number (ac-6, ac-12). The cost is one more
--    table that grows with distinct subjects per day, bounded by its own prune.
--    THE BOUNDS THAT MAKE THIS CORRECT (they are constants in @memex/shared):
--      a window is at most 90 days; an event more than 90 days old is refused;
--      outcome_subject_days keeps 181 days (90 + 90 + 1), so every day a late event can
--      still land on, and every day of any window that day falls in, has its full set of
--      subjects.
--    A day or a window end older than that is frozen: nothing can recount it.
--
-- 6. outcome_event_refusals — refusals once the key is known, AS AN AGGREGATE. One row per
--    (memex_id, hour, key_prefix, reason, event_key): refused_count, first_seen_at,
--    last_seen_at and one sample_detail (at most 500 characters). key_prefix is the key's
--    display prefix, never the key or its hash; reason is a code from the closed list in
--    @memex/shared; event_key is '' where the refusal has none (the whole call was
--    refused), so the five columns can be the primary key an upsert conflicts on.
--    A flood of refused events therefore costs one upsert per bucket per request, not one
--    insert per event, and the table grows with distinct (key, reason, event key) per hour,
--    not with traffic. The one dimension a sender controls is event_key (any unknown name
--    makes a bucket); the accept path caps distinct buckets per Memex per hour
--    (OUTCOME_REFUSAL_BUCKETS_PER_HOUR_MAX in @memex/shared) and folds the rest into ''.
--
-- 7. outcome_events_backlog() — the drain's only view across Memexes. See RLS below.
--
-- ── GROWTH AND RETENTION [per std-39 cl-4, cl-23] ───────────────────────────────────────
--   outcome_events          per event. Aged out by dropping partitions older than 90 days,
--                           in the daily partition job (no row deletes, no dead tuples).
--   outcome_event_ids       per event. Pruned by occurred_at older than 90 days plus a day.
--   outcome_subject_days    per subject per behaviour per day. Pruned by day older than 181.
--   outcome_event_refusals  one row per bucket per hour, capped per Memex per hour. Pruned
--                           by hour older than 90 days.
--   outcome_daily_counts    one row per measured behaviour per day; kept for good.
--   outcome_window_counts   one row per measured behaviour per day; kept for good.
-- The three prunes are one DELETE each per day, by an indexed range, run by the same daily
-- job. That is the task that follows this one (spec-692 t-2); until it ships the tables
-- hold nothing, because nothing writes them. THIS MIGRATION LEAVES outcome_events OWNED BY
-- THE MIGRATION USER and does not hand it to `test_events_owner`: that role's integrity
-- check (scripts/test-events-integrity.mjs) fails a run on any table it owns that is not
-- a test_events partition, so the hand-over belongs with the change to that script.
--
-- ── INDEXES [per std-39 cl-19, cl-25] ───────────────────────────────────────────────────
-- Every table here is new and empty, so each index is built inline at no cost (cl-20).
--   outcome_events_count_pending_idx (memex_id, received_at) WHERE count_pending
--       the queue: the drain's per-Memex claim and the backlog depth. Partial, so it holds
--       only the backlog. The raw table has no other reader and so no other index.
--   outcome_event_ids_occurred_at_idx, outcome_subject_days_day_idx — the daily prunes.
--   outcome_event_refusals has only its primary key, which leads (memex_id, hour): it
--       serves the upsert, the page's latest refusals and its total for the last 24 hours.
--   Primary keys lead with memex_id then behaviour_id, so each serves the tenant delete,
--   the behaviour delete and every read (which is always for one behaviour, by day).
--   milestone_acs_measure_event_key_key (memex_id, measure_event_key) — the accept path's
--       lookup from event key to behaviour (the off switch above), and the uniqueness.
--       Partial: it holds active, measured behaviours only.
--
-- ── LOCKS AND COST [per std-39 cl-2, cl-3, cl-22] ───────────────────────────────────────
-- Two existing tables are altered, both small (hundreds of criteria; thousands of keys):
--   milestone_acs        ADD COLUMN ×7 (nullable, no default: catalogue only), two CHECKs
--                        and the partial unique index. ACCESS EXCLUSIVE for a scan of a
--                        table of hundreds of rows in which every new column is NULL.
--                        The new FK to users takes SHARE ROW EXCLUSIVE on users for the
--                        catalogue change; there is nothing to validate.
--   memex_emission_keys  ADD COLUMN with a constant default (catalogue only on pg11+) and
--                        one CHECK, validated against that default. ACCESS EXCLUSIVE for
--                        milliseconds. This table is read by every test-result emission,
--                        so lock_timeout is 3s: a busy table fails the deploy fast and
--                        the next deploy retries, and no emission waits longer than that.
-- The new tables' foreign keys take SHARE ROW EXCLUSIVE on memexes and milestone_acs for
-- the catalogue change only. Lock order: the emission path reads memex_emission_keys and
-- releases it before it touches anything else, and no live path holds any two of the
-- tables altered here at once, so no cycle can form.
--
-- ── RLS [per std-36] ────────────────────────────────────────────────────────────────────
-- All six new tables carry memex_id NOT NULL, ENABLE (never FORCE) row level security and
-- the `<table>_memex_isolation` policy, and are listed in db/rls-tables.ts. For the
-- partitioned table the policy is on the PARENT, and a policy on a parent does not govern
-- a query that names a partition directly. 0081's default privileges would hand memex_app
-- every table the migration user creates, partitions included (measured: without the
-- REVOKE below the runtime role read a partition with no tenant context). So each
-- partition has memex_app's privileges revoked when it is made; rows are reached through
-- the parent, whose grant and policy are the only way in. WHOEVER MAKES A LATER PARTITION
-- MUST DO THE SAME; outcome-events-rls.spec-692.rls-restricted.test.ts fails if any
-- partition is readable by the runtime role.
-- The accept path knows the Memex from the key before it writes, so it writes inside
-- runWithMemexId like the test-result path does for test_run_daily. The drain works one
-- Memex at a time inside the same context. The one thing it cannot do there is find WHICH
-- Memexes have work, so outcome_events_backlog() answers that and nothing else: memex ids
-- and how many rows each has pending, read from the partial queue index. It is SECURITY
-- DEFINER (it runs as the table's owner, which RLS does not apply to), its search_path is
-- pinned, PUBLIC may not execute it, and it returns no event data. test_events solved the
-- same problem by carrying no RLS at all; this table holds customers' product events, so it
-- keeps the policy and exposes only the queue's shape.
--
-- Revert: drizzle/reverts/0225_spec692_outcome_events.revert.sql

SET LOCAL lock_timeout = '3s';
--> statement-breakpoint

-- ── 1. The measure on a behaviour ───────────────────────────────────────────────────────
ALTER TABLE "milestone_acs"
  ADD COLUMN IF NOT EXISTS "measure_event_key" text,
  ADD COLUMN IF NOT EXISTS "measure_target" integer,
  ADD COLUMN IF NOT EXISTS "measure_window_days" integer,
  ADD COLUMN IF NOT EXISTS "measure_changed_at" timestamptz,
  ADD COLUMN IF NOT EXISTS "measure_changed_by_user_id" uuid,
  ADD COLUMN IF NOT EXISTS "measure_changed_by_name" text,
  ADD COLUMN IF NOT EXISTS "measure_change_reason" text;
--> statement-breakpoint

ALTER TABLE "milestone_acs"
  ADD CONSTRAINT "milestone_acs_measure_changed_by_user_id_users_id_fk"
    FOREIGN KEY ("measure_changed_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL,
  ADD CONSTRAINT "milestone_acs_measure_complete" CHECK (
    ("measure_event_key" IS NULL) = ("measure_target" IS NULL)
    AND ("measure_event_key" IS NULL) = ("measure_window_days" IS NULL)
  ),
  ADD CONSTRAINT "milestone_acs_measure_valid" CHECK (
    ("measure_event_key" IS NULL
      OR (length(btrim("measure_event_key")) > 0 AND char_length("measure_event_key") <= 128))
    AND ("measure_target" IS NULL OR "measure_target" >= 1)
    AND ("measure_window_days" IS NULL OR "measure_window_days" BETWEEN 1 AND 90)
    AND ("measure_change_reason" IS NULL
      OR (length(btrim("measure_change_reason")) > 0 AND char_length("measure_change_reason") <= 2000))
  );
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "milestone_acs_measure_event_key_key"
  ON "milestone_acs" ("memex_id", "measure_event_key")
  WHERE "measure_event_key" IS NOT NULL AND "status" = 'active';
--> statement-breakpoint

-- ── 2. The kind of a sending key ────────────────────────────────────────────────────────
ALTER TABLE "memex_emission_keys"
  ADD COLUMN IF NOT EXISTS "kind" text NOT NULL DEFAULT 'test_results';
--> statement-breakpoint

ALTER TABLE "memex_emission_keys"
  ADD CONSTRAINT "memex_emission_keys_kind_valid"
    CHECK ("kind" IN ('test_results', 'outcome_events'));
--> statement-breakpoint

-- ── 3. Raw events, partitioned by the day they were received ────────────────────────────
CREATE TABLE "outcome_events" (
  "id"             uuid        NOT NULL DEFAULT gen_random_uuid(),
  "memex_id"       uuid        NOT NULL,
  "outcome_id"     uuid        NOT NULL,
  "behaviour_id"   uuid        NOT NULL,
  "event_id"       text        NOT NULL,
  "event_key"      text        NOT NULL,
  "subject"        text        NOT NULL,
  "occurred_at"    timestamptz NOT NULL,
  "spec_ref"       text,
  "sending_key_id" uuid,
  "received_at"    timestamptz NOT NULL DEFAULT now(),
  "count_pending"  boolean     NOT NULL DEFAULT true,
  CONSTRAINT "outcome_events_pkey" PRIMARY KEY ("id", "received_at")
) PARTITION BY RANGE ("received_at");
--> statement-breakpoint

-- Bounds are timestamptz, never date: a date bound is read in the session's time zone and
-- the partitions would overlap on any server not running UTC (0142 hit exactly that).
DO $$
DECLARE
  day_start timestamptz := date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  horizon   int := 60;   -- days ahead, as PARTITION_HORIZON_DAYS in test-event-retention.ts
  i         int;
  part      text;
BEGIN
  FOR i IN 0..horizon LOOP
    part := 'outcome_events_' || to_char((day_start + make_interval(days => i)) AT TIME ZONE 'UTC', 'YYYYMMDD');
    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS public.%I PARTITION OF public.outcome_events FOR VALUES FROM (%L) TO (%L)',
      part,
      day_start + make_interval(days => i),
      day_start + make_interval(days => i + 1));
    -- No direct way in for the runtime role (see RLS in the header).
    EXECUTE format('REVOKE ALL ON public.%I FROM memex_app', part);
  END LOOP;
END $$;
--> statement-breakpoint

CREATE INDEX "outcome_events_count_pending_idx"
  ON "outcome_events" ("memex_id", "received_at")
  WHERE "count_pending";
--> statement-breakpoint

-- ── 4. One event id, counted once per Memex ─────────────────────────────────────────────
CREATE TABLE "outcome_event_ids" (
  "memex_id"    uuid        NOT NULL,
  "event_id"    text        NOT NULL,
  "occurred_at" timestamptz NOT NULL,
  CONSTRAINT "outcome_event_ids_pkey" PRIMARY KEY ("memex_id", "event_id"),
  CONSTRAINT "outcome_event_ids_memex_id_memexes_id_fk"
    FOREIGN KEY ("memex_id") REFERENCES "memexes"("id") ON DELETE CASCADE
);
--> statement-breakpoint

CREATE INDEX "outcome_event_ids_occurred_at_idx" ON "outcome_event_ids" ("occurred_at");
--> statement-breakpoint

-- ── 5. The stored counts ────────────────────────────────────────────────────────────────
CREATE TABLE "outcome_subject_days" (
  "memex_id"     uuid NOT NULL,
  "behaviour_id" uuid NOT NULL,
  "day"          date NOT NULL,
  "subject"      text NOT NULL,
  CONSTRAINT "outcome_subject_days_pkey" PRIMARY KEY ("memex_id", "behaviour_id", "day", "subject"),
  CONSTRAINT "outcome_subject_days_memex_id_memexes_id_fk"
    FOREIGN KEY ("memex_id") REFERENCES "memexes"("id") ON DELETE CASCADE,
  CONSTRAINT "outcome_subject_days_behaviour_fk"
    FOREIGN KEY ("behaviour_id", "memex_id") REFERENCES "milestone_acs"("id", "memex_id") ON DELETE CASCADE
);
--> statement-breakpoint

CREATE INDEX "outcome_subject_days_day_idx" ON "outcome_subject_days" ("day");
--> statement-breakpoint

CREATE TABLE "outcome_daily_counts" (
  "memex_id"          uuid        NOT NULL,
  "behaviour_id"      uuid        NOT NULL,
  "day"               date        NOT NULL,
  "distinct_subjects" integer     NOT NULL,
  "event_count"       integer     NOT NULL,
  "last_received_at"  timestamptz NOT NULL,
  "updated_at"        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "outcome_daily_counts_pkey" PRIMARY KEY ("memex_id", "behaviour_id", "day"),
  CONSTRAINT "outcome_daily_counts_memex_id_memexes_id_fk"
    FOREIGN KEY ("memex_id") REFERENCES "memexes"("id") ON DELETE CASCADE,
  CONSTRAINT "outcome_daily_counts_behaviour_fk"
    FOREIGN KEY ("behaviour_id", "memex_id") REFERENCES "milestone_acs"("id", "memex_id") ON DELETE CASCADE,
  CONSTRAINT "outcome_daily_counts_counts_valid"
    CHECK ("distinct_subjects" >= 0 AND "event_count" >= "distinct_subjects")
);
--> statement-breakpoint

CREATE TABLE "outcome_window_counts" (
  "memex_id"          uuid        NOT NULL,
  "behaviour_id"      uuid        NOT NULL,
  "window_end_day"    date        NOT NULL,
  "window_days"       integer     NOT NULL,
  "distinct_subjects" integer     NOT NULL,
  "computed_at"       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "outcome_window_counts_pkey"
    PRIMARY KEY ("memex_id", "behaviour_id", "window_end_day", "window_days"),
  CONSTRAINT "outcome_window_counts_memex_id_memexes_id_fk"
    FOREIGN KEY ("memex_id") REFERENCES "memexes"("id") ON DELETE CASCADE,
  CONSTRAINT "outcome_window_counts_behaviour_fk"
    FOREIGN KEY ("behaviour_id", "memex_id") REFERENCES "milestone_acs"("id", "memex_id") ON DELETE CASCADE,
  CONSTRAINT "outcome_window_counts_valid"
    CHECK ("distinct_subjects" >= 0 AND "window_days" BETWEEN 1 AND 90)
);
--> statement-breakpoint

-- ── 6. Refusals ─────────────────────────────────────────────────────────────────────────
CREATE TABLE "outcome_event_refusals" (
  "memex_id"      uuid        NOT NULL,
  "hour"          timestamptz NOT NULL,
  "key_prefix"    text        NOT NULL,
  "reason"        text        NOT NULL,
  "event_key"     text        NOT NULL DEFAULT '',
  "refused_count" integer     NOT NULL,
  "first_seen_at" timestamptz NOT NULL DEFAULT now(),
  "last_seen_at"  timestamptz NOT NULL DEFAULT now(),
  "sample_detail" text,
  CONSTRAINT "outcome_event_refusals_pkey"
    PRIMARY KEY ("memex_id", "hour", "key_prefix", "reason", "event_key"),
  CONSTRAINT "outcome_event_refusals_memex_id_memexes_id_fk"
    FOREIGN KEY ("memex_id") REFERENCES "memexes"("id") ON DELETE CASCADE,
  CONSTRAINT "outcome_event_refusals_valid" CHECK (
    "hour" = date_trunc('hour', "hour" AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
    AND length(btrim("reason")) > 0 AND char_length("reason") <= 64
    AND char_length("event_key") <= 128
    AND "refused_count" >= 1
    AND "last_seen_at" >= "first_seen_at"
    AND ("sample_detail" IS NULL OR char_length("sample_detail") <= 500)
  )
);
--> statement-breakpoint

-- ── 7. RLS: ENABLE, never FORCE, one isolation policy per table ─────────────────────────
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'outcome_events', 'outcome_event_ids', 'outcome_subject_days',
    'outcome_daily_counts', 'outcome_window_counts', 'outcome_event_refusals'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_memex_isolation', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I
         USING (
           nullif(current_setting(''app.memex_id'', true), '''') IS NOT NULL
           AND "memex_id" = current_setting(''app.memex_id'', true)::uuid
         )
         WITH CHECK (
           nullif(current_setting(''app.memex_id'', true), '''') IS NOT NULL
           AND "memex_id" = current_setting(''app.memex_id'', true)::uuid
         )',
      t || '_memex_isolation', t);
    -- 0081's GRANT … ON ALL TABLES was a one-time statement; each later table grants itself.
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO memex_app', t);
  END LOOP;
END $$;
--> statement-breakpoint

-- ── 8. The drain's view across Memexes: ids and pending counts, nothing else ────────────
CREATE OR REPLACE FUNCTION outcome_events_backlog(max_memexes integer DEFAULT 100)
RETURNS TABLE (memex_id uuid, pending bigint, oldest_received_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT e.memex_id, count(*) AS pending, min(e.received_at) AS oldest_received_at
  FROM public.outcome_events e
  WHERE e.count_pending
  GROUP BY e.memex_id
  ORDER BY min(e.received_at)
  LIMIT greatest(1, least(coalesce(max_memexes, 100), 1000))
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION outcome_events_backlog(integer) FROM PUBLIC;
--> statement-breakpoint

GRANT EXECUTE ON FUNCTION outcome_events_backlog(integer) TO memex_app;
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
