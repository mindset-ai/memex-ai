#!/usr/bin/env bash
# spec-665 t-5 (ac-5): alert the team on prod 5xx bursts and on ingest backlog growth, with
# nobody having to read logs. Idempotent: everything is created only when absent; a second run
# against a provisioned env changes nothing and says so.
#
# Creates in the env's project:
#   log-based metrics
#     memex_ingest_backlog_total     DISTRIBUTION of jsonPayload.total on event="ingest_backlog"
#                                    (the drain worker's backlog line, spec-665 t-2)
#     memex_emission_shed_requests   COUNTER of event="emission_shed" lines, labelled mode + cause
#                                    (one line per refused or would-be-refused upload, spec-525/665)
#   alert policies (display name is the idempotency key)
#     "memex 5xx burst (spec-665)"                     > FIVEXX_THRESHOLD 5xx in 2 min at the LB
#                                                       (URL_MAP_NAME) OR on Cloud Run memex-api
#                                                       OR on Cloud Run memex-ingest. Built-in
#                                                       request_count metrics: no log metric needed.
#     "memex ingest backlog above threshold (spec-665)" p99 backlog > BACKLOG_THRESHOLD for 5 min
#     "memex emission gate would-shed rate (spec-665)"  > SHED_THRESHOLD shed lines in 5 min
#
# Notification channels are NEVER invented: pass existing channel resource names in
# NOTIFICATION_CHANNELS (comma-separated `projects/<p>/notificationChannels/<id>`). With none
# given, the script LISTS the project's channels (read-only) and stops. A dry run without
# channels prints the plan with a placeholder.
#
# Usage:
#   ENV=prod DEPLOY_CONFIG_PROJECT=memex-ai-prod NOTIFICATION_CHANNELS=projects/memex-ai-prod/notificationChannels/123 \
#     scripts/provision-alerts.sh
# Env:
#   DRY_RUN=1            print every mutating command and the policy bodies; change nothing
#   FIVEXX_THRESHOLD     default 20  (2026-12-01 was 306 in 3 min; normal is ~0)
#   BACKLOG_THRESHOLD    default 20000 events (~3 min of the worst observed burst)
#   SHED_THRESHOLD       default 50 requests / 5 min
#
# Changing a threshold on an existing policy is deliberately NOT done here (create-only, like
# scripts/partition-maintenance/): edit it in the console or delete the policy and re-run.
# A production change: record it in the operations Memex [per std-56]. DRY_RUN=1 first.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "${REPO_ROOT}/scripts/deploy-config.sh"

DRY_RUN="${DRY_RUN:-0}"
FIVEXX_THRESHOLD="${FIVEXX_THRESHOLD:-20}"
BACKLOG_THRESHOLD="${BACKLOG_THRESHOLD:-20000}"
SHED_THRESHOLD="${SHED_THRESHOLD:-50}"
NOTIFICATION_CHANNELS="${NOTIFICATION_CHANNELS:-}"
HELPER="${REPO_ROOT}/scripts/ingest-infra-json.mjs"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/memex-alerts.XXXXXX")"

run() {
  if [ "$DRY_RUN" = "1" ]; then
    printf '[dry-run]'
    printf ' %q' "$@"
    printf '\n'
  else
    "$@"
  fi
}

resource_exists() {
  local err rc=0
  err="$("$@" 2>&1 >/dev/null)" || rc=$?
  if [ "$rc" -eq 0 ]; then return 0; fi
  if grep -qiE 'NOT_FOUND|not found|was not found|does not exist' <<<"$err"; then return 1; fi
  echo "ERROR: could not read state with: $*" >&2
  printf '%s\n' "$err" >&2
  exit 1
}

echo "▸ env=${ENV} project=${GCP_PROJECT} url_map=${URL_MAP_NAME} api=${SERVICE} ingest=${INGEST_SERVICE} dry_run=${DRY_RUN}"
echo "▸ thresholds: 5xx>${FIVEXX_THRESHOLD}/2min  backlog>${BACKLOG_THRESHOLD} for 5min  shed>${SHED_THRESHOLD}/5min"

