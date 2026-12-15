#!/usr/bin/env bash
# spec-622 t-6 (dec-1, dec-2, dec-6): provision the test_events partition-maintenance
# Cloud Run job, its daily Cloud Scheduler trigger and (prod) the 50% disk alert.
# Modelled on scripts/canary/deploy-canary-job.sh.
#
# IDEMPOTENT, AND STRICTER THAN THE CANARY'S: every resource is read first and created
# only when absent ("describe || create"), IAM bindings included. Re-running against a
# provisioned environment issues no create, update or add-iam-policy-binding at all.
# It never updates what exists: to ship a new image (for example after the maintenance
# script changes), re-run with UPDATE_IMAGE=1, which rebuilds and updates the job's
# image and nothing else.
#
# WHAT IT NEVER DOES
#   • never changes Cloud SQL instance flags — a flag change can restart prod. It READS
#     cloudsql.iam_authentication and stops if it is off;
#   • never reads or wires the migration user's credential: the job connects as its own
#     identity (Cloud SQL IAM database auth, or its own password secret as a fallback);
#   • never connects to the database: the one DB-side step (granting the maintenance
#     role) is PRINTED at the end for an operator to run as the migration user;
#   • never hardcodes a notification channel: the 50% alert reuses the channels of the
#     existing 85% disk policy, read at run time.
#
# Running it against int or prod is a production change: record it as a spec in the
# operations Memex under its change-record standard (std-1), reading state before and
# after each step [per std-56]. Use DRY_RUN=1 first — it prints every mutating command
# instead of running it (read-only describe/list calls still run).
#
# Usage:
#   scripts/partition-maintenance/deploy-partition-job.sh <int|prod>
# Env:
#   DRY_RUN=1          print mutating commands instead of running them
#   SKIP_SCHEDULER=1   provision everything except the schedule (first run: verify a
#                      manual execute before the job starts firing on its own)
#   UPDATE_IMAGE=1     rebuild the image and update the existing job's image (needs
#                      iam.serviceAccounts.actAs on the job SA: break-glass today)
#   IMAGE_ONLY=1       rebuild and push the image, and nothing else. For a job that
#                      already runs the :latest tag, which Cloud Run resolves at every
#                      execution, so no `jobs update` is needed. Needs only Cloud Build
#                      and run.jobs.get, which the operate tier holds (operations
#                      spec-118 proved it on prod). Refuses if the job pins anything else.
#   DB_AUTH=password   fallback when IAM database auth is off: the job reads
#                      DATABASE_URL from its own secret, partition-maint-db-url
#   DISK_ALERT=0|1     create the 50% disk alert (default: 1 for prod, 0 for int)
#   PROJECT, INSTANCE, REGION   override the per-env defaults below
set -euo pipefail

ENV_NAME="${1:-}"
case "$ENV_NAME" in
  int)  DEFAULT_PROJECT="memex-ai-int";  DEFAULT_INSTANCE="memex-mvp";  DEFAULT_DISK_ALERT=0 ;;
  prod) DEFAULT_PROJECT="memex-ai-prod"; DEFAULT_INSTANCE="memex-prod"; DEFAULT_DISK_ALERT=1 ;;
  *) echo "usage: $0 <int|prod>" >&2; exit 2 ;;
esac

PROJECT="${PROJECT:-$DEFAULT_PROJECT}"
INSTANCE="${INSTANCE:-$DEFAULT_INSTANCE}"
REGION="${REGION:-us-east4}"
DB_NAME="${DB_NAME:-memex}"
DB_AUTH="${DB_AUTH:-iam}"
DISK_ALERT="${DISK_ALERT:-$DEFAULT_DISK_ALERT}"
DRY_RUN="${DRY_RUN:-0}"

case "$DB_AUTH" in
  iam|password) ;;
  *) echo "ERROR: DB_AUTH must be 'iam' or 'password' (got '$DB_AUTH')." >&2; exit 2 ;;
esac

