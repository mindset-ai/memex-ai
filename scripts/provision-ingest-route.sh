#!/usr/bin/env bash
# spec-665 t-4 (dec-2, ac-10, ac-2): route /api/test-events and /api/test-events/* to the
# memex-ingest Cloud Run service at the load balancer. Every other path keeps reaching memex-api.
#
# Creates, ONLY WHEN ABSENT ("describe || create", like scripts/partition-maintenance/):
#   1. serverless NEG      memex-ingest-neg      → Cloud Run memex-ingest (region from deploy-config)
#   2. backend service     memex-ingest-backend  ← settings READ from memex-api-backend every run
#                                                  (scheme, protocol, logging, Cloud Armor policy,
#                                                  custom headers, CDN, non-default timeout)
#                          + the NEG attached as its backend
#   3. url-map route       on URL_MAP_NAME (memex-app-lb): in every path matcher where
#                          /api/test-events reaches memex-api-backend today, one new rule sending
#                          exactly /api/test-events and /api/test-events/* to memex-ingest-backend,
#                          at a priority above the /api/ rule. Existing rules are carried over
#                          verbatim. The edit is planned by scripts/ingest-infra-json.mjs, which
#                          re-resolves a set of probe paths on the EDITED map and refuses unless
#                          the ingest paths moved and nothing else did; it also adds url-map
#                          `tests`, so `gcloud compute url-maps validate` and the import check the
#                          routing server-side. The import carries the map's fingerprint, so a
#                          concurrent edit makes it fail instead of being overwritten.
#
# Idempotent: a second run against a provisioned env changes nothing and says so.
# Order: run AFTER the first deploy that creates memex-ingest (deploy.sh Step 4a); it refuses
# to route to a service that does not exist.
#
# Usage:
#   ENV=int  DEPLOY_CONFIG_PROJECT=memex-ai-int  scripts/provision-ingest-route.sh
#   ENV=prod DEPLOY_CONFIG_PROJECT=memex-ai-prod scripts/provision-ingest-route.sh
# Env:
#   DRY_RUN=1   print every mutating command and the url-map diff; change nothing. Read-only
#               describe/list calls still run (they need the env's investigate/operate grant).
#   NEG_NAME, BACKEND_NAME, API_BACKEND_NAME   override memex-ingest-neg / memex-ingest-backend
#               / memex-api-backend.
# Rollback (prints its exact command at the end): re-import the saved original url map. The NEG
# and backend are inert once no rule points at them.
#
# Running it against int or prod is a production change: record it in the operations Memex and
# read state before and after [per std-56]. DRY_RUN=1 first, always.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "${REPO_ROOT}/scripts/deploy-config.sh"

DRY_RUN="${DRY_RUN:-0}"
NEG_NAME="${NEG_NAME:-memex-ingest-neg}"
BACKEND_NAME="${BACKEND_NAME:-memex-ingest-backend}"
API_BACKEND_NAME="${API_BACKEND_NAME:-memex-api-backend}"
HELPER="${REPO_ROOT}/scripts/ingest-infra-json.mjs"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/ingest-route.XXXXXX")"

run() {
  if [ "$DRY_RUN" = "1" ]; then
    printf '[dry-run]'
    printf ' %q' "$@"
    printf '\n'
  else
    "$@"
  fi
}

# resource_exists <gcloud describe ...>: 0 exists, 1 absent (NOT_FOUND). Any other failure
# (permission, auth, network) stops the run rather than reading as "absent" and creating.
resource_exists() {
  local err rc=0
  err="$("$@" 2>&1 >/dev/null)" || rc=$?
  if [ "$rc" -eq 0 ]; then return 0; fi
  if grep -qiE 'NOT_FOUND|not found|was not found|does not exist' <<<"$err"; then return 1; fi
  echo "ERROR: could not read state with: $*" >&2
  printf '%s\n' "$err" >&2
  exit 1
}

echo "▸ env=${ENV} project=${GCP_PROJECT} region=${REGION} url_map=${URL_MAP_NAME} ingest=${INGEST_SERVICE} dry_run=${DRY_RUN}"

# ── Pre-flight (read-only) ──────────────────────────────────────────────────
if ! resource_exists gcloud run services describe "$INGEST_SERVICE" --region "$REGION" --project "$GCP_PROJECT"; then
  echo "ERROR: Cloud Run service ${INGEST_SERVICE} does not exist in ${GCP_PROJECT}/${REGION}." >&2
  echo "       Deploy first (deploy.sh Step 4a creates it), then re-run. Nothing was changed." >&2
  exit 1
