-- spec-455 t-9 (dec-2 revised, dec-5; ac-7, ac-11, ac-16, ac-17, ac-25) — the board
-- starts newest first, and a new Spec lands at the top of its own column.
--
-- WHY. 0163 seeded each band OLDEST created first, which reversed every column of the
-- board: before spec-455 the board listed newest first. dec-2 is revised to seed newest
-- first. And with a newest-first seed, a new Spec keyed at the bottom of the Memex
-- (0163's trigger) would appear under the oldest Spec of its column, unlike the old
-- board, so dec-5 moves it to the top of the column it is created in.
--
-- WHAT THIS FILE DOES, in order:
--   1. `board_key_before(k)`: the SQL twin of `keyBetween(null, k)` — the prepend rule of
--      @memex/shared's board-key module (`before`; see OPEN ENDS there): k is padded with
--      '0' to at least 5 digits, its STEP PREFIX runs through the first digit that is not
--      '0' (never narrower than 5), and that prefix steps down one unit with borrow; a
--      result ending in '0' steps down once more, so it is never a prefix of k. Only a
--      prefix at the floor of its width ('0…01') has no smaller value; it extends to that
--      many zeros + 'z'. NULL is the empty board: 'V'.
--   2. `board_key_between(a, b)`: the SQL twin of `keyBetween(a, b)`, all of it. NULL ends
--      are open: (NULL, NULL) is 'V', (a, NULL) is board_key_after(a), (NULL, b) is
--      board_key_before(b). With both ends it is the in-gap midpoint, ported from the TS
--      `between` step for step: copy the shared prefix; while the parting digits are
--      adjacent, descend under a's digit into the open-topped sub-gap (so the result is
--      never a prefix of b); then the midpoint digit, which is never '0'. A tie (a = b)
--      is the gap of keys that extend a: its midpoint, a || 'V'.
--   3. `board_key_below(lo, hi)`: the SQL twin of `keyBelow(lo, hi)` — the key a new Spec
--      at the top of a column takes. It LEANS TOWARD hi: the largest key of width w below
--      hi, for the narrowest w ≥ 5 at which that key is still above lo (lo NULL: any
--      key) — hi read at width w (truncated, or padded with '0') stepped down one unit,
--      twice when that leaves a trailing '0', so it is never a prefix of hi and never ends
--      in '0'. The walk starts past the digits lo shares with hi (at those widths the step
--      lands below lo, so skipping them changes no answer) and always ends by
--      w = max(len lo, len hi) + 1. lo >= hi is refused.
--   The three validate exactly as the TS does — base-62, no trailing '0', at most 256
--   characters in and out, the ends in order as bytes — and raise 22023 wherever the TS
--   throws a RangeError. IMMUTABLE, table-free, SECURITY INVOKER, search_path pinned
--   (public, pg_temp), as board_key_after. Parity with the TS is proven over corpora of
--   thousands of pairs (seeded random, a 0/1/z alphabet for the floor and second-step
--   paths, ties, prefixes, long keys, the cap) by
--   board-key-sql-parity.spec-455.integration.test.ts (ac-25).
--   4. `board_key_compact(memex_id, nowait)`: ORDER-PRESERVING COMPACTION of one Memex.
--      `board_key_lock_id(memex_id)` beside it is the per-Memex advisory lock key,
--      hashtextextended(memex_id::text, 455) — the ONE definition; placeSpecs calls it
--      too (see CONCURRENCY). Compaction locks
--      that Memex's Spec rows in id order (FOR NO KEY UPDATE, placement's order; with
--      nowait = true, the trigger's mode, a locked row raises 55P03 instead), then
--      one UPDATE rewrites every Spec key (archived included) to boardSeedKey(n), n the
--      row's position in `ORDER BY board_key, id` — the board order is exactly what it
--      was, only the keys are short again (5 characters, 62 units apart). It writes
--      board_key only (no placed_*, nothing else), skips rows already at their seed, and
--      returns how many it rewrote. SECURITY INVOKER with a pinned search_path and an
--      explicit memex_id filter: under RLS it can only see — so only rewrite — the
--      current tenant's rows. It is the trigger's backstop (item 6); it can also be run
--      by hand. Not table-free, so not IMMUTABLE.
--   5. The re-seed (dec-2 revised): every Spec of every Memex, archived included, placed
--      or not, gets `boardSeedKey(n)` from a per-Memex row_number() n — the SAME key
--      expression as 0163 (seeds mid-space from 'V001V') — in the bands done, verify,
--      build, specify, draft, NEWEST created_at first within a band, then id. A legacy
--      status goes in the band of the column the board shows it in (the UI's columnOf):
--      'implementation' with build, 'review' with specify; any other status after draft.
--      0163's overflow guard is repeated first, then every Spec row is locked in id order
--      (see LOCK PROFILE), then the UPDATE. On int this overwrites 0163's reversed seed and
--      every drag made since; on prod 0163 and 0165 run back to back, so prod never shows
--      the reversed board.
--      The same UPDATE clears all four placed_* columns on every re-seeded row: each
--      position is now system-assigned, so nobody placed a Spec there, and attribution
--      left behind would name a placer of a position that no longer exists (as move_doc
--      clears it, 0163).
--   6. `documents_assign_board_key()` gets dec-5's rule. For a Spec inserted with no key:
--        F = the smallest key in the new row's Memex among the Specs in the new row's
--            COLUMN — its status, with 'review' and 'specify' one column and
--            'implementation' and 'build' one column, as the board shows them. Archived
--            Specs count: they hold board positions like any other.
--        P = the largest key in that Memex below F's (NULL when F's is the smallest).
--        The new key is board_key_below(P, F): it sorts before every Spec of its column
--        and after every Spec that preceded that column's first Spec, so it tops its
--        column without outranking work in other phases.
--        If that key is longer than 64 characters, or no key of 256 fits (22023), the
--        trigger compacts the Memex (item 4), re-reads P and F, and answers again — from
--        seeds 62 units apart, a 5-character key. Logged at NOTICE.
--        An empty column: unchanged — board_key_after(max), the bottom key.
--      An explicit key is still kept. The trigger itself is not re-created: 0163's
--      documents_assign_board_key trigger calls the function by name.
--
--   KEY GROWTH, AND WHY COMPACTION IS THE BACKSTOP. A phase move never changes a key (a
--   Spec keeps its place), and every new Spec takes the gap directly above its column,
--   so the same gap is answered again and again. Measured through the real trigger:
--     • Drafts only (P fixed, each new Spec the next F): bisecting (P, F) added a
--       character every 5–6 creations and hit the 256 cap at about 1,260; leaning
--       toward F (board_key_below) spends one width per ~61 creations — 29 characters
--       after 1,500, the cap only at 15,372.
--     • Create, then advance it to Specify: the advanced Spec becomes the next P with
--       no room left under F, so EVERY cycle adds a character whatever the rule — the
--       cap at about 252 cycles. The reviewer simulated leans of 1/2 to 1/16 and
--       hybrids; all reach the cap somewhere between ~505 and ~1,512 cycles, because new
--       Specs at the top of Draft and advanced Specs at the bottom of Specify crowd the
--       same key boundary. No key rule bounds this; only rewriting keys does.
--   So the trigger compacts (item 4) once the new key would pass 64 characters — the
--   same headroom placement's re-key uses (PLACEMENT_HEADROOM, board-placement-plan.ts).
--   64 leaves the cap four times away, buys ~60 cycles of the worst pattern between
--   compactions, and keeps keys short enough that every comparison stays cheap.
--   Measured with compaction (scratch database, 15- and 600-Spec Memexes, the same at
--   both sizes; no stored key ever passed 64; no fallback; no warning):
--     • drafts only, 4,000 creations:            1 compaction (at ~3,600)
--     • create-then-advance, 1,000 cycles:       16 compactions (one per ~63)
--     • create 3, advance the newest, 1,000:     5 compactions (one per ~200)
--   A compaction rewrites the Memex's Specs once. Measured locally, every Spec re-keyed:
--   600 Specs 16–60 ms, 5,000 about 230 ms, 20,000 about 1.4 s (the reviewer's
--   cost.mjs); a compacting insert averaged 17–20 ms on a 600-Spec Memex against a 3–4 ms
--   median insert. That ceiling is accepted: the largest Memex holds hundreds of Specs,
--   compaction happens at most about once per 63 creations even in the worst pattern
--   (once per ~3,600 in the ordinary one), it never waits on anyone (below), and a
--   whole-Memex rewrite is the one shape that is simple to prove order-preserving.
--   Windowed compaction — re-keying only the crowded run, as placement's widening
--   planner does — would cut the cost but is a second planner in plpgsql (placement's
--   is TypeScript, and does not fall out for the trigger), so it is not built now.
--