# ── Notification channels: supplied, never invented ─────────────────────────
if [ -z "$NOTIFICATION_CHANNELS" ]; then
  echo ""
  echo "Existing notification channels in ${GCP_PROJECT} (read-only):"
  gcloud beta monitoring channels list --project "$GCP_PROJECT" --format='table(name,type,displayName,enabled)' || \
    echo "  (could not list channels — needs monitoring.notificationChannels.list on ${GCP_PROJECT})"
  if [ "$DRY_RUN" = "1" ]; then
    NOTIFICATION_CHANNELS="projects/${GCP_PROJECT}/notificationChannels/CHANNEL_ID_PLACEHOLDER"
    echo "▸ dry run: planning with the placeholder ${NOTIFICATION_CHANNELS}"
  else
    echo "" >&2
    echo "ERROR: set NOTIFICATION_CHANNELS to one or more of the channel names above (comma-separated)." >&2
    echo "       This script never creates a channel or guesses an address. Nothing was changed." >&2
    exit 1
  fi
fi
IFS=',' read -r -a CHANNEL_LIST <<<"$NOTIFICATION_CHANNELS"
for CH in "${CHANNEL_LIST[@]}"; do
  case "$CH" in
    projects/"${GCP_PROJECT}"/notificationChannels/*) ;;
    *) echo "ERROR: '${CH}' is not a notification channel in ${GCP_PROJECT} (expected projects/${GCP_PROJECT}/notificationChannels/<id>)." >&2; exit 1 ;;
  esac
  if [ "$DRY_RUN" != "1" ] && ! resource_exists gcloud beta monitoring channels describe "$CH" --project "$GCP_PROJECT"; then
    echo "ERROR: notification channel ${CH} does not exist. Nothing was changed." >&2
    exit 1
  fi
done

# ── Plan (pure; scripts/ingest-infra-json.mjs) ──────────────────────────────
POLICIES_JSON="$(gcloud monitoring policies list --project "$GCP_PROJECT" --format=json)"
PLAN="${WORK}/plan.json"
printf '%s' "$POLICIES_JSON" | node "$HELPER" alert-plan \
  --env "$ENV" --url-map "$URL_MAP_NAME" --api-service "$SERVICE" --ingest-service "$INGEST_SERVICE" \
  --channels "$NOTIFICATION_CHANNELS" \
  --fivexx "$FIVEXX_THRESHOLD" --backlog "$BACKLOG_THRESHOLD" --shed "$SHED_THRESHOLD" > "$PLAN"

# ── Log-based metrics ───────────────────────────────────────────────────────
METRIC_COUNT="$(node -e 'process.stdout.write(String(require(process.argv[1]).metrics.length))' "$PLAN")"
for ((i = 0; i < METRIC_COUNT; i++)); do
  BODY="${WORK}/metric-${i}.json"
  node -e 'const m=require(process.argv[1]).metrics[Number(process.argv[2])]; process.stdout.write(JSON.stringify(m,null,2)+"\n")' "$PLAN" "$i" > "$BODY"
  NAME="$(node -e 'process.stdout.write(require(process.argv[1]).name)' "$BODY")"
  if resource_exists gcloud logging metrics describe "$NAME" --project "$GCP_PROJECT"; then
    echo "▸ log metric ${NAME} exists (unchanged)"
  else
    echo "▸ create log metric ${NAME}"
    [ "$DRY_RUN" = "1" ] && cat "$BODY"
    run gcloud logging metrics create "$NAME" --project "$GCP_PROJECT" --config-from-file "$BODY"
  fi
done

# ── Alert policies ──────────────────────────────────────────────────────────
POLICY_COUNT="$(node -e 'process.stdout.write(String(require(process.argv[1]).policies.length))' "$PLAN")"
if [ "$POLICY_COUNT" = "0" ]; then
  echo "▸ all three alert policies exist (unchanged)"
fi
for ((i = 0; i < POLICY_COUNT; i++)); do
  BODY="${WORK}/policy-${i}.json"
  node -e 'const p=require(process.argv[1]).policies[Number(process.argv[2])]; process.stdout.write(JSON.stringify(p,null,2)+"\n")' "$PLAN" "$i" > "$BODY"
  NAME="$(node -e 'process.stdout.write(require(process.argv[1]).displayName)' "$BODY")"
  echo "▸ create alert policy '${NAME}'"
  [ "$DRY_RUN" = "1" ] && cat "$BODY"
  run gcloud monitoring policies create --project "$GCP_PROJECT" --policy-from-file "$BODY"
done

echo ""
if [ "$DRY_RUN" = "1" ]; then
  echo "ℹ Dry run (${ENV}): nothing was changed. Bodies kept in ${WORK}."
else
  echo "✅ ${ENV}: alerting provisioned. Note: a log-based metric only starts counting from creation,"
  echo "   and the backlog policy has nothing to evaluate until the drain worker logs event=\"ingest_backlog\"."
  echo "   Verify in Cloud Monitoring → Alerting that the three policies list ${NOTIFICATION_CHANNELS}."
fi