CONN="${PROJECT}:${REGION}:${INSTANCE}"
JOB="memex-partition-maintenance"
SCHED="memex-partition-maintenance-daily"
SCHEDULE="0 1 * * *"          # dec-1: once a day, an hour after the UTC day boundary
TIME_ZONE="Etc/UTC"
MAX_RETRIES=2                 # dec-1: Cloud Run task retries; run-job.mjs posts on the last
TASK_TIMEOUT="600s"           # a normal run takes seconds; DETACH retries stay well inside
MAINT_DEADLINE_SECONDS=540    # run-job.mjs kills the script here, leaving time to post
SA_NAME="partition-maint-job"
SA="${SA_NAME}@${PROJECT}.iam.gserviceaccount.com"
SCHED_SA_NAME="partition-maint-scheduler"
SCHED_SA="${SCHED_SA_NAME}@${PROJECT}.iam.gserviceaccount.com"
DB_IAM_USER="${SA%.gserviceaccount.com}"   # Cloud SQL's name for an SA's IAM DB user
IMAGE="${REGION}-docker.pkg.dev/${PROJECT}/memex/memex-partition-maintenance:latest"
SLACK_SECRET="slack-webhook-${ENV_NAME}"
if [ "$ENV_NAME" = "prod" ]; then SLACK_VAR="SLACK_WEBHOOK_PROD"; else SLACK_VAR="SLACK_WEBHOOK_INT"; fi
DB_URL_SECRET="partition-maint-db-url"     # fallback only (DB_AUTH=password)
DISK_METRIC="cloudsql.googleapis.com/database/disk/utilization"
DISK_ALERT_NAME="${INSTANCE} disk utilisation above 50% (spec-622)"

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

# As `run`, but a real run discards stdout (add-iam-policy-binding prints the whole
# policy). The dry-run line is still printed: redirecting `run` itself would hide it.
run_quiet() {
  if [ "$DRY_RUN" = "1" ]; then
    run "$@"
  else
    "$@" >/dev/null
  fi
}

# has_binding <policy-json> <role> <member>: 0 bound, 1 not bound. Anything else (an
# unreadable policy) stops the run: it must never be misread as "absent" and granted.
# A here-string, not a pipe, so the `exit` below leaves this shell, not a subshell.
has_binding() {
  local rc=0
  node "$HELPER" has-binding --role "$2" --member "$3" <<<"$1" || rc=$?
  case "$rc" in
    0) return 0 ;;
    1) return 1 ;;
    *) echo "ERROR: could not read the IAM policy while checking $2 for $3. Nothing more was changed." >&2; exit 1 ;;
  esac
}

# resource_exists <gcloud describe ...>: 0 exists, 1 absent (NOT_FOUND). Any other
# failure (permission, auth, network) stops the run rather than reading as "absent"
# and creating, which would fail anyway, but only after earlier changes were made.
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

# build_image: build and push ${IMAGE} with Cloud Build, from the repo root.
build_image() {
  echo "▸ building image ${IMAGE}"
  # --default-buckets-behavior=regional-user-owned-bucket: the org location policy
  # blocks the default multi-region Cloud Build bucket. Mirrors the canary + deploy.sh.
  # The config goes through a temp file, not --config /dev/stdin: gcloud on Windows cannot
  # read /dev/stdin ("Unable to read file [/proc/self/fd/0]", operations spec-50 t-5).
  # cygpath -m hands Windows gcloud a path it can open; elsewhere the path is used as-is.
  local cfg cfg_arg
  cfg="$(mktemp)"
  cat > "$cfg" <<YAML
steps:
  - name: gcr.io/cloud-builders/docker
    args: ['build','-f','scripts/partition-maintenance/Dockerfile','-t','${IMAGE}','.']
images: ['${IMAGE}']
YAML
  cfg_arg="$cfg"
  if command -v cygpath >/dev/null 2>&1; then cfg_arg="$(cygpath -m "$cfg")"; fi
  run gcloud builds submit "$REPO_ROOT" --project "$PROJECT" --region "$REGION" \
    --default-buckets-behavior=regional-user-owned-bucket \
    --config "$cfg_arg"
  rm -f "$cfg"
}