--   TIES. P is the largest key STRICTLY below F's, not the row immediately before F in
--   (board_key, id) order. The two are the same row unless a Spec of another phase is
--   tied with F on its key and precedes it by id — then no key lies strictly between
--   that row and F. Taking the gap below the tied key keeps the user-visible promise (the
--   top of its own column) and never fails; the only cost is that the new Spec also sorts
--   before the other-phase Specs tied with F, which no column shows. Ties come only from
--   concurrent placements into one gap (dec-1), so this is rare.
--
--   THE CAP, AND THE LAST RESORT. board_key_below raises 22023 when no key of at most 256
--   characters lies above P and below F. The trigger catches exactly that SQLSTATE
--   (invalid_parameter_value — never WHEN OTHERS: any other error is a defect and must
--   abort the insert) and compacts, after which a 5-character key always exists. The
--   compaction never waits: it TRIES the Memex's advisory lock exclusively, then takes
--   the Memex's Spec row locks with NOWAIT. If another transaction holds the advisory
--   lock (an open placement or insert of this Memex) or any of those rows, the refusal
--   is 55P03 and compaction is DEFERRED (a NOTICE) to a later insert; this one keeps its
--   key if it is a valid one (at most 256 characters, just past the headroom). A
--   lock_timeout expiry is also 55P03 and is also treated as a deferral, which is
--   harmless: nothing was written. Only when it has
--   none — the cap reached AND compaction deferred — does the trigger RAISE a WARNING
--   naming the Memex, the status and the lengths of F and P (std-50 / std-53: never
--   silent) and fall back to the bottom key, board_key_after(max), so the insert still
--   never fails. That fallback itself can raise only if the Memex's max is 'z' × 256,
--   exactly as 0163's trigger could.
--
--   CONCURRENCY. A compaction replaces every key of a Memex, so a key computed from the
--   keys BEFORE it must never be written AFTER it. Two races did exactly that (both
--   reproduced): a placement that read the board and planned its keys while a compacting
--   insert was open, then wrote them after it committed (the Spec landed far from the
--   drop); and an insert whose trigger read P and F while another transaction's
--   compaction was uncommitted, then committed a pre-compaction key (far from the top
--   of its column, past the headroom). The per-Memex advisory lock board_key_lock_id
--   closes both:
--     • the trigger, and placeSpecs inside its transaction, take it SHARED before reading
--       the board. SHARED holders never block each other: inserts and placements of one
--       Memex run side by side as before.
--     • compaction takes it EXCLUSIVE with a try that never waits (a transaction's own
--       SHARED hold does not block its own try; anyone else's does, and compaction is
--       deferred). Held until the compacting transaction commits.
--   So a reader either runs before a compaction starts (and the compaction is deferred
--   while it holds the lock) or waits for that compaction's transaction to commit — the
--   one wait in the scheme, normally tens of ms — and then reads the compacted keys:
--   under READ COMMITTED every statement in the (VOLATILE) trigger function takes a new
--   snapshot, so the lookups after the lock see the committed compaction (proven with
--   two connections in board-key-concurrency.spec-455.integration.test.ts). Assumes READ
--   COMMITTED, the app's isolation level. A transaction that holds row locks from
--   earlier statements and then waits for the advisory lock could still meet a deadlock
--   with a compacting transaction; Postgres would detect it and abort one with 40P01,
--   which surfaces as an error — nothing retries it (withSeqRetry retries only 23505).
--   For today's callers the risk is theoretical: a Spec insert is a single-statement
--   autocommit, and a placement is a fresh top-level transaction that takes the
--   advisory lock before any row lock.
--
--   std-8. Compaction rewrites other Specs' keys inside the inserting statement, not
--   through mutate(). It keeps their relative order, but concurrent readers holding the
--   old keys see a mix of old and new keys until they refetch; the creation's own bus
--   event makes the board refetch every Spec (SpecList reloads on any document event),
--   and a failed placement refetches too (useSpecBoard), so the board converges on the
--   server's keys.

