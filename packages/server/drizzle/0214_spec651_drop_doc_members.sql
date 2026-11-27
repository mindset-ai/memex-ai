-- spec-651: one permission level. Everyone who can open a Memex can do everything on
-- every Spec in it, so the per-Spec editor/reviewer role table (spec-118 dec-1) goes.
-- Nothing in the app reads or writes doc_members any more; assignment (doc_assignees)
-- and checkout (documents.checked_out_*) are untouched.
--
-- WHAT THIS FILE DOES, in order:
--   1. Replaces `move_doc` (last replaced by 0174) with 0174's body less one statement,
--      `UPDATE doc_members SET memex_id = …`. A plpgsql body resolves its tables when it
--      runs, so leaving that line would make every Memex-to-Memex move fail once the
--      table is gone. The RETURNS TABLE, grants and everything else are unchanged.
--   2. Drops doc_members.
--
-- ── STD-39, LOCK PROFILE ──
--   • CREATE OR REPLACE FUNCTION: catalogue-only (as 0163/0173/0174 describe). A move
--     already running keeps the body it started with.
--   • DROP TABLE takes ACCESS EXCLUSIVE on doc_members only, for the catalogue change.
--     The table is small (one row per Spec editor) and nothing references it, so the drop
--     removes it, its indexes, its CHECK and its RLS policy together with no rewrite of
--     any other table. lock_timeout bounds the wait behind a straggling reader from an old
--     revision still serving while this deploy rolls out; on timeout the file fails fast
--     and the next deploy retries it.
--
-- ── ORDER ──
--   The function is replaced BEFORE the drop, so there is no moment when move_doc names a
--   table that does not exist.
--
-- GROWTH. None: the table and its rows are removed; nothing is added.
--
-- Revert: none. The rows are per-Spec editor grants that no code reads; restoring the
-- capability would be new work (a fresh table, a fresh resolver), not an undo.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