# ── IMAGE_ONLY=1: ship a new image to a job that already runs :latest, and stop. ────
#    Cloud Run resolves a tag at each execution (operations spec-118: the run after a
#    build ran the new digest with no `jobs update`), so a build alone ships it. This
#    path reads the job and nothing else: no IAM, secret, SQL or monitoring reads, so the
#    operate tier can run it. A job pinned to a digest or another tag is refused, since
#    a build would not change what it runs.
if [ "${IMAGE_ONLY:-0}" = "1" ]; then
  JOB_IMAGE="$(gcloud run jobs describe "$JOB" --project "$PROJECT" --region "$REGION" \
    --format="value(spec.template.spec.template.spec.containers[0].image)")"
  if [ "$JOB_IMAGE" != "$IMAGE" ]; then
    cat >&2 <<MSG
ERROR: IMAGE_ONLY=1 needs the job ${JOB} to run ${IMAGE}, but it runs:
         ${JOB_IMAGE:-<nothing read>}
       A build would not change what it runs. Use UPDATE_IMAGE=1 (needs actAs on ${SA}).
       Nothing was changed.
MSG
    exit 1
  fi
  echo "▸ ${JOB} runs ${IMAGE}: a build is all it takes"
  build_image
  echo ""
  echo "Next: verify with one manual execution and read its log (it should show the new digest):"
  echo "  gcloud run jobs execute ${JOB} --project ${PROJECT} --region ${REGION} --wait"
  echo "Record it in the operations Memex as a change under its change-record standard (std-1) [per std-56]."
  exit 0
fi

# ── Pre-flight (read-only). Anything that would stop the run stops it HERE, before
#    the first change, so a stop never leaves a half-provisioned environment. ──────

if [ "$DB_AUTH" = "iam" ]; then
  # JSON + the node reader, not `--flatten … --filter`: gcloud 558+ rejects --filter on
  # `sql instances describe` ("unrecognized arguments"), which stopped every IAM-auth run.
  INSTANCE_JSON="$(gcloud sql instances describe "$INSTANCE" --project "$PROJECT" --format=json)"
  IAM_FLAG="$(node "$HELPER" database-flag --name cloudsql.iam_authentication <<<"$INSTANCE_JSON")"
  if [ "$IAM_FLAG" != "on" ]; then
    cat >&2 <<MSG
ERROR: Cloud SQL instance ${INSTANCE} does not have cloudsql.iam_authentication=on.
       This script never changes instance flags (a flag change can restart ${INSTANCE}).
       Either:
         • re-run with DB_AUTH=password, the fallback: the job reads DATABASE_URL from
           its own secret (${DB_URL_SECRET}) for a dedicated LOGIN role; or
         • turn the flag on as a separately recorded change in the operations Memex,
           then re-run this script.
       Nothing was changed.
MSG
    exit 1
  fi
  echo "▸ cloudsql.iam_authentication=on"
fi

ALERT_EXISTING=""
ALERT_CHANNELS=""
if [ "$DISK_ALERT" = "1" ]; then
  POLICIES_JSON="$(gcloud monitoring policies list --project "$PROJECT" --format=json)"
  set +e
  PLAN="$(printf '%s' "$POLICIES_JSON" | node "$HELPER" disk-alert-plan \
    --display-name "$DISK_ALERT_NAME" --metric "$DISK_METRIC" --threshold 0.85 --database-id "${PROJECT}:${INSTANCE}")"
  PLAN_RC=$?
  set -e
  if [ "$PLAN_RC" -ne 0 ]; then
    cat >&2 <<MSG
ERROR: no existing 85% disk-utilisation alert policy found for ${INSTANCE} in ${PROJECT}
       (a threshold condition on ${DISK_METRIC} > 0.85 with notification channels).
       The 50% alert reuses that policy's notification channels and never hardcodes
       them (spec-622 dec-6). Find the 85% policy (it may be an MQL/PromQL condition,
       which this script does not read), or re-run with DISK_ALERT=0.
       Nothing was changed.
MSG
    exit 1
  fi
  case "$PLAN" in
    existing=*) ALERT_EXISTING="${PLAN#existing=}"; echo "▸ 50% disk alert exists: ${ALERT_EXISTING}" ;;
    channels=*) ALERT_CHANNELS="${PLAN#channels=}"; echo "▸ 85% disk policy channels: ${ALERT_CHANNELS}" ;;
  esac
fi

