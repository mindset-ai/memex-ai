-- spec-455 t-9: revert 0165 — a new Spec lands at the BOTTOM of its Memex again.
--
-- What it does: documents_assign_board_key goes back to 0163's body (verbatim, below),
-- then the five functions 0165 added (three key functions, board_key_lock_id and
-- board_key_compact) are dropped. The trigger function comes FIRST because it calls
-- them, and plpgsql resolves calls at run time: dropping them under the new body would
-- make every key-less Spec insert fail. placeSpecs (board-placement.ts) also calls
-- board_key_lock_id: revert that code with this file, or every placement fails.
--
-- What it leaves alone: every board_key. 0165's newest-first seed, every drag made since
-- and every compaction are kept, along with their placement attribution. Each key is a valid key under
-- either trigger, so nothing needs re-keying; re-running 0163's oldest-first seed would
-- bring back the reversed board 0165 exists to fix, and wipe every drag. Legacy statuses
-- keep the band 0165 gave them.
--
-- Run this BEFORE 0163's revert if both are wanted: 0163's revert drops the board_key
-- column, the trigger and documents_assign_board_key itself, so this file run after it
-- would re-create a trigger function over a column that no longer exists, attached to
-- nothing.
--
-- Locks: catalogue-only (CREATE OR REPLACE FUNCTION, DROP FUNCTION); no table lock, no
-- row touched. lock_timeout still bounds the wait for the catalogue locks.
--
-- Then un-record the file so the runner would apply it again:
--   psql "$DATABASE_URL" -c "DELETE FROM manual_migrations WHERE filename = '0165_spec455_board_newest_first';"

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION documents_assign_board_key()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.doc_type = 'spec' AND NEW.board_key IS NULL THEN
    NEW.board_key := board_key_after((
      SELECT max(board_key)
        FROM documents
       WHERE memex_id = NEW.memex_id
         AND doc_type = 'spec'
    ));
  END IF;
  RETURN NEW;
END;
$$;

DROP FUNCTION IF EXISTS board_key_compact(uuid, boolean);
DROP FUNCTION IF EXISTS board_key_compact(uuid);
DROP FUNCTION IF EXISTS board_key_lock_id(uuid);
DROP FUNCTION IF EXISTS board_key_below(text, text);
DROP FUNCTION IF EXISTS board_key_between(text, text);
DROP FUNCTION IF EXISTS board_key_before(text);

COMMIT;
