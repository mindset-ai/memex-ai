-- spec-622 review fix C1 + M-2 — new test_events partitions live in a dedicated schema,
-- `test_events_partitions`, and test_events_owner loses CREATE on `public`.
--
-- WHY (security review H-1). 0180 gave test_events_owner CREATE on schema public, because
-- making a partition is CREATE TABLE. That let the maintenance identity create ANY object in
-- public — a function, a type, an operator — on the search_path of every role that uses the
-- app's tables, which is a route to code running as someone else. This file moves the
-- privilege somewhere nothing resolves names from:
--   • schema test_events_partitions, OWNED BY THE MIGRATION USER (current_user), so the
--     maintenance role can neither drop nor re-grant it;
--   • ALL revoked from PUBLIC on it — memex_app needs nothing there: emission inserts and
--     reads go through public.test_events, and privileges are checked on the parent;
--   • USAGE, CREATE granted to test_events_owner, nothing more;
--   • CREATE ON SCHEMA public revoked from test_events_owner.
-- The schema is on no role's search_path. The maintenance script pins search_path to
-- pg_catalog and schema-qualifies every name (security L-4), so nothing it runs resolves
-- through this schema or through public either.
--
-- Partitions already in public stay there and age out through the normal drop rule; the
-- maintenance script creates every NEW day as test_events_partitions.test_events_YYYYMMDD
-- and ATTACHes it to public.test_events.
--
-- M-2 GUARD. The containment above holds only while the role graph is what 0180 built:
--   • test_events_owner must be a member of NO role — membership would hand the maintenance
--     identity some other role's privileges (or ownership, via has_privs_of_role);
--   • memex_app must not be a member of test_events_owner, directly or indirectly [per std-36]
--     — the request path would then own test_events and bypass RLS on it.
-- Either is refused here, loudly, rather than shipped. The guard is the first section so it
-- runs before anything changes. (A test in test-events-owner-role.spec-622.rls-restricted
-- extracts this block between its markers and proves it raises in both cases.)
--
-- LOCKS [per std-39]. Nothing here locks a table: CREATE SCHEMA, GRANT and REVOKE on a schema
-- touch only pg_namespace. lock_timeout is set anyway, as every migration that could touch
-- test_events does, and reset at the end so it never outlives this file even if a runner were
-- to batch several files into one transaction (see the note at the end of 0180).

SET LOCAL lock_timeout = '3s';
--> statement-breakpoint

-- spec-622-m2-guard:begin
DO $$
DECLARE
  owner_oid oid := (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'test_events_owner');
  held text;
BEGIN
  IF owner_oid IS NULL THEN
    RAISE EXCEPTION 'test_events_owner does not exist — 0180 must run before 0181';
  END IF;

  SELECT string_agg(r.rolname, ', ' ORDER BY r.rolname) INTO held
  FROM pg_catalog.pg_auth_members m
  JOIN pg_catalog.pg_roles r ON r.oid = m.roleid
  WHERE m.member = owner_oid;
  IF held IS NOT NULL THEN
    RAISE EXCEPTION 'test_events_owner is a member of other roles (%) — it must hold no role''s privileges; revoke by hand', held;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'memex_app')
     AND pg_catalog.pg_has_role('memex_app', owner_oid, 'MEMBER') THEN
    RAISE EXCEPTION 'memex_app is a member of test_events_owner — the request-path role must own nothing [per std-36]; revoke by hand';
  END IF;
END
$$;
-- spec-622-m2-guard:end
--> statement-breakpoint

-- ── The schema: owned by the migration user, closed to PUBLIC ────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'test_events_partitions') THEN
    CREATE SCHEMA test_events_partitions;
  ELSIF (SELECT nspowner FROM pg_catalog.pg_namespace WHERE nspname = 'test_events_partitions')
        <> (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'schema test_events_partitions exists but is owned by %, not the migration user — fix by hand',
      (SELECT nspowner::regrole::text FROM pg_catalog.pg_namespace WHERE nspname = 'test_events_partitions');
  END IF;
END
$$;
--> statement-breakpoint
REVOKE ALL ON SCHEMA test_events_partitions FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE, CREATE ON SCHEMA test_events_partitions TO test_events_owner;
--> statement-breakpoint

-- ── public: no more CREATE for the maintenance role ─────────────────────────────────────
REVOKE CREATE ON SCHEMA public FROM test_events_owner;
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
