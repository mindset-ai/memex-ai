#!/usr/bin/env bash
# spec-676 t-4 (dec-2): provision the stale-test-name prune as a Cloud Run job with a daily
# Cloud Scheduler trigger. Modelled on deploy-partition-job.sh, and built ON TOP of what
# that script provisioned: the same image, the same job service account, the same scheduler
# service account, the same secrets. This script creates exactly two resources and one IAM
# binding:
#   • Cloud Run job  memex-stale-test-name-prune   (the partition job's image, with
#     MAINT_TASK=prune-stale-test-names so run-job.mjs runs prune-stale-test-names.mjs)
#   • run.invoker on that job for the existing scheduler service account
#   • Cloud Scheduler job  memex-stale-test-name-prune-daily   (01:30 UTC, half an hour after
#     partition maintenance, in the quietest part of the emission day)
#
# IDEMPOTENT: every resource is read first and created only when absent. Re-running against
# a provisioned environment issues no create, update or add-iam-policy-binding at all.
#
# WHAT IT NEVER DOES
#   • never builds an image. The image is the partition job's, built by
#     deploy-partition-job.sh; ship a new one with `UPDATE_IMAGE=1` THERE first (see below);
#   • never creates a service account, a secret or a project-level IAM binding: it stops if
#     the partition job's are not there;
#   • never reads or wires the migration user's credential;
#   • never connects to the database: the one DB-side step (granting the prune role to the
#     job's login) is PRINTED at the end for an operator to run as the migration user;
#   • never starts the job. The first execution is a person's, and a dry run (checklist).
#
# ORDER, the first time, per environment:
#   1. deploy the release that carries migration 0223 and the prune script;
#   2. UPDATE_IMAGE=1 [DB_AUTH=password] scripts/partition-maintenance/deploy-partition-job.sh <env>
#      — rebuilds the shared image so it contains prune-stale-test-names.mjs and the
#      MAINT_TASK-aware entrypoint. An image built before this change IGNORES MAINT_TASK and
#      would run partition maintenance under the prune job's name;
#   3. DRY_RUN=1 … this script, then SKIP_SCHEDULER=1 … this script;
#   4. the checklist this script prints: grant, dry-run execution, real execution;
#   5. this script once more, without SKIP_SCHEDULER, to create the daily trigger.
#
# Running it against int or prod is a production change: record it in the operations Memex
# under its change-record standard (std-1), reading state before and after each step
# [per std-56]. Use DRY_RUN=1 first — it prints every mutating command instead of running it
# (read-only describe/get-iam-policy calls still run).
#
# Usage:
#   scripts/partition-maintenance/deploy-prune-job.sh <int|prod>
# Env:
#   DRY_RUN=1          print mutating commands instead of running them
#   SKIP_SCHEDULER=1   create the job but not the schedule
#   UPDATE_IMAGE=1     point the existing prune job at the shared image again (Cloud Run
#                      resolves `:latest` when a job is created or updated, so run this after
#                      every UPDATE_IMAGE=1 of deploy-partition-job.sh). Builds nothing.
#   DB_AUTH=password   the job reads DATABASE_URL from the partition job's own secret,
#                      partition-maint-db-url (what int and prod use today); default `iam`
#   PROJECT, INSTANCE, REGION   override the per-env defaults below
set -euo pipefail

ENV_NAME="${1:-}"
case "$ENV_NAME" in
  int)  DEFAULT_PROJECT="memex-ai-int";  DEFAULT_INSTANCE="memex-mvp" ;;
  prod) DEFAULT_PROJECT="memex-ai-prod"; DEFAULT_INSTANCE="memex-prod" ;;
  *) echo "usage: $0 <int|prod>" >&2; exit 2 ;;
esac

PROJECT="${PROJECT:-$DEFAULT_PROJECT}"
INSTANCE="${INSTANCE:-$DEFAULT_INSTANCE}"
REGION="${REGION:-us-east4}"
DB_NAME="${DB_NAME:-memex}"
DB_AUTH="${DB_AUTH:-iam}"
DRY_RUN="${DRY_RUN:-0}"

case "$DB_AUTH" in
  iam|password) ;;
  *) echo "ERROR: DB_AUTH must be 'iam' or 'password' (got '$DB_AUTH')." >&2; exit 2 ;;
esac

