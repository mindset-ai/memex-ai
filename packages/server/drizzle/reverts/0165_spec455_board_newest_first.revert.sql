-- spec-455 t-9: revert 0165 — back to 0163's board: the oldest-first seed, and a new
-- Spec at the BOTTOM of its Memex.
--
-- Revert this BEFORE 0163's revert if both are wanted: 0165's trigger function calls
-- board_key_between, and 0163's revert drops board_key_after, which that calls.
--
-- Order matters: documents_assign_board_key goes back to 0163's body FIRST (it calls
-- board_key_between, and plpgsql resolves calls at run time, so dropping the function
-- under the new body would make every key-less Spec insert fail), then 0163's guard and
-- seed run again — every Spec of every Memex, archived included, oldest created first
-- within each band — and the two key functions 0165 added are dropped last. The trigger
-- function below is 0163's definition, verbatim.
--
-- The re-seed overwrites every board order made since 0165, so it also clears the four
-- placed_* columns on every re-seeded row, as 0165 did: each position is system-assigned
-- again, and attribution left behind would name a placer of a position that no longer
-- exists.
--
-- Locks: as 0165 — ROW EXCLUSIVE on documents plus a row lock on every Spec row until
-- COMMIT, no ACCESS EXCLUSIVE, lock_timeout bounding every wait.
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

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "documents"
     WHERE "doc_type" = 'spec'
     GROUP BY "memex_id"
    HAVING count(*) >= 7388168
  ) THEN
    RAISE EXCEPTION 'board key seed overflow: a Memex holds 31*62^3 or more Specs';
  END IF;
END;
$$;

UPDATE "documents" AS d
SET "board_key" =
      substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', ((seed.n + 7388168) / 238328)::int % 62 + 1, 1)
   || substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', ((seed.n + 7388168) / 3844)::int % 62 + 1, 1)
   || substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', ((seed.n + 7388168) / 62)::int % 62 + 1, 1)
   || substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', ((seed.n + 7388168) % 62)::int + 1, 1)
   || 'V',
    "placed_by_user_id" = NULL,
    "placed_by_name"    = NULL,
    "placed_at"         = NULL,
    "placed_channel"    = NULL
FROM (
  SELECT "id",
         row_number() OVER (
           PARTITION BY "memex_id"
           ORDER BY CASE "status"
                      WHEN 'done'    THEN 0
                      WHEN 'verify'  THEN 1
                      WHEN 'build'   THEN 2
                      WHEN 'specify' THEN 3
                      WHEN 'draft'   THEN 4
                      ELSE 5
                    END,
                    "created_at",
                    "id"
         ) AS n
    FROM "documents"
   WHERE "doc_type" = 'spec'
) AS seed
WHERE d."id" = seed."id";

DROP FUNCTION IF EXISTS board_key_between(text, text);
DROP FUNCTION IF EXISTS board_key_before(text);

COMMIT;
