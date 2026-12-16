#!/usr/bin/env bash
# spec-665 t-5 (ac-5) + spec-676 t-6 (ac-10): alert the team on 5xx bursts, ingest backlog
# growth, heap and container memory crashes, crash loops and heavy board reads, with nobody
# having to read logs. Idempotent: everything is created only when absent; a second run
# against a provisioned env changes nothing and says so.
#
# Creates in the env's project:
#   log-based metrics
#     memex_ingest_backlog_total     DISTRIBUTION of jsonPayload.total on event="ingest_backlog"
#                                    (the drain worker's backlog line, spec-665 t-2)
#     memex_emission_shed_requests   COUNTER of event="emission_shed" lines, labelled mode + cause
#                                    (one line per refused or would-be-refused upload, spec-525/665)
#     memex_instance_starts          COUNTER of Cloud Run "Starting new instance" system lines on
#                                    memex-api / memex-ingest, labelled `reason` (spec-676)
#     memex_board_read_heavy         COUNTER of event="docs_list_timing" lines whose
#                                    counts.acHealthRows > BOARD_READ_ROWS_THRESHOLD (spec-676)
#     memex_board_read_slow          COUNTER of event="docs_list_timing" lines whose
#                                    totalMs > BOARD_READ_SLOW_MS (spec-676)
#   alert policies (display name is the idempotency key)
#     "memex 5xx burst (spec-665)"                     > FIVEXX_THRESHOLD 5xx in 2 min at the LB
#                                                       (URL_MAP_NAME) OR on Cloud Run memex-api
#                                                       OR on Cloud Run memex-ingest. Built-in
#                                                       request_count metrics: no log metric needed.
#     "memex ingest backlog above threshold (spec-665)" p99 backlog > BACKLOG_THRESHOLD for 5 min
#     "memex emission gate would-shed rate (spec-665)"  > SHED_THRESHOLD shed lines in 5 min
#     "memex heap out-of-memory crash (spec-676)"       ANY log line on memex-api / memex-ingest
#                                                       containing "JavaScript heap out of memory"
#                                                       or "Container terminated on signal 6"
#     "memex container memory limit exceeded (spec-676)" ANY Cloud Run "Memory limit of ...
#                                                       exceeded" line on either service
#     "memex instance crash loop (spec-676)"            > CRASH_LOOP_THRESHOLD instance starts in
#                                                       CRASH_LOOP_WINDOW_S on one service, deploy
#                                                       cutover starts not counted
#     "memex heavy board read (spec-676)"               any read over BOARD_READ_ROWS_THRESHOLD
#                                                       rows, OR > BOARD_READ_SLOW_COUNT reads over
#                                                       BOARD_READ_SLOW_MS in 5 min
#
# Why each spec-676 signal (the bodies are in scripts/ingest-infra-json.mjs):
#   - The two crash alerts are LOG-MATCH policies (conditionMatchedLog), not metrics. "Tell me
#     when this line appears" is what a log-match policy is for: it needs no metric, it does
#     not wait on a log-based metric's ingestion delay (ac-10 allows five minutes), and one
#     line is enough. It notifies per line, so CRASH_RENOTIFY_S rate-limits a crash loop to one
#     notification per period. Cost: no chart of the count. The crash-loop metric gives that.
#   - The crash loop counts Cloud Run's own "Starting new instance. Reason: X" system line.
#     The built-in run.googleapis.com/container/startup_latencies and instance_count metrics
#     were not used: neither carries the start reason, so a deploy cutover could not be told
#     from a loop. Starts whose reason is DEPLOYMENT_ROLLOUT are not counted, so a routine
#     deploy does not page. FALSE POSITIVES THAT REMAIN: an autoscale-up that adds more than
#     the threshold in one window pages (memex-ingest cannot: its instance cap is 3), and so
#     would a deploy if Cloud Run logged its starts under another reason. Raise
#     CRASH_LOOP_THRESHOLD if either happens; 2026-12-10 was about 18 starts per 5 minutes.
#   - The heavy read is an early warning, not an outage. The bounds are IN the two metric
#     filters, so one heavy read is counted exactly. "Sustained" slow reads means more than
#     BOARD_READ_SLOW_COUNT of them in 5 minutes, not one slow read.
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
#   DRY_RUN=1                  print every mutating command and the metric and policy bodies;
#                              change nothing
#   FIVEXX_THRESHOLD           default 20  (2026-12-01 was 306 in 3 min; normal is ~0)
#   BACKLOG_THRESHOLD          default 20000 events (~3 min of the worst observed burst)
#   SHED_THRESHOLD             default 50 requests / 5 min
#   CRASH_RENOTIFY_S           default 300   the two crash alerts notify at most once per this
#                                            many seconds while lines keep matching (minimum 300)
#   CRASH_AUTOCLOSE_S          default 1800  a spec-676 incident closes this long after its
#                                            signal stops (minimum 1800)
#   CRASH_LOOP_THRESHOLD       default 3     instance starts per window, per service
#   CRASH_LOOP_WINDOW_S        default 300   the window, a multiple of 60
#   BOARD_READ_ROWS_THRESHOLD  default 50000 AC-health rows in one read (2026-12-10: 243,411)
#   BOARD_READ_SLOW_MS         default 2000  what counts as a slow read
#   BOARD_READ_SLOW_COUNT      default 3     slow reads tolerated per 5 min
#   WARNING_NOTIFICATION_CHANNELS  optional: where the heavy-board-read warning goes. Defaults
#                              to NOTIFICATION_CHANNELS. Same form, same rules.
#
# Changing a threshold on an existing policy is deliberately NOT done here (create-only, like
# scripts/partition-maintenance/): edit it in the console or delete the policy and re-run.
# BOARD_READ_ROWS_THRESHOLD and BOARD_READ_SLOW_MS live in the METRIC filters: to change one,
# delete the metric (memex_board_read_heavy / memex_board_read_slow) as well as the policy.
# A production change: record it in the operations Memex [per std-56]. DRY_RUN=1 first.
#
# First run on a project: a policy that reads a log-based metric created seconds earlier can
# be refused ("cannot find metric"). Wait a minute and run again: what exists is skipped.
#
# ── Proving the heap-crash alert on int (spec-676 ac-10) ─────────────────────
# Write ONE log entry that the policy's filter matches, on the Cloud Run resource type, and
# watch the notification arrive. From Cloud Logging onwards this is the path a real crash
# line takes (filter -> policy -> incident -> channel), and it takes nothing down.
#
#   P=<the int GCP project>   R=<the service's region>
#   gcloud logging write spec-676-alert-proof \
#     "SYNTHETIC alert proof for spec-676 ac-10, not a real crash: JavaScript heap out of memory" \
#     --project "$P" --severity=ERROR --monitored-resource-type=cloud_run_revision \
#     --monitored-resource-labels="project_id=$P,service_name=memex-api,revision_name=spec-676-alert-proof,location=$R,configuration_name=memex-api"
#
#   Note the time. Then confirm, in this order:
#   1. the entry is there and matches (read-only):
#        gcloud logging read 'resource.type="cloud_run_revision" AND resource.labels.service_name="memex-api" AND textPayload:"JavaScript heap out of memory"' \
#          --project "$P" --freshness=10m --limit=5 --format='table(timestamp,logName,textPayload)'
#   2. an incident opened: Cloud Monitoring -> Alerting -> Incidents shows one for
#      "memex heap out-of-memory crash (spec-676)", opened within five minutes of the write;
#   3. the notification ARRIVED in the channel the policy lists. Read it there, and record its
#      arrival time beside the write time. Step 2 without step 3 proves nothing about delivery.
#   Repeat with service_name=memex-ingest, at least CRASH_RENOTIFY_S later (the rate limit
#   would otherwise swallow the second notification). The incident closes by itself after
#   CRASH_AUTOCLOSE_S.
#
# WHAT THIS DOES NOT PROVE: that a real crash writes a line this filter matches. The entry is
# written by hand, to its own log name, with a made-up revision. The evidence for the real
# line is the 2026-12-10 incident, where `textPayload:"heap out of memory"` returned about 730
# entries on memex-api; the filter here is that phrase's longer form plus the signal-6 line.
# The full proof is a real crash: run the spec-676 load scenario (scripts/load/board-read.mjs)
# against the seeded Memex on an int build WITHOUT the bounded read. That takes int down for
# the length of the run, so do it only in an agreed window, and never on prod.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "${REPO_ROOT}/scripts/deploy-config.sh"