CONN="${PROJECT}:${REGION}:${INSTANCE}"
JOB="memex-stale-test-name-prune"
SCHED="memex-stale-test-name-prune-daily"
SCHEDULE="30 1 * * *"         # daily, half an hour after partition maintenance (01:00 UTC)
TIME_ZONE="Etc/UTC"
MAINT_TASK="prune-stale-test-names"
MAX_RETRIES=2                 # run-job.mjs posts to Slack on the last failed attempt
TASK_TIMEOUT="600s"           # a full 20-batch run takes seconds
MAINT_DEADLINE_SECONDS=540    # run-job.mjs kills the script here, leaving time to post
# Everything below belongs to the partition job and is only READ here.
PARTITION_JOB="memex-partition-maintenance"
SA_NAME="partition-maint-job"
SA="${SA_NAME}@${PROJECT}.iam.gserviceaccount.com"
SCHED_SA_NAME="partition-maint-scheduler"
SCHED_SA="${SCHED_SA_NAME}@${PROJECT}.iam.gserviceaccount.com"
DB_IAM_USER="${SA%.gserviceaccount.com}"
IMAGE="${REGION}-docker.pkg.dev/${PROJECT}/memex/memex-partition-maintenance:latest"
SLACK_SECRET="slack-webhook-${ENV_NAME}"
if [ "$ENV_NAME" = "prod" ]; then SLACK_VAR="SLACK_WEBHOOK_PROD"; else SLACK_VAR="SLACK_WEBHOOK_INT"; fi
DB_URL_SECRET="partition-maint-db-url"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HELPER="${REPO_ROOT}/scripts/partition-maintenance/gcloud-json.mjs"

# Every mutating gcloud call goes through `run`, so DRY_RUN=1 prints instead of acting.
run() {
  if [ "$DRY_RUN" = "1" ]; then
    printf '[dry-run]'
    printf ' %s' "$@"
    printf '\n'
  else
    "$@"
  fi
}

# As `run`, but a real run discards stdout (add-iam-policy-binding prints the whole policy).
run_quiet() {
  if [ "$DRY_RUN" = "1" ]; then
    run "$@"
  else
    "$@" >/dev/null
  fi
}

# has_binding <policy-json> <role> <member>: 0 bound, 1 not bound. An unreadable policy stops
# the run: it must never be misread as "absent" and granted.
has_binding() {
  local rc=0
  node "$HELPER" has-binding --role "$2" --member "$3" <<<"$1" || rc=$?
  case "$rc" in
    0) return 0 ;;
    1) return 1 ;;
    *) echo "ERROR: could not read the IAM policy while checking $2 for $3. Nothing more was changed." >&2; exit 1 ;;
  esac
}

# resource_exists <gcloud describe ...>: 0 exists, 1 absent (NOT_FOUND). Any other failure
# (permission, auth, network) stops the run rather than reading as "absent".
resource_exists() {
  local err rc=0
  err="$("$@" 2>&1 >/dev/null)" || rc=$?
  if [ "$rc" -eq 0 ]; then return 0; fi
  if grep -qiE 'NOT_FOUND|not found|cannot find|does not exist' <<<"$err"; then return 1; fi
  echo "ERROR: could not read state with: $*" >&2
  printf '%s\n' "$err" >&2
  exit 1
}

echo "▸ env=${ENV_NAME} project=${PROJECT} region=${REGION} instance=${INSTANCE} db_auth=${DB_AUTH} dry_run=${DRY_RUN}"

# ── Pre-flight (read-only): what this job is built on must already exist. Anything that
#    would stop the run stops it HERE, before the first change. ──────────────────────────
MISSING=()
resource_exists gcloud run jobs describe "$PARTITION_JOB" --project "$PROJECT" --region "$REGION" || MISSING+=("Cloud Run job ${PARTITION_JOB}")
resource_exists gcloud iam service-accounts describe "$SA" --project "$PROJECT" || MISSING+=("service account ${SA}")
resource_exists gcloud iam service-accounts describe "$SCHED_SA" --project "$PROJECT" || MISSING+=("service account ${SCHED_SA}")
if [ "${#MISSING[@]}" -gt 0 ]; then
  {
    echo "ERROR: the prune job reuses the partition job's image, identities and secrets, and these"
    echo "       are not in ${PROJECT}:"
    for M in "${MISSING[@]}"; do echo "         • ${M}"; done
    echo "       Provision them first with scripts/partition-maintenance/deploy-partition-job.sh ${ENV_NAME}."
    echo "       Nothing was changed."
  } >&2
  exit 1
fi

# ── Cloud Run Job ───────────────────────────────────────────────────────────
JOB_EXISTS=0
if resource_exists gcloud run jobs describe "$JOB" --project "$PROJECT" --region "$REGION"; then JOB_EXISTS=1; fi

ENVVARS="MAINT_ENV=${ENV_NAME},MAINT_TASK=${MAINT_TASK},MAX_RETRIES=${MAX_RETRIES},MAINT_DEADLINE_SECONDS=${MAINT_DEADLINE_SECONDS},CLOUDSQL_CONNECTION_NAME=${CONN},DB_NAME=${DB_NAME}"
SECRETS="${SLACK_VAR}=${SLACK_SECRET}:latest"
if [ "$DB_AUTH" = "iam" ]; then
  ENVVARS+=",DB_IAM_USER=${DB_IAM_USER}"
else
  SECRETS+=",DATABASE_URL=${DB_URL_SECRET}:latest"
fi

if [ "$JOB_EXISTS" = "0" ]; then
  echo "▸ create Cloud Run Job ${JOB}"
  run gcloud run jobs create "$JOB" --project "$PROJECT" --region "$REGION" \
    --image "$IMAGE" \
    --service-account "$SA" \
    --max-retries "$MAX_RETRIES" --task-timeout "$TASK_TIMEOUT" \
    --set-cloudsql-instances "$CONN" \
    --set-env-vars "$ENVVARS" \
    --set-secrets "$SECRETS"