fi
if ! resource_exists gcloud compute backend-services describe "$API_BACKEND_NAME" --global --project "$GCP_PROJECT"; then
  echo "ERROR: ${API_BACKEND_NAME} not found — this script copies its settings. Nothing was changed." >&2
  exit 1
fi
API_BACKEND_JSON="$(gcloud compute backend-services describe "$API_BACKEND_NAME" --global --project "$GCP_PROJECT" --format=json)"
ORIGINAL_MAP="${WORK}/url-map.original.json"
gcloud compute url-maps describe "$URL_MAP_NAME" --global --project "$GCP_PROJECT" --format=json > "$ORIGINAL_MAP"
echo "▸ saved the current url map to ${ORIGINAL_MAP}"

# ── 1. Serverless NEG ───────────────────────────────────────────────────────
if resource_exists gcloud compute network-endpoint-groups describe "$NEG_NAME" --region "$REGION" --project "$GCP_PROJECT"; then
  echo "▸ NEG ${NEG_NAME} exists (unchanged)"
else
  echo "▸ create serverless NEG ${NEG_NAME} → Cloud Run ${INGEST_SERVICE}"
  run gcloud compute network-endpoint-groups create "$NEG_NAME" \
    --region "$REGION" --project "$GCP_PROJECT" \
    --network-endpoint-type=serverless \
    --cloud-run-service="$INGEST_SERVICE"
fi

# ── 2. Backend service, settings copied from memex-api-backend ──────────────
BACKEND_EXISTS=0
if resource_exists gcloud compute backend-services describe "$BACKEND_NAME" --global --project "$GCP_PROJECT"; then
  BACKEND_EXISTS=1
  echo "▸ backend ${BACKEND_NAME} exists (unchanged)"
else
  CREATE_ARGS=()
  while IFS= read -r line; do CREATE_ARGS+=("$line"); done < <(printf '%s' "$API_BACKEND_JSON" | node "$HELPER" backend-create-args --name "$BACKEND_NAME")
  echo "▸ create backend ${BACKEND_NAME} (settings from ${API_BACKEND_NAME})"
  run gcloud compute backend-services create "${CREATE_ARGS[@]}" --project "$GCP_PROJECT"
fi

# Cloud Armor: whatever policy guards memex-api-backend guards memex-ingest-backend too, or the
# ingest path becomes the one door the policy does not cover. Not a `create` flag, so applied
# with `update` — and only when the ingest backend does not already carry that policy.
API_POLICY="$(printf '%s' "$API_BACKEND_JSON" | node "$HELPER" security-policy)"
if [ -n "$API_POLICY" ]; then
  INGEST_POLICY=""
  if [ "$BACKEND_EXISTS" = "1" ]; then
    INGEST_POLICY="$(gcloud compute backend-services describe "$BACKEND_NAME" --global --project "$GCP_PROJECT" --format=json | node "$HELPER" security-policy)"
  fi
  if [ "$INGEST_POLICY" = "$API_POLICY" ]; then
    echo "▸ ${BACKEND_NAME} already carries Cloud Armor policy ${API_POLICY}"
  else
    echo "▸ apply Cloud Armor policy ${API_POLICY} to ${BACKEND_NAME} (as on ${API_BACKEND_NAME})"
    run gcloud compute backend-services update "$BACKEND_NAME" --global --project "$GCP_PROJECT" --security-policy="$API_POLICY"
  fi
else
  echo "▸ ${API_BACKEND_NAME} has no Cloud Armor policy — none applied to ${BACKEND_NAME}"
fi

NEG_URL_SUFFIX="/regions/${REGION}/networkEndpointGroups/${NEG_NAME}"
ATTACHED=0
if [ "$BACKEND_EXISTS" = "1" ]; then
  BACKENDS="$(gcloud compute backend-services describe "$BACKEND_NAME" --global --project "$GCP_PROJECT" --format='value(backends[].group)')"
  if grep -qF "$NEG_URL_SUFFIX" <<<"$BACKENDS"; then ATTACHED=1; fi
fi
if [ "$ATTACHED" = "1" ]; then
  echo "▸ ${NEG_NAME} already attached to ${BACKEND_NAME}"
