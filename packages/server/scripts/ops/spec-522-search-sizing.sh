#!/usr/bin/env bash
# spec-522 t-8 — run spec-522-search-sizing.sql against PROD, read-only.
#
#   bash packages/server/scripts/ops/spec-522-search-sizing.sh [ns] [memex] [query]
#   defaults: mindset-prod mindset-four agent
#
# READ-ONLY BY CONSTRUCTION. PGOPTIONS sets default_transaction_read_only=on for the whole
# session (any write is refused by Postgres, not by convention) and a statement_timeout so
# no EXPLAIN ANALYZE can run away on prod. §0 of the SQL prints both — if either is off,
# stop and read why before trusting anything below it.
#
# The agent cannot run this (the classifier refuses the prod proxy); a human runs it with
# the `!` prefix so the output lands in the session. Output is also tee'd to a file next
# to the repo root — the tables are the deliverable, not the scrollback.
#
# PREREQUISITES: cloud-sql-proxy + psql on PATH; PAM entitlement `memex-prod-deploy-server`
# (cloudsql.client). Port 15453 — 15432=deploy, 15440=smoke, 15450–15452 spec-563/spec-520.
set -euo pipefail

NS="${1:-mindset-prod}"
MX="${2:-mindset-four}"
Q="${3:-agent}"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${HERE}/../../../.." && pwd)"
SQL="${HERE}/spec-522-search-sizing.sql"
OUT="${REPO_ROOT}/spec-522-search-sizing.$(date -u +%Y%m%dT%H%M%SZ).out"
PORT=15453
LOG="$(mktemp)"

export ENV=prod
export DEPLOY_CONFIG_PROJECT=memex-ai-prod   # REQUIRED — deploy-config.sh aborts without it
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

echo "▶ sizing + EXPLAIN against ${NS}/${MX} (q='${Q}') — read-only, 60 s per statement"
PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=60s" \
PGPASSWORD="${DB_PASS}" psql -h 127.0.0.1 -p "${PORT}" -U "${DB_USER}" -d "${DB_NAME}" \
  -v ns="${NS}" -v mx="${MX}" -v q="${Q}" -f "${SQL}" 2>&1 | tee "${OUT}"

echo
echo "✓ written to ${OUT}"