-- ── STD-39, LOCK PROFILE ──
--   apply-hand-migrations.mjs runs a file's statements in ONE transaction, and locks
--   accumulate until COMMIT.
--   • CREATE OR REPLACE FUNCTION ×6, and one DROP FUNCTION IF EXISTS: catalogue-only,
--     no table lock.
--   • The guard: one aggregate over the Spec rows under ACCESS SHARE.
--   • The lock step: SELECT … ORDER BY id FOR NO KEY UPDATE over the Spec rows (ROW
--     SHARE on documents, which blocks no reads, inserts or updates of other rows) takes
--     every Spec row lock in id order. Placement (board-placement.ts) and
--     board_key_compact lock their rows the same way, so all take row locks in one global
--     order and cannot deadlock: without this step the UPDATE would lock rows in its join
--     order and could cross a concurrent placement holding some of them. NO KEY UPDATE is
--     the lock the UPDATE takes anyway (no key column changes); FOR UPDATE would also
--     block the KEY SHARE locks foreign-key checks take on a referenced Spec row (an
--     insert of a comment, task or AC on that Spec).
--   • The re-seed UPDATE takes ROW EXCLUSIVE on documents — which blocks no reads and no
--     inserts — over rows it already holds, writing one new tuple per Spec row (low
--     thousands across all Memexes in prod; the largest Memex holds hundreds). board_key
--     is indexed (documents_spec_board_key_idx, 0163), so no update is HOT and each
--     touches every documents index once: bounded by the Spec count, milliseconds to low
--     seconds. Until COMMIT an edit to a Spec row (a title, a status, a drag) waits;
--     non-Spec documents are not touched. The window sort is over the Spec rows only.
--   • No ACCESS EXCLUSIVE anywhere: unlike 0163, nothing here alters the table.
--   • lock_timeout bounds every wait (as 0163): if a live transaction holds a Spec row
--     for 5s the file fails fast, rolls back whole, and the next deploy retries.
--   • Lock order: documents is the only table locked; its rows in id order.
--   • A Spec INSERTED while the re-seed runs is not in the UPDATE's snapshot. It keeps
--     the key its trigger computed (whichever function body its transaction saw) — a
--     valid key, at the bottom of the board or the top of its column — and is never
--     lost or unkeyed. Spec creation is human-rate, so this is a vanishingly small window.
--   The e2e cold-template build pipes each file through `psql -f` in autocommit, where
--   SET LOCAL only warns and each statement commits alone (so the lock step's locks end
--   with its statement — harmless on a fresh template with no concurrent writers). Every
--   statement here is still correct one at a time: the key functions exist before the
--   trigger function that calls them, and the guard precedes the re-seed.
--
-- ── WRITE-PATH COST (std-39) ──
--   Every INSERT into documents still runs the trigger. For a non-Spec row, or a Spec with
--   a key, it is one comparison. For a key-less Spec it is TWO lookups, both on the
--   partial index (memex_id, board_key) WHERE doc_type = 'spec':
--     • F: min(board_key) for that Memex AND column. The index has no status column, so
--       the planner walks that Memex's index range in key order, filtering on status,
--       until the first match (or aggregates the range) — bounded by that one Memex's
--       Spec count (hundreds at most), never another Memex or another doc type. A Draft
--       or Specify Spec, the phases Specs are created in, sits near the END of the order,
--       so this is the longer walk; at hundreds of rows it is microseconds, and an index
--       with status in it would be one more index for every documents write to maintain
--       for no measurable gain.
--     • P: max(board_key) below F's key — a backward index scan from F, stopping at the
--       first row. (Or, for an empty column, max(board_key) as before.)
--   Plus the key arithmetic (one or two widths for the keys a board holds, each a few
--   string builtins), and the entry into one plpgsql EXCEPTION block (a subtransaction
--   that writes nothing, so it is never assigned an XID). RARELY (the measured
--   frequencies above) the insert also compacts its Memex: one exclusive advisory try, one
--   NOWAIT lock pass over that Memex's Spec rows and one UPDATE of those whose key
--   changes — bounded by that Memex's Spec count (see the measured ceiling above). The
--   advisory and row locks are held to the inserting transaction's COMMIT, so a
--   placement or insert in that Memex waits that long. Every key-less Spec insert also
--   takes the SHARED advisory lock: an in-memory lock, free when uncontended. UPDATEs
--   fire nothing, as before.
--
-- ── RLS (std-36) — WHY THE TRIGGER STAYS SECURITY INVOKER ──
--   0163's argument holds unchanged for the new lookups: as the runtime role memex_app
--   (RLS-subject, ENABLE never FORCE), the documents policy's USING clause filters F, P
--   and the bottom-key max() to rows whose memex_id equals the app.memex_id GUC, and the
--   inserted row must ALSO pass the policy's WITH CHECK (memex_id = app.memex_id), which
--   Postgres evaluates after BEFORE ROW triggers. So every insert that can commit has
--   app.memex_id = NEW.memex_id, and every lookup it ran saw precisely that Memex's rows;
--   an insert under another (or no) tenant computes a key from the wrong view, then fails
--   the WITH CHECK and never lands. As the table owner (migrations, move_doc, local dev,
--   the owner test suite) RLS does not apply and the WHERE memex_id filter scopes each
--   lookup. SECURITY DEFINER would add nothing for a committed row and would hand
--   memex_app a function reading across the tenant wall. board_key_compact is INVOKER
--   too: its lock pass and UPDATE are filtered by the same USING clause, so under a
--   tenant's context it rewrites that tenant's rows only (called for another Memex it
--   rewrites nothing), and a compaction run by an insert that then fails the WITH CHECK
--   rolls back with it. Proven under the restricted role by
--   board-key-trigger.spec-455.rls-restricted.test.ts, where another Memex holds rows
--   that would change F, P and the empty-column answer if the trigger saw them, and
--   where compaction is called across the wall.
--
-- move_doc (0163) is UNCHANGED: a Spec moved in from another Memex still takes the
-- destination's bottom key (dec-5 covers new Specs only).
--
-- ── MIGRATION TESTS ──
--   board-key-migration.spec-455.integration.test.ts executes 0163's seed and then this
--   file's guard, lock step and re-seed (found by content) inside a rolled-back
--   transaction, so the statements the tests prove are the statements that ship. It also
--   drives the trigger through the growth patterns above (1,500 Drafts; 1,000 cycles of
--   create-then-advance and of create-3-advance-the-newest) and checks every new Spec
--   tops its column, with no key past 64 and no fallback.
--
-- Revert: drizzle/reverts/0165_spec455_board_newest_first.revert.sql.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

