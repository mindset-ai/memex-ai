#!/usr/bin/env bash
# spec-676 t-6 (ac-11): give ONE int test Memex the shape that took prod down on 2026-12-10,
# about 250,000 `test_event_latest` rows with ~300-character test names, so
# scripts/load/board-read.mjs has something heavy to read. And take them out again.
#
#   scripts/load/seed-large-tenant.sh status  --memex-id <uuid> --confirm-env int --project <int GCP project>
#   scripts/load/seed-large-tenant.sh seed    --memex-id <uuid> --confirm-env int --project <int GCP project> [--rows 250000] [--min-acs 50]
#   scripts/load/seed-large-tenant.sh cleanup --memex-id <uuid> --confirm-env int --project <int GCP project>
#   add --print-sql to print the statements and connect to nothing.
#
# INT ONLY. It refuses to run unless ALL of these hold:
#   - `--confirm-env int`, and ENV (if set) is `int`;
#   - `--project` is given and neither it nor any connection setting contains "prod";
#   - the Memex with that id EXISTS in the database it reached, and its slug starts with
#     `loadtest-`. This is the check that matters: the flags above are what the operator
#     says, this is what the database says. No tenant's Memex has that slug.
# There is no override for any of them.
#
# What it writes: rows in `test_event_latest` only, for that one `memex_id`, every one with a
# `test_identifier` starting `spec-676-loadseed/`. `cleanup` deletes exactly those rows and
# nothing else. Re-running `seed` adds nothing (the rows have a primary key).
#
# The rows are spread across the Memex's ACTIVE acceptance criteria on unarchived Specs, by
# the same ref the server builds (`<namespace>/<memex>/specs/<handle>/acs/ac-<seq>`), so the
# board read counts them. It reads those criteria; it never creates a Memex, a Spec or an AC.
#
# ── Operator procedure (int) ────────────────────────────────────────────────
# 1. By hand, on int, signed in as a test user: create a Memex whose slug starts
#    `loadtest-` (for example `loadtest-spec-676`), and through the int MCP server create
#    Specs with acceptance criteria in it: 20 Specs with 10 criteria each is enough (the
#    seeder wants at least --min-acs active criteria, default 50). The e2e test surface
#    (`/api/__test__`, packages/ui/e2e/README.md) cannot do this on int: it is mounted only
#    when MEMEX_ANTHROPIC_FAKE=1, which no deployed environment sets.
# 2. Find the Memex id (Memex settings, or `status` will confirm the slug for an id).
# 3. Open a connection to the int database the way one-off int sweeps are done (a time-boxed
#    grant and the Cloud SQL proxy on localhost), as the role migrations use: a restricted
#    runtime role is subject to row-level security and will not see the Memex. Give psql its
#    settings in the environment (PGHOST, PGPORT, PGUSER, PGDATABASE, PGPASSWORD). This script
#    never prints them and takes no password argument.
# 4. `status`, then `seed`, then `status` again: seeded_rows should read the --rows value.
# 5. Run scripts/load/board-read.mjs (its header has the run and the restart count).
# 6. `cleanup`, then `status`: seeded_rows 0. Archive the test Memex's Specs by hand if they
#    should not linger; the Memex itself can stay for the next run.
#
# Cost on the database: one INSERT ... SELECT generate_series of --rows rows (measured locally
# for 250,000: 4.5 s and about 250 MB, table and primary-key index together; row locks only,
# nothing else waits on it), then ANALYZE. `cleanup` is one DELETE of the same rows, then VACUUM (ANALYZE) so the
# dead rows do not sit in the table every tenant's board read scans.
set -euo pipefail

SEED_TAG="spec-676-loadseed/"
SLUG_PREFIX="loadtest-"

usage() { sed -n '2,12p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }
die() { echo "ERROR: $*" >&2; echo "       Nothing was changed." >&2; exit 2; }

CMD="${1:-}"
[ $# -gt 0 ] && shift
MEMEX_ID="" CONFIRM_ENV="" PROJECT="" ROWS=250000 MIN_ACS=50 PRINT_SQL=0
while [ $# -gt 0 ]; do
  case "$1" in
    --memex-id) MEMEX_ID="${2:-}"; shift 2 ;;
    --confirm-env) CONFIRM_ENV="${2:-}"; shift 2 ;;
    --project) PROJECT="${2:-}"; shift 2 ;;
    --rows) ROWS="${2:-}"; shift 2 ;;
    --min-acs) MIN_ACS="${2:-}"; shift 2 ;;
    --print-sql) PRINT_SQL=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument '$1' (see --help)" ;;
  esac
