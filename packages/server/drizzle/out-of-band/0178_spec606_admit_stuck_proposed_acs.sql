-- spec-606 t-2 (dec-2) — OUT OF BAND. A one-off DATA conversion, applied BY HAND.
--
-- ⚠ DELIBERATELY OUTSIDE THE MIGRATION RUNNER. It changes rows, not schema, and it touches
-- EVERY tenant; a backfill inside a DDL migration has stalled prod before (lock_timeout
-- bounds the wait, not the hold). The runner's readdirSync is non-recursive, so a file in
-- out-of-band/ is never picked up automatically. Same posture as 0171 (spec-600).
--
-- WHAT IT DOES. `proposed` was the AC spike's queue for an exceptional per-criterion flag,
-- but nothing ever moved a criterion out of it without certifying it, and coverage, phase
-- assessment and the done check count `active` only. Agents created proposed criteria in
-- bulk, so whole Specs read "0 active". spec-606 t-1 stops new ones (`ac` create no longer
-- takes `status`); this file ADMITS the ones already stuck — status only. It certifies
-- nothing: accepted_by / accepted_at / reviewed_reason are left exactly as they are, so an
-- admitted criterion reads untested until a tagged test proves it.
--
-- SCOPE. status = 'proposed' AND the owning Spec is NOT done. A closed Spec's criteria are
-- not changed after the fact (spec-566 dec-9, spec-583 dec-3): its proposed criteria stay
-- proposed and stay outside its coverage, as they always were.
--
-- ⚠ ORDER: apply only AFTER the t-1 code is deployed to the target env. Before that, agents
-- keep creating proposed criteria behind this file.
--
-- ATTRIBUTION (std-32). actor_user_id NULL + actor_name 'spec-606 conversion' + channel
-- 'server': no person did this, and the activity feed says so. updated_at moves, which is
-- the row's own WHEN.
--
-- JOURNAL. Each admission writes an `ac_status_changed` row (proposed → active) to
-- spec_lifecycle_events in the same statement. listAcAlignmentOverTime replays status from
-- that journal and falls back to TODAY's status when a criterion has no row — without it an
-- admitted criterion would read active since creation and rewrite every past day of the
-- alignment curve (spec-566 t-6). The row is dated now(), NOT backdated: unlike 0171, where
-- the hand acceptance was itself the admission, nothing admitted these criteria before today.
--
-- ⚠ SIDE EFFECTS, all expected:
--   • the converted Specs' coverage drops (new active, untested criteria), and a Spec in
--     `verify` may now hold at its done-gate where it passed before;
--   • updated_at moving marks each converted Spec's code-grounding stale (phase-assessment
--     compares acs.updated_at to the grounding stamp);
--   • no mutate(), so no SSE event: an open Spec page shows the change on its next load.
--
-- ── BEFORE: count, per Memex and Spec, and get the owner's go-ahead (spec-606 ac-4) ──────
--
--   SELECT n.slug || '/' || m.slug AS memex, d.handle AS spec, d.status, count(*) AS acs
--   FROM acs a
--   JOIN documents d  ON d.id = a.brief_id
--   JOIN memexes m    ON m.id = a.memex_id
--   JOIN namespaces n ON n.id = m.namespace_id
--   WHERE a.status = 'proposed' AND d.status <> 'done'
--   GROUP BY 1, 2, 3 ORDER BY 4 DESC, 1, 2;
--
-- ── APPLY (int first, then prod) ─────────────────────────────────────────────────────────
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f 0178_spec606_admit_stuck_proposed_acs.sql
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
      actor_name    = 'spec-606 conversion',
      channel       = 'server'
  FROM documents d
  WHERE acs.status = 'proposed'
    AND d.id = acs.brief_id
    AND d.status <> 'done'
  RETURNING acs.id, acs.memex_id, acs.brief_id
)
INSERT INTO spec_lifecycle_events
  (memex_id, brief_id, ac_id, kind, reason, from_status, to_status,
   actor_user_id, actor_name, channel, created_at)
SELECT memex_id, brief_id, id, 'ac_status_changed',
       'Admitted into the Spec by the spec-606 conversion: it was stuck in proposed, which nothing could admit. Not verified: it reads untested until a tagged test proves it.',
       'proposed', 'active', NULL, 'spec-606 conversion', 'server', now()
FROM admitted;

COMMIT;