-- keyBetween(null, k) in SQL — the prepend rule (`before` in board-key.ts). See item 1
-- of the header.
CREATE OR REPLACE FUNCTION board_key_before(k text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path = public, pg_temp
AS $$
DECLARE
  digits constant text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  w      integer;
  padded text;
  result text;
  i      integer;
  pass   integer;
BEGIN
  IF k IS NULL THEN
    RETURN 'V';
  END IF;
  IF length(k) > 256 THEN
    RAISE EXCEPTION 'Board key too long: % characters (at most 256)', length(k)
      USING ERRCODE = '22023';
  END IF;
  IF (k COLLATE "C") !~ '^[0-9A-Za-z]*[1-9A-Za-z]$' THEN
    RAISE EXCEPTION 'Not a board key: % (expected base-62 digits 0-9A-Za-z, not ending in "0")', k
      USING ERRCODE = '22023';
  END IF;
  padded := rpad(k, greatest(length(k), 5), '0');
  -- The step prefix: through the first digit that is not '0', at least 5 wide. A valid
  -- key ends in a non-'0' digit, so that digit always exists.
  w := greatest(5, length(substring(padded COLLATE "C" from '^0*')) + 1);
  result := left(padded, w);
  -- Decrement at width w, with borrow: the rightmost non-'0' digit drops by one and every
  -- digit right of it becomes 'z'. A second pass runs only when the first left a
  -- trailing '0' (the result would otherwise be a prefix of k). NULL is below zero.
  FOR pass IN 1..2 LOOP
    EXIT WHEN pass = 2 AND right(result, 1) <> '0';
    i := w;
    WHILE i >= 1 AND substr(result, i, 1) = '0' LOOP
      i := i - 1;
    END LOOP;
    IF i < 1 THEN
      result := NULL;
      EXIT;
    END IF;
    result := left(result, i - 1)
           || substr(digits, strpos(digits, substr(result, i, 1)) - 1, 1)
           || repeat('z', w - i);
  END LOOP;
  IF result IS NULL OR (result COLLATE "C") ~ '^0*$' THEN
    -- The floor of the width: extend to w zeros + 'z'.
    result := repeat('0', w) || 'z';
  END IF;
  IF length(result) > 256 THEN
    RAISE EXCEPTION 'Board key too long: the gap needs % characters (at most 256); re-key a neighbour', length(result)
      USING ERRCODE = '22023';
  END IF;
  RETURN result;
END;
$$;
--> statement-breakpoint

-- keyBetween(a, b) in SQL — the whole public function. See item 2 of the header.
CREATE OR REPLACE FUNCTION board_key_between(a text, b text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path = public, pg_temp
AS $$
DECLARE
  digits constant text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  lo     integer[] := '{}';
  hi     integer[] := '{}';
  k      text;
  i      integer;
  l      integer;
  h      integer;
  result text := '';
BEGIN
  IF b IS NULL THEN
    RETURN board_key_after(a);  -- board_key_after(NULL) is 'V' = keyBetween(null, null)
  END IF;
  IF a IS NULL THEN
    RETURN board_key_before(b);
  END IF;
  -- Validate a, then b, as the TS does (length first, then the grammar).
  FOREACH k IN ARRAY ARRAY[a, b] LOOP
    IF length(k) > 256 THEN
      RAISE EXCEPTION 'Board key too long: % characters (at most 256)', length(k)
        USING ERRCODE = '22023';
    END IF;
    IF (k COLLATE "C") !~ '^[0-9A-Za-z]*[1-9A-Za-z]$' THEN
      RAISE EXCEPTION 'Not a board key: % (expected base-62 digits 0-9A-Za-z, not ending in "0")', k
        USING ERRCODE = '22023';
    END IF;
  END LOOP;
  FOR i IN 1..length(a) LOOP
    lo := lo || (strpos(digits, substr(a, i, 1)) - 1);
  END LOOP;
  IF (a COLLATE "C") = (b COLLATE "C") THEN
    -- A tie: the gap of keys that extend a, whose top is open (62 = one past 'z').
    hi := lo || 62;
  ELSIF (a COLLATE "C") > (b COLLATE "C") THEN
    RAISE EXCEPTION 'Board keys out of order: % > %', a, b
      USING ERRCODE = '22023';
  ELSE
    FOR i IN 1..length(b) LOOP
      hi := hi || (strpos(digits, substr(b, i, 1)) - 1);
    END LOOP;
  END IF;
  -- The shared prefix (a missing digit reads as 0). lo < hi, so they part.
  i := 1;
  WHILE coalesce(lo[i], 0) = coalesce(hi[i], 0) LOOP
    result := result || substr(digits, hi[i] + 1, 1);
    i := i + 1;
  END LOOP;
  l := coalesce(lo[i], 0);
  h := hi[i];
  -- Adjacent digits: descend under lo's digit into the sub-gap below prefix || h, whose
  -- top is open, so the result is never a prefix of b.
  WHILE h - l < 2 LOOP
    result := result || substr(digits, l + 1, 1);
    i := i + 1;
    l := coalesce(lo[i], 0);
    h := 62;
  END LOOP;
  result := result || substr(digits, (l + h) / 2 + 1, 1);
  IF length(result) > 256 THEN
    RAISE EXCEPTION 'Board key too long: the gap needs % characters (at most 256); re-key a neighbour', length(result)
      USING ERRCODE = '22023';
  END IF;
  RETURN result;
END;
$$;
--> statement-breakpoint

-- keyBelow(lo, hi) in SQL: a key just below hi that still sits above lo. See item 3
-- of the header.
CREATE OR REPLACE FUNCTION board_key_below(lo text, hi text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path = public, pg_temp
AS $$
DECLARE
  digits constant text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  w      integer;
  s      text;
  i      integer;
  pass   integer;
BEGIN
  IF lo IS NOT NULL THEN
    IF length(lo) > 256 THEN
      RAISE EXCEPTION 'Board key too long: % characters (at most 256)', length(lo)
        USING ERRCODE = '22023';
    END IF;
    IF (lo COLLATE "C") !~ '^[0-9A-Za-z]*[1-9A-Za-z]$' THEN
      RAISE EXCEPTION 'Not a board key: % (expected base-62 digits 0-9A-Za-z, not ending in "0")', lo
        USING ERRCODE = '22023';
    END IF;
  END IF;
  IF hi IS NULL THEN
    RAISE EXCEPTION 'Not a board key: NULL (a key below needs an upper key)'
      USING ERRCODE = '22023';
  END IF;
  IF length(hi) > 256 THEN
    RAISE EXCEPTION 'Board key too long: % characters (at most 256)', length(hi)
      USING ERRCODE = '22023';
  END IF;
  IF (hi COLLATE "C") !~ '^[0-9A-Za-z]*[1-9A-Za-z]$' THEN
    RAISE EXCEPTION 'Not a board key: % (expected base-62 digits 0-9A-Za-z, not ending in "0")', hi
      USING ERRCODE = '22023';
  END IF;
  IF lo IS NOT NULL AND (lo COLLATE "C") >= (hi COLLATE "C") THEN
    RAISE EXCEPTION 'Board keys out of order: % >= %', lo, hi
      USING ERRCODE = '22023';
  END IF;
  -- Skip the digits lo (0-padded; NULL is all 0) shares with hi: at those widths the
  -- step lands below lo. lo < hi, so they part inside hi.
  i := 1;
  WHILE substr(hi, i, 1) = coalesce(nullif(substr(coalesce(lo, ''), i, 1), ''), '0') LOOP
    i := i + 1;
  END LOOP;
  w := greatest(5, i);
  LOOP
    -- hi read at width w (truncated, or padded with '0'), stepped down one unit: the
    -- rightmost non-'0' digit drops by one and every digit right of it becomes 'z'.
    -- A second step only when the first leaves a trailing '0'. NULL: nothing below.
    s := CASE WHEN length(hi) >= w THEN left(hi, w) ELSE rpad(hi, w, '0') END;
    FOR pass IN 1..2 LOOP
      EXIT WHEN pass = 2 AND right(s, 1) <> '0';
      i := length(rtrim(s, '0'));
      IF i = 0 THEN
        s := NULL;
        EXIT;
      END IF;
      s := left(s, i - 1)
        || substr(digits, strpos(digits, substr(s, i, 1)) - 1, 1)
        || repeat('z', w - i);
    END LOOP;
    IF s IS NOT NULL AND (lo IS NULL OR (s COLLATE "C") > (lo COLLATE "C")) THEN
      IF length(s) > 256 THEN
        RAISE EXCEPTION 'Board key too long: the gap needs % characters (at most 256); re-key a neighbour', length(s)
          USING ERRCODE = '22023';
      END IF;
      RETURN s;
    END IF;
    -- Always found by w = max(length(lo), length(hi)) + 1, at most 257.
    w := w + 1;
  END LOOP;
END;
$$;
--> statement-breakpoint

-- The per-Memex advisory lock key: the ONE definition. The trigger and placeSpecs
-- (board-placement.ts, which calls this function) hold it SHARED while they read the
-- board and write keys from it; a compaction holds it EXCLUSIVE. See CONCURRENCY.
CREATE OR REPLACE FUNCTION board_key_lock_id(p_memex_id uuid)
RETURNS bigint
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = public, pg_temp
AS $$
  SELECT hashtextextended(p_memex_id::text, 455)
$$;
--> statement-breakpoint

-- An earlier draft of this file created a one-argument board_key_compact(uuid). Drop it
-- so a database that applied that draft does not keep an overload beside the
-- two-argument function below (a one-argument call would then be ambiguous).
DROP FUNCTION IF EXISTS board_key_compact(uuid);
--> statement-breakpoint

-- Order-preserving compaction: one Memex's Spec keys rewritten to short seeds, the
-- board order unchanged. See item 4 of the header.
CREATE OR REPLACE FUNCTION board_key_compact(p_memex_id uuid, p_nowait boolean DEFAULT false)
RETURNS integer
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rekeyed integer;
BEGIN
  -- Lock first, in id order (placement's order), then write once. p_nowait (the
  -- trigger's mode): a locked row raises 55P03 instead of waiting, and the UPDATE
  -- below then touches only rows this pass already holds.
  IF p_nowait THEN
    PERFORM 1 FROM documents
      WHERE memex_id = p_memex_id AND doc_type = 'spec'
      ORDER BY id
      FOR NO KEY UPDATE NOWAIT;
  ELSE
    PERFORM 1 FROM documents
      WHERE memex_id = p_memex_id AND doc_type = 'spec'
      ORDER BY id
      FOR NO KEY UPDATE;
  END IF;
  -- boardSeedKey holds n < 31·62³; past it the expression wraps. Unreachable (no Memex
  -- is near 7,388,168 Specs), so it is a no-op rather than an error inside an insert.
  IF (SELECT count(*) FROM documents WHERE memex_id = p_memex_id AND doc_type = 'spec') >= 7388168 THEN
    RETURN 0;
  END IF;
  UPDATE documents AS d
     SET board_key = seed.k
    FROM (
      SELECT id,
             substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', ((n + 7388168) / 238328)::int % 62 + 1, 1)
          || substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', ((n + 7388168) / 3844)::int % 62 + 1, 1)
          || substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', ((n + 7388168) / 62)::int % 62 + 1, 1)
          || substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', ((n + 7388168) % 62)::int + 1, 1)
          || 'V' AS k
        FROM (
          SELECT id, row_number() OVER (ORDER BY board_key, id) AS n
            FROM documents
           WHERE memex_id = p_memex_id AND doc_type = 'spec'
        ) AS ordered
    ) AS seed
   WHERE d.id = seed.id
     AND d.memex_id = p_memex_id
     AND d.board_key IS DISTINCT FROM seed.k;
  GET DIAGNOSTICS v_rekeyed = ROW_COUNT;
  RETURN v_rekeyed;
END;
$$;
--> statement-breakpoint

-- Seed guard (0163's): boardSeedKey holds 0 <= n < 31·62³; the SQL expression below
-- wraps silently past it, so refuse instead.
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
--> statement-breakpoint

-- Lock every Spec row in id order BEFORE the re-seed writes them: placement and
-- board_key_compact lock their rows the same way, so all three take row locks in one
-- order and cannot deadlock. NO KEY UPDATE, the lock the UPDATE takes anyway: it does
-- not block the KEY SHARE locks foreign-key checks take on a referenced Spec row.
DO $$
BEGIN
  PERFORM 1 FROM "documents" WHERE "doc_type" = 'spec' ORDER BY "id" FOR NO KEY UPDATE;
END;
$$;
--> statement-breakpoint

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
                      WHEN 'done'           THEN 0
                      WHEN 'verify'         THEN 1
                      WHEN 'build'          THEN 2
                      WHEN 'implementation' THEN 2
                      WHEN 'specify'        THEN 3
                      WHEN 'review'         THEN 3
                      WHEN 'draft'          THEN 4
                      ELSE 5
                    END,
                    "created_at" DESC,
                    "id"
         ) AS n
    FROM "documents"
   WHERE "doc_type" = 'spec'
) AS seed
WHERE d."id" = seed."id";
--> statement-breakpoint

-- dec-5: a key-less Spec lands at the top of its own column; an empty column still
-- takes the bottom key. SECURITY INVOKER on purpose: see the RLS note in the header.
CREATE OR REPLACE FUNCTION documents_assign_board_key()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_column  text[];            -- the statuses the board shows in the new Spec's column
  v_first   text COLLATE "C";  -- F's key: the top of that column
  v_prev    text COLLATE "C";  -- P's key: the largest key below F's
  v_key     text;
  v_pass    integer;
  v_rekeyed integer;
BEGIN
  IF NEW.doc_type = 'spec' AND NEW.board_key IS NULL THEN
    -- Hold this Memex SHARED before reading it: no compaction can be open while we read
    -- and write, and if one was, this waits for its COMMIT and every statement below
    -- (each with its own snapshot, READ COMMITTED) sees the compacted keys.
    PERFORM pg_advisory_xact_lock_shared(board_key_lock_id(NEW.memex_id));
    -- The board's columnOf: review renders in Specify, implementation in Build.
    v_column := CASE
                  WHEN NEW.status IN ('specify', 'review')       THEN ARRAY['specify', 'review']
                  WHEN NEW.status IN ('build', 'implementation') THEN ARRAY['build', 'implementation']
                  ELSE ARRAY[NEW.status]
                END;
    SELECT min(board_key) INTO v_first
      FROM documents
     WHERE memex_id = NEW.memex_id
       AND doc_type = 'spec'
       AND status = ANY (v_column);
    IF v_first IS NOT NULL THEN
      FOR v_pass IN 1..2 LOOP
        SELECT max(board_key) INTO v_prev
          FROM documents
         WHERE memex_id = NEW.memex_id
           AND doc_type = 'spec'
           AND board_key < v_first;
        BEGIN
          v_key := board_key_below(v_prev, v_first);
        EXCEPTION WHEN invalid_parameter_value THEN
          -- Only the 256-character cap raises 22023 here: every stored key passes
          -- documents_board_key_valid. Compaction below makes room.
          v_key := NULL;
        END;
        -- Within the headroom (64 characters, placement's PLACEMENT_HEADROOM): done.
        EXIT WHEN v_key IS NOT NULL AND length(v_key) <= 64;
        EXIT WHEN v_pass = 2;
        -- The gap above F is crowded: compact this Memex's keys, order unchanged, and
        -- answer again from short seeds. Never waits: the Memex EXCLUSIVE is a try (our
        -- own SHARED hold does not block it; anyone else's does) and the row locks are
        -- NOWAIT. Either refusal is 55P03, and compaction is deferred to a later insert.
        -- Inside this block, so a refused compaction releases what it took.
        BEGIN
          IF NOT pg_try_advisory_xact_lock(board_key_lock_id(NEW.memex_id)) THEN
            RAISE EXCEPTION 'another transaction is reading or placing this Memex''s board'
              USING ERRCODE = 'lock_not_available';
          END IF;
          v_rekeyed := board_key_compact(NEW.memex_id, true);
          RAISE NOTICE 'spec-455 board key: compacted % Spec keys in memex % (the top of the % column needed %)',
            v_rekeyed, NEW.memex_id, NEW.status,
            coalesce(length(v_key)::text || ' characters', 'over 256 characters');
        EXCEPTION WHEN lock_not_available THEN
          RAISE NOTICE 'spec-455 board key: compaction of memex % deferred (%)',
            NEW.memex_id, SQLERRM;
          EXIT;
        END;
        SELECT min(board_key) INTO v_first
          FROM documents
         WHERE memex_id = NEW.memex_id
           AND doc_type = 'spec'
           AND status = ANY (v_column);
      END LOOP;
      IF v_key IS NULL THEN
        -- Unreachable once compaction ran (seeds leave a 5-character key above every
        -- Spec); reachable only when compaction was deferred. Never silent (std-50).
        RAISE WARNING 'spec-455 board key: no key of at most 256 characters fits above the top of the % column in memex % (F: % characters, P: % characters); the new Spec takes the bottom key instead',
          NEW.status, NEW.memex_id, length(v_first), coalesce(length(v_prev), 0);
      END IF;
    END IF;
    IF v_key IS NULL THEN
      v_key := board_key_after((
        SELECT max(board_key)
          FROM documents
         WHERE memex_id = NEW.memex_id
           AND doc_type = 'spec'
      ));
    END IF;
    NEW.board_key := v_key;
  END IF;
  RETURN NEW;
END;
$$;