done

case "$CMD" in
  seed|cleanup|status) ;;
  -h|--help|help) usage; exit 0 ;;
  *) usage >&2; die "first argument must be seed, cleanup or status" ;;
esac

# ── What the operator says ──────────────────────────────────────────────────
[ -n "$MEMEX_ID" ] || die "--memex-id <uuid> is required: this never picks a Memex for you"
[[ "$MEMEX_ID" =~ ^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$ ]] || die "--memex-id must be a UUID"
[ "$CONFIRM_ENV" = "int" ] || die "--confirm-env int is required: this runs against int and nothing else"
[ "${ENV:-int}" = "int" ] || die "ENV=${ENV} is not int"
[ -n "$PROJECT" ] || die "--project <the int GCP project your database connection points at> is required"
[[ "$ROWS" =~ ^[0-9]+$ ]] && [ "$ROWS" -ge 1 ] && [ "$ROWS" -le 1000000 ] || die "--rows must be a whole number from 1 to 1000000"
[[ "$MIN_ACS" =~ ^[0-9]+$ ]] && [ "$MIN_ACS" -ge 1 ] || die "--min-acs must be a whole number of at least 1"
# Names only: the values may be secrets, so a hit reports WHICH setting, never what it holds.
for NAME in PROJECT PGHOST PGHOSTADDR PGDATABASE PGUSER PGSERVICE DATABASE_URL DEPLOY_CONFIG_PROJECT GCP_PROJECT CLOUDSDK_CORE_PROJECT; do
  VALUE="${!NAME:-}"
  if [[ "$(printf '%s' "$VALUE" | tr '[:upper:]' '[:lower:]')" == *prod* ]]; then
    if [ "$NAME" = "PROJECT" ]; then die "--project names a prod project"; fi
    die "${NAME} looks like prod (its value contains \"prod\")"
  fi
done

GUARD_SQL="SELECT n.slug || '/' || m.slug FROM memexes m JOIN namespaces n ON n.id = m.namespace_id WHERE m.id = '${MEMEX_ID}'"

# Active criteria on unarchived Specs, as the ref the server's buildAcRef makes.
read -r -d '' TARGET_CTE <<SQL || true
WITH target AS (
  SELECT n.slug || '/' || m.slug || '/specs/' || d.handle || '/acs/ac-' || a.seq AS ref,
         row_number() OVER (ORDER BY d.handle, a.seq) - 1 AS idx,
         count(*) OVER () AS n
  FROM acs a
  JOIN documents d ON d.id = a.brief_id
  JOIN memexes m ON m.id = d.memex_id
  JOIN namespaces n ON n.id = m.namespace_id
  WHERE a.memex_id = '${MEMEX_ID}'
    AND m.id = '${MEMEX_ID}'
    AND m.slug LIKE '${SLUG_PREFIX}%'
    AND a.status = 'active'
    AND d.handle IS NOT NULL
    AND d.archived_at IS NULL
)
SQL

STATUS_SQL="${TARGET_CTE}
SELECT (SELECT count(*) FROM target) AS active_acs,
       (SELECT count(*) FROM test_event_latest WHERE memex_id = '${MEMEX_ID}' AND starts_with(test_identifier, '${SEED_TAG}')) AS seeded_rows,
       (SELECT count(*) FROM test_event_latest WHERE memex_id = '${MEMEX_ID}') AS all_rows_for_memex,
       (SELECT count(*) FROM test_event_latest) AS all_rows_in_table;"