# ── Service accounts ────────────────────────────────────────────────────────
resource_exists gcloud iam service-accounts describe "$SA" --project "$PROJECT" || \
  run gcloud iam service-accounts create "$SA_NAME" --project "$PROJECT" \
    --display-name "spec-622 test_events partition maintenance Cloud Run Job"
resource_exists gcloud iam service-accounts describe "$SCHED_SA" --project "$PROJECT" || \
  run gcloud iam service-accounts create "$SCHED_SA_NAME" --project "$PROJECT" \
    --display-name "spec-622 partition maintenance Cloud Scheduler invoker"

# ── Job SA project roles: Cloud SQL client, plus IAM DB login when IAM auth is used.
#    Nothing else at project scope. They are granted project-wide, not conditioned on the
#    instance, deliberately: each project holds exactly one Cloud SQL instance, and std-9
#    warns that IAM conditions on resource.name are fragile across Google services. ──
PROJECT_ROLES=("roles/cloudsql.client")
if [ "$DB_AUTH" = "iam" ]; then PROJECT_ROLES+=("roles/cloudsql.instanceUser"); fi
PROJECT_POLICY="$(gcloud projects get-iam-policy "$PROJECT" --format=json)"
for ROLE in "${PROJECT_ROLES[@]}"; do
  has_binding "$PROJECT_POLICY" "$ROLE" "serviceAccount:${SA}" || \
    run_quiet gcloud projects add-iam-policy-binding "$PROJECT" \
      --member "serviceAccount:${SA}" --role "$ROLE" --condition=None
done

# ── The job's own secrets (VALUES seeded separately — see the checklist). Org policy
#    (constraints/gcp.resourceLocations) forbids 'global' secrets, so replication is
#    user-managed in the project region [per std-9]. ──────────────────────────────
JOB_SECRETS=("$SLACK_SECRET")
if [ "$DB_AUTH" = "password" ]; then JOB_SECRETS+=("$DB_URL_SECRET"); fi
CREATED_SECRETS=()
for S in "${JOB_SECRETS[@]}"; do
  if resource_exists gcloud secrets describe "$S" --project "$PROJECT"; then
    SECRET_POLICY="$(gcloud secrets get-iam-policy "$S" --project "$PROJECT" --format=json)"
  else
    run gcloud secrets create "$S" --project "$PROJECT" \
      --replication-policy user-managed --locations "$REGION"
    CREATED_SECRETS+=("$S")
    SECRET_POLICY="{}"
  fi
  has_binding "$SECRET_POLICY" "roles/secretmanager.secretAccessor" "serviceAccount:${SA}" || \
    run_quiet gcloud secrets add-iam-policy-binding "$S" --project "$PROJECT" \
      --member "serviceAccount:${SA}" --role roles/secretmanager.secretAccessor
done

# seed_hint <secret>: the one command that gives a job secret its value.
seed_hint() {
  if [ "$1" = "$DB_URL_SECRET" ]; then
    echo "     printf '%s' \"postgresql://partition_maint:<url-encoded password>@/${DB_NAME}\" \\"
    echo "       | gcloud secrets versions add ${DB_URL_SECRET} --project ${PROJECT} --data-file=-"
  else
    echo "     printf '%s' \"<webhook>\" | gcloud secrets versions add $1 --project ${PROJECT} --data-file=-"
  fi
}

# ── Pre-flight: every job secret has an ENABLED version before the job is created or
#    run. A job whose webhook secret is empty cannot report its own failure (dec-2 (a)),
#    and Cloud Run fails to mount a `:latest` that does not exist. A SKIP_SCHEDULER=1
#    first pass may create the empty secret; it then stops here with the seeding step. ──
UNSEEDED=()
for S in "${JOB_SECRETS[@]}"; do
  if [ "$DRY_RUN" = "1" ] && [[ " ${CREATED_SECRETS[*]:-} " == *" $S "* ]]; then
    echo "▸ (dry run) ${S} would be created empty; a real run stops here until it is seeded"
    continue
  fi
  VERSION="$(gcloud secrets versions list "$S" --project "$PROJECT" \
    --filter "state=ENABLED" --format "value(name)" --limit 1)"
  if [ -z "$VERSION" ]; then UNSEEDED+=("$S"); fi