CREATE OR REPLACE FUNCTION move_doc(
  p_doc_id        uuid,
  p_from_memex_id uuid,
  p_to_memex_id   uuid,
  p_user_id       uuid
)
RETURNS TABLE (
  new_handle            text,
  revoked_share_tokens  integer,
  removed_decision_deps integer,
  removed_task_deps     integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_doc_type   text;
  v_handle     text;
  v_prefix     text;
  v_attempt    integer := 0;
  v_done       boolean := false;
BEGIN
  IF p_from_memex_id = p_to_memex_id THEN
    RAISE EXCEPTION 'source and target memex must differ' USING ERRCODE = 'MX003';
  END IF;

  -- Lock the doc in the source memex; 404 if it isn't there.
  SELECT doc_type INTO v_doc_type
    FROM documents
   WHERE id = p_doc_id AND memex_id = p_from_memex_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'document % not found in source memex', p_doc_id USING ERRCODE = 'MX001';
  END IF;

  -- Authorization: the caller must be allowed in BOTH source and target Memex.
  -- (memexes / namespaces / org_memberships are not RLS-scoped tables.)
  IF NOT _memex_member(p_from_memex_id, p_user_id) THEN
    RAISE EXCEPTION 'not authorized in source memex' USING ERRCODE = 'MX002';
  END IF;
  IF NOT _memex_member(p_to_memex_id, p_user_id) THEN
    RAISE EXCEPTION 'not authorized in target memex' USING ERRCODE = 'MX002';
  END IF;

  -- spec-591 dec-13 (ac-37): a Spec's covering links (milestone_ac_specs) cannot follow
  -- it: their composite FK (spec_id, memex_id) → documents keeps a link inside one Memex,
  -- and the milestone AC they point at stays in the source. Deleted here, BEFORE the
  -- documents UPDATE below (which their FK would otherwise refuse), as the deps that
  -- would straddle the tenant wall are deleted further down (spec-293). Silent: the AC
  -- and any acceptance on it are untouched, and no history row is written. Owner
  -- context (SECURITY DEFINER), so RLS does not filter the delete.
  DELETE FROM milestone_ac_specs WHERE spec_id = p_doc_id;

  -- Per doc-30 / spec-105: specs → spec-N, standards → std-N, everything else → doc-N.
  v_prefix := CASE v_doc_type WHEN 'spec' THEN 'spec' WHEN 'standard' THEN 'std' ELSE 'doc' END;

  -- Re-mint the handle in the TARGET memex. The MAX+1 read is racy against a
  -- concurrent create/move into the same memex; retry on the unique violation
  -- (documents_memex_id_handle_unique). Owner-context read sees the real target
  -- rows (the app role would be RLS-filtered to the source and mint wrong).
  WHILE NOT v_done LOOP
    v_attempt := v_attempt + 1;
    SELECT v_prefix || '-' || (
             coalesce(max(cast(substring(handle from (v_prefix || '-([0-9]+)')) as integer)), 0) + 1
           )
      INTO v_handle
      FROM documents
     WHERE memex_id = p_to_memex_id;
    BEGIN
      -- spec-455 (dec-2, ac-17): a Spec takes the TARGET's bottom key in this same
      -- statement; a key from the source Memex's order would land it arbitrarily.
      -- The system assigned that position, so nobody placed it there: the placement
      -- attribution (dec-3) is cleared rather than left naming a placer of the old one.
      UPDATE documents
         SET memex_id = p_to_memex_id, handle = v_handle,
             board_key = CASE WHEN v_doc_type = 'spec'
                              THEN board_key_after((
                                     SELECT max(t.board_key)
                                       FROM documents t
                                      WHERE t.memex_id = p_to_memex_id
                                        AND t.doc_type = 'spec'
                                   ))
                              ELSE board_key
                         END,
             placed_by_user_id = CASE WHEN v_doc_type = 'spec' THEN NULL ELSE placed_by_user_id END,
             placed_by_name    = CASE WHEN v_doc_type = 'spec' THEN NULL ELSE placed_by_name END,
             placed_at         = CASE WHEN v_doc_type = 'spec' THEN NULL ELSE placed_at END,
             placed_channel    = CASE WHEN v_doc_type = 'spec' THEN NULL ELSE placed_channel END
       WHERE id = p_doc_id;
      v_done := true;
    EXCEPTION WHEN unique_violation THEN
      IF v_attempt >= 25 THEN
        RAISE;  -- give up after persistent contention rather than spin forever
      END IF;
    END;
  END LOOP;

  -- Re-point every doc-scoped artifact carrying a denormalised memex_id (dec-2).
  -- doc_comments covers ALL comment targets via the denormalised doc_id (dec-3).
  -- standard_clauses holds a Standard doc's body (matters for the dedupe merge,
  -- where personal Memexes carry seeded default Standards).
  UPDATE standard_clauses SET memex_id = p_to_memex_id WHERE doc_id     = p_doc_id;
  UPDATE doc_comments  SET memex_id = p_to_memex_id WHERE doc_id        = p_doc_id;
  UPDATE decisions     SET memex_id = p_to_memex_id WHERE doc_id        = p_doc_id;
  UPDATE tasks         SET memex_id = p_to_memex_id WHERE doc_id        = p_doc_id;
  UPDATE acs           SET memex_id = p_to_memex_id WHERE brief_id      = p_doc_id;
  UPDATE issues        SET memex_id = p_to_memex_id WHERE doc_id        = p_doc_id;
  UPDATE doc_assignees SET memex_id = p_to_memex_id WHERE doc_id        = p_doc_id;
  -- spec-591 dec-16 (ac-40): a Spec leaves EVERY tag behind. Tags belong to one Memex,
  -- so re-homing the links (0094 to 0173) kept tag_ids from the source: the moved Spec
  -- silently left its milestone (milestone reads scope links by document_tags.memex_id)
  -- and the target held dangling links to another Memex's tags. moveDoc has already
  -- removed them through the tag service, in this transaction, recording spec_left for a
  -- milestone tag (std-55 cl-2, cl-4); this DELETE is the function's own guarantee that no
  -- link survives the move. Silent, as for the covering links above: no count is returned.
  DELETE FROM document_tags WHERE document_id = p_doc_id;
  UPDATE clause_refs   SET memex_id = p_to_memex_id WHERE source_doc_id = p_doc_id;
  -- doc_sections, conversations, messages, ac_parent_links, task_satisfies_ac
  -- carry no memex_id — they follow via their FK chain to the moved rows.

  -- Any dep edge that now straddles two memexes is structurally invalid (the
  -- blocked party can't see the blocker across the tenant wall). Silent-delete,
  -- return the counts so the UI can surface a toast. Whole-Spec moves keep
  -- intra-Spec edges intact; only edges to OTHER specs left behind can straddle.
  WITH del AS (
    DELETE FROM decision_deps dd
     USING tasks w, decisions d
     WHERE dd.task_id = w.id AND dd.decision_id = d.id
       AND w.memex_id <> d.memex_id
       AND (w.doc_id = p_doc_id OR d.doc_id = p_doc_id)
    RETURNING 1
  ) SELECT count(*) INTO removed_decision_deps FROM del;

  WITH del AS (
    DELETE FROM task_deps wd
     USING tasks w1, tasks w2
     WHERE wd.task_id = w1.id AND wd.depends_on_id = w2.id
       AND w1.memex_id <> w2.memex_id
       AND (w1.doc_id = p_doc_id OR w2.doc_id = p_doc_id)
    RETURNING 1
  ) SELECT count(*) INTO removed_task_deps FROM del;

  -- Public share URLs are source-scoped and would break after the move; revoke them.
  WITH upd AS (
    UPDATE share_tokens SET revoked = TRUE
     WHERE document_id = p_doc_id AND revoked = FALSE
    RETURNING 1
  ) SELECT count(*) INTO revoked_share_tokens FROM upd;

  new_handle := v_handle;
  RETURN NEXT;
END;
$$;
--> statement-breakpoint

-- CREATE OR REPLACE keeps the owner and grants; restated so this file alone states the
-- posture: memex_app may CALL the move, nothing more.
REVOKE ALL ON FUNCTION move_doc(uuid, uuid, uuid, uuid) FROM PUBLIC;
--> statement-breakpoint

GRANT EXECUTE ON FUNCTION move_doc(uuid, uuid, uuid, uuid) TO memex_app;
--> statement-breakpoint

DROP TABLE IF EXISTS doc_members;
