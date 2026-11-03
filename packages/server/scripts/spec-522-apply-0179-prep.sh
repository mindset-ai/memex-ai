#!/usr/bin/env bash
# spec-522 dec-6 — apply out-of-band/0179 (content_tsv prep) to int or prod, BEFORE the
# release carrying drizzle/0179 reaches that env. Copied from spec-563-apply-0145-prod.sh.
#
#   bash packages/server/scripts/spec-522-apply-0179-prep.sh int
#   bash packages/server/scripts/spec-522-apply-0179-prep.sh prod
#
# ⚠ THIS IS A WRITE. No default_transaction_read_only. It adds a column + trigger, backfills
# ~13k decisions and ~4.5k issues in 500-row transactions, and builds two GIN indexes
# CONCURRENTLY. Nothing it does blocks reads; §1/§2 take ACCESS EXCLUSIVE for milliseconds
# under a 3 s lock_timeout (on timeout: just re-run — every step is idempotent).
#
# ⚠ DO NOT INTERRUPT §4. An aborted CONCURRENTLY build leaves an INVALID index that the
# planner ignores. drizzle/0179 refuses to deploy over one, so the worst case is a clean
# refusal — DROP INDEX CONCURRENTLY the invalid one and re-run this.
#
# ORDER: int first, measure, then prod. Skip this and drizzle/0179 refuses the deploy
# (more than 2 000 unfilled rows) rather than backfilling inside a migration transaction.
#
# PREREQUISITE: PAM entitlement `memex-<env>-deploy-server` (2h max).
#
# AFTERWARDS: the §5 table MUST read nulls = 0 and is_valid = t on both rows.
set -euo pipefail

ENV_NAME="${1:-}"
if [ "$ENV_NAME" != "int" ] && [ "$ENV_NAME" != "prod" ]; then
  echo "usage: $0 <int|prod>" >&2
  exit 2
fi

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${HERE}/../../.." && pwd)"
SQL="${HERE}/../drizzle/out-of-band/0179_spec522_content_tsv_prep.sql"
OUT="${REPO_ROOT}/spec-522-0179-prep.${ENV_NAME}.$(date -u +%Y%m%dT%H%M%SZ).out"
PORT=15454                # 15432=deploy, 15440=smoke, 15450–15452 spec-563/520, 15453 spec-522 sizing
LOG="$(mktemp)"

[ -f "$SQL" ] || { echo "✗ not found: $SQL" >&2; exit 1; }

export ENV="$ENV_NAME"
export DEPLOY_CONFIG_PROJECT="memex-ai-${ENV_NAME}"   # REQUIRED — deploy-config.sh aborts without it
source "${REPO_ROOT}/scripts/deploy-config.sh"

echo "▶ cloud-sql-proxy → ${CLOUD_SQL_INSTANCE_CONN} on localhost:${PORT}"
cloud-sql-proxy "${CLOUD_SQL_INSTANCE_CONN}" --port "${PORT}" >"${LOG}" 2>&1 &
PROXY_PID=$!
trap 'kill ${PROXY_PID} 2>/dev/null || true; rm -f "${LOG}"' EXIT INT TERM

for _ in $(seq 1 30); do
  grep -q "ready for new connections" "${LOG}" && break
  sleep 0.5
done
grep -q "ready for new connections" "${LOG}" || { echo "✗ proxy not ready:" >&2; tail -20 "${LOG}" >&2; exit 1; }

echo "▶ applying out-of-band/0179 to ${ENV_NAME} — do NOT interrupt"
PGPASSWORD="${DB_PASS}" psql -h 127.0.0.1 -p "${PORT}" -U "${DB_USER}" -d "${DB_NAME}" \
  -f "${SQL}" 2>&1 | tee "${OUT}"

echo
echo "✓ written to ${OUT}"
echo "  The §5 table MUST read nulls = 0 and is_valid = t on both rows before deploying 0179."