done
if [ "${#UNSEEDED[@]}" -gt 0 ]; then
  SEED_STEPS="$(for S in "${UNSEEDED[@]}"; do seed_hint "$S"; done)"
  if [ "${SKIP_SCHEDULER:-0}" = "1" ]; then
    cat <<MSG

⏸ Stopped before the job: ${UNSEEDED[*]} has no enabled version yet (expected on a first pass).
   Seed it, then re-run this script (with SKIP_SCHEDULER=1 again until a manual execute is green):
${SEED_STEPS}
MSG
    exit 0
  fi
  cat >&2 <<MSG
ERROR: ${UNSEEDED[*]} has no enabled version, so the job could neither mount it nor report a
       failure. The job was not created or changed. Seed it, then re-run:
${SEED_STEPS}
MSG
  exit 1
fi

# ── Cloud SQL IAM database user for the job SA (IAM auth only). It gets no database
#    privileges from this; the grant of test_events_owner is the printed SQL step. ──
if [ "$DB_AUTH" = "iam" ]; then
  # Read into a variable and grep a here-string: `grep -q` on a live pipe can SIGPIPE
  # the writer, and under pipefail that would read as "absent" and create a duplicate.
  SQL_USERS="$(gcloud sql users list --instance "$INSTANCE" --project "$PROJECT" --format="value(name)" | tr -d '\r')"
  if grep -qxF "$DB_IAM_USER" <<<"$SQL_USERS"; then
    echo "▸ Cloud SQL IAM user ${DB_IAM_USER} exists"
  else
    run gcloud sql users create "$DB_IAM_USER" --instance "$INSTANCE" --project "$PROJECT" \
      --type cloud_iam_service_account
  fi
fi

# ── Image (built when the job is new, or on UPDATE_IMAGE=1) ─────────────────
JOB_EXISTS=0
if resource_exists gcloud run jobs describe "$JOB" --project "$PROJECT" --region "$REGION"; then JOB_EXISTS=1; fi

if [ "$JOB_EXISTS" = "0" ] || [ "${UPDATE_IMAGE:-0}" = "1" ]; then
  build_image
fi

# ── Cloud Run Job ───────────────────────────────────────────────────────────
ENVVARS="MAINT_ENV=${ENV_NAME},MAX_RETRIES=${MAX_RETRIES},MAINT_DEADLINE_SECONDS=${MAINT_DEADLINE_SECONDS},CLOUDSQL_CONNECTION_NAME=${CONN},DB_NAME=${DB_NAME}"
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
  echo "▸ update Cloud Run Job ${JOB} image (UPDATE_IMAGE=1)"
  run gcloud run jobs update "$JOB" --project "$PROJECT" --region "$REGION" --image "$IMAGE"
else
  echo "▸ Cloud Run Job ${JOB} exists (unchanged; UPDATE_IMAGE=1 ships a new image)"
fi

# ── Cloud Scheduler → Job, daily 01:00 UTC ──────────────────────────────────
# Skippable on first provisioning (SKIP_SCHEDULER=1) so the job does not start running
# before the secrets are seeded, the DB grant is in, and a manual execute is green.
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
  echo "▸ SKIP_SCHEDULER=1 — scheduler not created (seed secrets, grant, verify a manual execute first)"
fi

# ── 50% disk alert (dec-6) ──────────────────────────────────────────────────
if [ "$DISK_ALERT" = "1" ] && [ -z "$ALERT_EXISTING" ]; then
  echo "▸ create alert policy '${DISK_ALERT_NAME}'"
  run gcloud monitoring policies create --project "$PROJECT" \
    --display-name "$DISK_ALERT_NAME" \
    --combiner OR \
    --condition-display-name "Disk utilisation above 50%" \
    --condition-filter "resource.type = \"cloudsql_database\" AND resource.labels.database_id = \"${PROJECT}:${INSTANCE}\" AND metric.type = \"${DISK_METRIC}\"" \
    --aggregation '{"alignmentPeriod": "300s", "perSeriesAligner": "ALIGN_MEAN"}' \
    --if "> 0.5" \
    --duration 300s \
    --notification-channels "$ALERT_CHANNELS" \
    --documentation "spec-622 dec-6: ${INSTANCE} disk passed 50%. An early warning, not the emergency (the 85% policy is). Check test_events volume and revisit spec-622 dec-3/dec-4/dec-5; recovery is std-56."