# The name is ~300 characters, like the absolute per-worktree paths behind the incident:
# tag + a worktree directory + a deep path + a per-row file and case. The slug predicate is
# repeated in the CTE, so even a wrong guard above could only insert zero rows.
read -r -d '' SEED_SQL <<SQL || true
BEGIN;
SET LOCAL statement_timeout = '10min';
SELECT set_config('app.memex_id', '${MEMEX_ID}', true);
${TARGET_CTE}
INSERT INTO test_event_latest (subject_ref, test_identifier, latest_status, latest_run_at, run_count, memex_id, latest_run_id, latest_metadata)
SELECT t.ref,
       '${SEED_TAG}synthetic/worktrees/wt-' || lpad((g % 997)::text, 4, '0') || '/packages/example/src/'
         || repeat('deeply-nested-directory/', 7) || 'case-' || lpad(g::text, 7, '0')
         || '.test.ts > synthetic board-read load case ' || g,
       'pass',
       now() - ((g % 1440) || ' minutes')::interval,
       1,
       '${MEMEX_ID}'::uuid,
       'spec-676-loadseed',
       '{}'::jsonb
FROM generate_series(0, ${ROWS} - 1) AS g
JOIN target t ON t.idx = g % t.n
ON CONFLICT DO NOTHING;
COMMIT;
ANALYZE test_event_latest;
SQL

read -r -d '' CLEANUP_SQL <<SQL || true
BEGIN;
SET LOCAL statement_timeout = '10min';
SELECT set_config('app.memex_id', '${MEMEX_ID}', true);
DELETE FROM test_event_latest
WHERE memex_id = '${MEMEX_ID}' AND starts_with(test_identifier, '${SEED_TAG}');
COMMIT;
VACUUM (ANALYZE) test_event_latest;
SQL

case "$CMD" in
  seed) ACTION_SQL="$SEED_SQL" ;;
  cleanup) ACTION_SQL="$CLEANUP_SQL" ;;
  status) ACTION_SQL="" ;;
esac

if [ "$PRINT_SQL" = "1" ]; then
  echo "-- ${CMD} for memex ${MEMEX_ID} (printed only: nothing was connected to or changed)"
  echo "-- guard: the Memex must exist and its slug must start with '${SLUG_PREFIX}'"
  echo "${GUARD_SQL};"
  [ -n "$ACTION_SQL" ] && echo "$ACTION_SQL"
  echo "-- status"
  echo "$STATUS_SQL"
  exit 0
fi

# ── What the database says ──────────────────────────────────────────────────
command -v psql >/dev/null || die "psql is not on PATH"
[ -n "${PGHOST:-}" ] && [ -n "${PGDATABASE:-}" ] || die "set PGHOST and PGDATABASE (and PGPORT, PGUSER, PGPASSWORD) for the int database: this never falls back to a default connection"
PSQL=(psql -X -v ON_ERROR_STOP=1)

MEMEX_REF="$("${PSQL[@]}" -At -c "$GUARD_SQL")" || die "could not read the Memex from the database"
[ -n "$MEMEX_REF" ] || die "no Memex with id ${MEMEX_ID} in this database (or this role cannot see it). Wrong database, wrong id, or a restricted role"
case "${MEMEX_REF#*/}" in
  "${SLUG_PREFIX}"*) ;;
  *) die "Memex ${MEMEX_ID} is '${MEMEX_REF}': its slug does not start with '${SLUG_PREFIX}'. This only ever touches a Memex made for load testing" ;;
esac
echo "▸ ${CMD}: memex ${MEMEX_REF} (${MEMEX_ID}) project=${PROJECT} database=${PGDATABASE}"

if [ "$CMD" = "seed" ]; then
  ACTIVE_ACS="$("${PSQL[@]}" -At -c "${TARGET_CTE} SELECT count(*) FROM target")"
  [ "$ACTIVE_ACS" -ge "$MIN_ACS" ] || die "${MEMEX_REF} has ${ACTIVE_ACS} active acceptance criteria on unarchived Specs; at least ${MIN_ACS} are needed (--min-acs). Create them first: this never creates a Spec or an AC"
  echo "▸ inserting ${ROWS} rows across ${ACTIVE_ACS} acceptance criteria (about $((ROWS / ACTIVE_ACS)) test names each)"
fi

if [ -n "$ACTION_SQL" ]; then
  "${PSQL[@]}" -q <<<"$ACTION_SQL" >/dev/null
fi
"${PSQL[@]}" -x -c "$STATUS_SQL"
echo "✅ ${CMD} done on ${MEMEX_REF}."
