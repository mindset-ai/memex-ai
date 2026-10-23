-- spec-600 t-3 (ac-4) — OUT OF BAND. A one-off DATA backfill, applied BY HAND.
--
-- ⚠ DELIBERATELY OUTSIDE THE MIGRATION RUNNER. It changes rows, not schema, and it touches
-- EVERY tenant; a backfill inside a DDL migration has stalled prod before (lock_timeout
-- bounds the wait, not the hold). The runner's readdirSync is non-recursive, so a file in
-- out-of-band/ is never picked up automatically. Same posture as 0138 / 0141 / 0145.
--
-- WHAT IT DOES. Until spec-600 t-2, a hand acceptance (POST /acs/:id/acceptance) wrote
-- only accepted_by / accepted_at, so an agent-PROPOSED criterion a person accepted stayed
-- `proposed` — outside the active set that coverage, phase assessment and the done check
-- count. dec-1 (option a): accepting a proposed criterion admits it. t-2 does that for
-- every acceptance from now on; this file admits the ones accepted BEFORE it shipped.
--
-- ⚠ ORDER: apply only AFTER the t-2 code is deployed to the target env. Before that, every
-- new acceptance would recreate the rows this file fixes.
--
-- ATTRIBUTION (std-32). actor_user_id NULL + actor_name 'spec-600 backfill' + channel
-- 'server': no person did this, and the activity feed says so instead of borrowing the
-- original acceptor's name. updated_at moves, which is the row's own WHEN.
--
-- JOURNAL. Each admission also writes an `ac_status_changed` row (proposed → active) to
-- spec_lifecycle_events, in the same statement. listAcAlignmentOverTime replays status
-- from that journal and falls back to TODAY's status when a criterion has no row — so
-- without it an admitted criterion would read active since its creation and rewrite every
-- past day of the alignment curve (the spec-566 t-6 defect). The row is dated at the
-- original accepted_at: the history then reads as if t-2 had existed when the person
-- accepted, which is what dec-1 says the acceptance meant.
--
-- ⚠ SIDE EFFECT: updated_at moving on an AC marks its Spec's code-grounding stale
-- (phase-assessment compares acs.updated_at to the grounding stamp). Acceptable for a
-- one-off; the count below lists every affected Spec.
--
-- ── BEFORE: count, per tenant and Spec, and get the owner's go-ahead (dec-1) ─────────────
--
--   SELECT n.slug AS namespace, m.slug AS memex, d.handle AS spec, count(*) AS acs
--   FROM acs a
--   JOIN documents d ON d.id = a.brief_id
--   JOIN memexes m   ON m.id = a.memex_id
--   JOIN namespaces n ON n.id = m.namespace_id
--   WHERE a.status = 'proposed' AND a.accepted_at IS NOT NULL
--   GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;
--
-- ── APPLY (int first, then prod) ─────────────────────────────────────────────────────────
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f 0171_spec600_admit_hand_accepted_proposed_acs.sql
--
-- Idempotent: a second run matches nothing. Re-run the count; it must return no rows.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

WITH admitted AS (
  UPDATE acs
  SET status        = 'active',
      updated_at    = now(),
      actor_user_id = NULL,
      actor_name    = 'spec-600 backfill',
      channel       = 'server'
  WHERE status = 'proposed'
    AND accepted_at IS NOT NULL
  RETURNING id, memex_id, brief_id, accepted_at
)
INSERT INTO spec_lifecycle_events
  (memex_id, brief_id, ac_id, kind, reason, from_status, to_status,
   actor_user_id, actor_name, channel, created_at)
SELECT memex_id, brief_id, id, 'ac_status_changed',
       'Admitted into the Spec by a hand acceptance made before spec-600 (one-off backfill, dec-1).',
       'proposed', 'active', NULL, 'spec-600 backfill', 'server', accepted_at
FROM admitted;

COMMIT;