fi

# ── Closing checklist ───────────────────────────────────────────────────────
echo ""
if [ "$DRY_RUN" = "1" ]; then
  echo "ℹ Dry run for ${ENV_NAME} (${PROJECT}): nothing was changed. After a real run, the remaining steps are:"
else
  echo "✅ Infra applied for ${ENV_NAME} (${PROJECT}). Remaining steps, in order:"
fi
echo ""
echo "1. The job's secret(s) must hold a value (a real run checked this above and stops if not)."
echo "   To seed or rotate one (raw secrets never go in this repo):"
for S in "${JOB_SECRETS[@]}"; do seed_hint "$S"; done
if [ "$ENV_NAME" = "prod" ]; then
  echo "   (${SLACK_SECRET} is shared with the memex-canary job in ${PROJECT}: it already has a version,"
  echo "    and rotating it changes where both post)"
else
  echo "   (${SLACK_SECRET} is new in ${PROJECT} and nothing else uses it: seed it with the int alerts webhook)"
fi
if [ "$DB_AUTH" = "password" ]; then
  echo "   (${DB_URL_SECRET} has no host: run-job.mjs sets CLOUD_SQL_SOCKET=/cloudsql/${CONN} for the script)"
fi
echo ""
echo "2. Grant the job its database role. Run as the MIGRATION user (the deploy pipeline's"
echo "   owner connection, over cloud-sql-proxy), after the migration that creates"
echo "   test_events_owner (spec-622 t-2) has shipped to ${ENV_NAME}. INHERIT FALSE: the login"
echo "   holds nothing until the script's SET ROLE; SET TRUE is what lets it SET ROLE (PG16+):"
if [ "$DB_AUTH" = "iam" ]; then
  echo "     GRANT test_events_owner TO \"${DB_IAM_USER}\" WITH INHERIT FALSE, SET TRUE;"
  echo "     GRANT outcome_events_owner TO \"${DB_IAM_USER}\" WITH INHERIT FALSE, SET TRUE;"
else
  cat <<NOTE
     CREATE ROLE partition_maint LOGIN;
     \password partition_maint
     GRANT test_events_owner TO "partition_maint" WITH INHERIT FALSE, SET TRUE;
     GRANT outcome_events_owner TO "partition_maint" WITH INHERIT FALSE, SET TRUE;
   (psql's \password prompts for the value and sends only a SCRAM verifier, so the
    plaintext never lands in SQL, the server log or psql history. Generate it, store the
    same value in ${DB_URL_SECRET} (step 1), and never type it into a PASSWORD clause.
    Create the role in SQL, NOT with \`gcloud sql users create\`: Cloud SQL makes built-in
    users members of cloudsqlsuperuser, which is far more than this job may hold)
NOTE
fi
echo "   The second grant (spec-692 t-2) is for the run's Outcome events part, after migration"
echo "   0226 (outcome_events_owner) has shipped. Until it is granted, every run fails with"
echo "   outcomeEvents.reason \"role_not_settable\" and the job alerts: retention must not lapse silently."
echo ""
echo "3. Verify with a manual execution before the schedule runs it, and read its logs:"
echo "     gcloud run jobs execute ${JOB} --project ${PROJECT} --region ${REGION} --wait"
echo "   It should end with the script's JSON result line and exit 0."
if [ "${SKIP_SCHEDULER:-0}" = "1" ]; then
  echo "   Then re-run this script without SKIP_SCHEDULER to create the daily trigger."
fi
echo "   A job provisioned before migration 0181 (the test_events_partitions schema) runs an"
echo "   image whose script predates it: re-run this script with UPDATE_IMAGE=1 right after the"
echo "   deploy that applies 0181 to ${ENV_NAME}, so the job and deploy.sh step 1c run the same script."
echo ""
echo "4. Record every step above in the operations Memex (mindset-prod/operations) as a"
echo "   change under its change-record standard (std-1), with state read before and after [per std-56]."