else
  echo "▸ attach ${NEG_NAME} to ${BACKEND_NAME}"
  run gcloud compute backend-services add-backend "$BACKEND_NAME" --global --project "$GCP_PROJECT" \
    --network-endpoint-group="$NEG_NAME" \
    --network-endpoint-group-region="$REGION"
fi

# ── 3. URL map route ────────────────────────────────────────────────────────
INGEST_BACKEND_URL="https://www.googleapis.com/compute/v1/projects/${GCP_PROJECT}/global/backendServices/${BACKEND_NAME}"
PLAN_JSON="${WORK}/plan.json"
node "$HELPER" url-map-plan --api-backend "$API_BACKEND_NAME" --ingest-backend-url "$INGEST_BACKEND_URL" < "$ORIGINAL_MAP" > "$PLAN_JSON"
node -e 'const p=require(process.argv[1]); for (const n of p.notes) console.log("  · "+n)' "$PLAN_JSON"
CHANGED="$(node -e 'process.stdout.write(String(require(process.argv[1]).changed))' "$PLAN_JSON")"

if [ "$CHANGED" != "true" ]; then
  echo "▸ url map ${URL_MAP_NAME} already routes the ingest paths (unchanged)"
else
  NEW_MAP="${WORK}/url-map.new.json"
  node -e 'const p=require(process.argv[1]); process.stdout.write(JSON.stringify(p.urlMap,null,2)+"\n")' "$PLAN_JSON" > "$NEW_MAP"
  NORMALISED_ORIGINAL="${WORK}/url-map.original.pretty.json"
  node -e 'const m=require(process.argv[1]); for (const k of ["id","creationTimestamp","selfLink","kind"]) delete m[k]; process.stdout.write(JSON.stringify(m,null,2)+"\n")' "$ORIGINAL_MAP" > "$NORMALISED_ORIGINAL"
  echo "▸ url map diff (current → planned):"
  diff -u "$NORMALISED_ORIGINAL" "$NEW_MAP" || true
  if [ "$DRY_RUN" = "1" ]; then
    echo "[dry-run] gcloud compute url-maps validate --source ${NEW_MAP} --global --project ${GCP_PROJECT}"
    echo "[dry-run] gcloud compute url-maps import ${URL_MAP_NAME} --source ${NEW_MAP} --global --project ${GCP_PROJECT} --quiet"
  else
    # validate runs the url map's `tests` (including the ones the plan added) server-side.
    # It needs the backend to exist, which is why it runs only on a real run.
    gcloud compute url-maps validate --source "$NEW_MAP" --global --project "$GCP_PROJECT"
    gcloud compute url-maps import "$URL_MAP_NAME" --source "$NEW_MAP" --global --project "$GCP_PROJECT" --quiet
    # The rollback source drops the fingerprint: after this import the original one is stale
    # and would make the rollback import fail.
    ROLLBACK_MAP="${WORK}/url-map.rollback.json"
    node -e 'const m=require(process.argv[1]); delete m.fingerprint; process.stdout.write(JSON.stringify(m,null,2)+"\n")' "$NORMALISED_ORIGINAL" > "$ROLLBACK_MAP"
    echo "▸ imported. Rollback, if needed (restores the map exactly as it was read):"
    echo "    gcloud compute url-maps import ${URL_MAP_NAME} --source ${ROLLBACK_MAP} --global --project ${GCP_PROJECT} --quiet"
  fi
fi

echo ""
if [ "$DRY_RUN" = "1" ]; then
  echo "ℹ Dry run (${ENV}): nothing was changed. Files kept in ${WORK}."
else
  echo "✅ ${ENV}: ingest route provisioned. Verify (allow ~1–3 min for LB config to propagate):"
  echo "    curl -s -D - -o /dev/null -X POST https://${PUBLIC_HOST}/api/test-events/batch | grep -i x-memex-service   # → ${INGEST_SERVICE}"
  echo "    curl -s -D - -o /dev/null https://${PUBLIC_HOST}/api/health | grep -i x-memex-service                   # → ${SERVICE}"
  echo "  Then set INGEST_ROUTE=live in memex-${ENV}-deploy-env so the smoke's route check becomes mandatory."
  echo "    gcloud logging read 'resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"${INGEST_SERVICE}\" AND httpRequest.requestUrl:\"/api/test-events\"' --project ${GCP_PROJECT} --limit 5 --freshness 10m"
  echo "    make smoke-${ENV}    # ingest-route smoke checks the route end to end"
  echo "  Files kept in ${WORK} (the original map is the rollback source)."
fi