DRY_RUN="${DRY_RUN:-0}"
FIVEXX_THRESHOLD="${FIVEXX_THRESHOLD:-20}"
BACKLOG_THRESHOLD="${BACKLOG_THRESHOLD:-20000}"
SHED_THRESHOLD="${SHED_THRESHOLD:-50}"
CRASH_RENOTIFY_S="${CRASH_RENOTIFY_S:-300}"
CRASH_AUTOCLOSE_S="${CRASH_AUTOCLOSE_S:-1800}"
CRASH_LOOP_THRESHOLD="${CRASH_LOOP_THRESHOLD:-3}"
CRASH_LOOP_WINDOW_S="${CRASH_LOOP_WINDOW_S:-300}"
BOARD_READ_ROWS_THRESHOLD="${BOARD_READ_ROWS_THRESHOLD:-50000}"
BOARD_READ_SLOW_MS="${BOARD_READ_SLOW_MS:-2000}"
BOARD_READ_SLOW_COUNT="${BOARD_READ_SLOW_COUNT:-3}"
NOTIFICATION_CHANNELS="${NOTIFICATION_CHANNELS:-}"
WARNING_NOTIFICATION_CHANNELS="${WARNING_NOTIFICATION_CHANNELS:-}"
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
echo "▸ thresholds: heap crash / memory limit: any line (re-notify ${CRASH_RENOTIFY_S}s)  instance starts>${CRASH_LOOP_THRESHOLD}/${CRASH_LOOP_WINDOW_S}s"
echo "▸ thresholds: board read rows>${BOARD_READ_ROWS_THRESHOLD}, or more than ${BOARD_READ_SLOW_COUNT} reads over ${BOARD_READ_SLOW_MS}ms in 5min"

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
IFS=',' read -r -a CHANNEL_LIST <<<"${NOTIFICATION_CHANNELS},${WARNING_NOTIFICATION_CHANNELS}"
for CH in "${CHANNEL_LIST[@]}"; do
  [ -n "$CH" ] || continue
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
  --channels "$NOTIFICATION_CHANNELS" --warning-channels "$WARNING_NOTIFICATION_CHANNELS" \
  --fivexx "$FIVEXX_THRESHOLD" --backlog "$BACKLOG_THRESHOLD" --shed "$SHED_THRESHOLD" \
  --crash-renotify-s "$CRASH_RENOTIFY_S" --crash-autoclose-s "$CRASH_AUTOCLOSE_S" \
  --crash-loop "$CRASH_LOOP_THRESHOLD" --crash-loop-window-s "$CRASH_LOOP_WINDOW_S" \
  --board-rows "$BOARD_READ_ROWS_THRESHOLD" --board-slow-ms "$BOARD_READ_SLOW_MS" \
  --board-slow-count "$BOARD_READ_SLOW_COUNT" > "$PLAN"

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
  echo "▸ every alert policy exists (unchanged)"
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
  echo "   Verify in Cloud Monitoring → Alerting that every policy lists its channels (${NOTIFICATION_CHANNELS}${WARNING_NOTIFICATION_CHANNELS:+; warning: ${WARNING_NOTIFICATION_CHANNELS}})."
  echo "   Then prove the heap-crash alert on int: the procedure is in this script's header."
fi