elif [ "${UPDATE_IMAGE:-0}" = "1" ]; then
  echo "▸ update Cloud Run Job ${JOB} image (UPDATE_IMAGE=1; nothing is built here)"
  run gcloud run jobs update "$JOB" --project "$PROJECT" --region "$REGION" --image "$IMAGE"
else
  echo "▸ Cloud Run Job ${JOB} exists (unchanged; UPDATE_IMAGE=1 re-resolves the shared image)"
fi

# ── Cloud Scheduler → Job, daily 01:30 UTC ──────────────────────────────────
# Skippable (SKIP_SCHEDULER=1) so the job does not start deleting on its own before the DB
# grant is in and a person has read a dry run and a first real run.
if [ "${SKIP_SCHEDULER:-0}" != "1" ]; then
  if [ "$JOB_EXISTS" = "0" ] && [ "$DRY_RUN" = "1" ]; then
    JOB_POLICY="{}"   # the job was only printed, not created: nothing to read yet
  else
    JOB_POLICY="$(gcloud run jobs get-iam-policy "$JOB" --project "$PROJECT" --region "$REGION" --format=json)"
  fi
  has_binding "$JOB_POLICY" "roles/run.invoker" "serviceAccount:${SCHED_SA}" || \
    run_quiet gcloud run jobs add-iam-policy-binding "$JOB" --project "$PROJECT" --region "$REGION" \
      --member "serviceAccount:${SCHED_SA}" --role roles/run.invoker
  RUN_URI="https://${REGION}-run.googleapis.com/apis/run.googleapis.com/v1/namespaces/${PROJECT}/jobs/${JOB}:run"
  if resource_exists gcloud scheduler jobs describe "$SCHED" --project "$PROJECT" --location "$REGION"; then
    echo "▸ Cloud Scheduler ${SCHED} exists (unchanged)"
  else
    echo "▸ create Cloud Scheduler ${SCHED}"
    run gcloud scheduler jobs create http "$SCHED" --project "$PROJECT" --location "$REGION" \
      --schedule "$SCHEDULE" --time-zone "$TIME_ZONE" \
      --uri "$RUN_URI" --http-method POST \
      --oauth-service-account-email "$SCHED_SA"
  fi
else
  echo "▸ SKIP_SCHEDULER=1 — scheduler not created (grant, dry run and a first real run come first)"
fi

# ── Closing checklist ───────────────────────────────────────────────────────
if [ "$DB_AUTH" = "iam" ]; then DB_LOGIN="$DB_IAM_USER"; else DB_LOGIN="partition_maint"; fi
EXEC="gcloud run jobs execute ${JOB} --project ${PROJECT} --region ${REGION} --wait"
echo ""
if [ "$DRY_RUN" = "1" ]; then
  echo "ℹ Dry run for ${ENV_NAME} (${PROJECT}): nothing was changed. After a real run, the remaining steps are:"
else
  echo "✅ Infra applied for ${ENV_NAME} (${PROJECT}). Remaining steps, in order:"
fi
cat <<NOTE

1. Grant the job's login the prune role. Run as the MIGRATION user (the deploy pipeline's
   owner connection, over cloud-sql-proxy), after migration 0223 has shipped to ${ENV_NAME}.
   INHERIT FALSE: the login holds nothing until the script's SET ROLE:
     GRANT test_name_pruner TO "${DB_LOGIN}" WITH INHERIT FALSE, SET TRUE;
   The login keeps test_events_owner as before; the two roles share nothing.

2. Dry run first, as the job's own identity. It deletes nothing and writes no record:
     ${EXEC} --update-env-vars PRUNE_DRY_RUN=1
   Read its JSON result line. It must say
     "event":"test_event_latest_stale_name_prune", "dryRun":true, "ranAs":"test_name_pruner"
   and "eligible" holds the rows a real run would remove, per Memex id.
   ⚠ If the line says "event":"test_events_partition_maintenance" the image predates this
     job: run UPDATE_IMAGE=1 deploy-partition-job.sh ${ENV_NAME}, then UPDATE_IMAGE=1 this
     script, and repeat this step.

3. A real run, by hand, and read its result line and its record:
     ${EXEC}
     SELECT started_at, status, rule_days, eligible_total, removed_total, ceiling_reached
       FROM test_name_prune_runs ORDER BY started_at DESC LIMIT 5;
   One run removes at most 100,000 rows (20 batches of 5,000) and says "ceilingReached":true
   when more are waiting; run it again until it says false, or let the schedule finish it.
NOTE
if [ "${SKIP_SCHEDULER:-0}" = "1" ]; then
  echo ""
  echo "4. Then re-run this script without SKIP_SCHEDULER to create the daily trigger (${SCHEDULE} UTC)."
fi
cat <<NOTE

Record every step above in the operations Memex (mindset-prod/operations) as a change
under its change-record standard (std-1), with state read before and after [per std-56].
NOTE
