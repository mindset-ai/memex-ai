#!/bin/bash
set -euo pipefail

# ── PAM requirement ───────────────────────────────────────────
# This script requires a PAM grant on:
#   memex-int-deploy-server  (when ENV=int)
#   memex-prod-deploy-server (when ENV=prod)
# Eligibility: domain:mindset.ai. Max duration: 2h. Request a grant via
# `gcloud pam grants create` before running. See README.md for details.
# The optional conversion-secret checks need only secretmanager.versions.get on those
# secrets (metadata, never the value) and abort the deploy if it is missing (spec-641).
# Adding new secrets, KMS keys, or runtime roles may require a PAM update —
# contact support@memex.ai before merging changes that affect the deploy
# surface.

# ── Configuration ──────────────────────────────────────────────
# All env-specific values come from scripts/deploy-config.sh — sourced via the
# repo root so a single ENV var switches everything (project, region, SQL
# instance, bucket, hostnames). Default ENV=int matches today; ENV=prod
# targets memex-ai-prod (b-9).

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PKG_DIR="${REPO_ROOT}/packages/server"
cd "${PKG_DIR}"
source "${REPO_ROOT}/scripts/deploy-config.sh"

# Per-script extras (not env-specific).
PROXY_PORT=15432       # local cloud-sql-proxy port for migrations
# The runtime DATABASE_URL (the restricted memex_app role, spec-199 t-14) is NOT composed here.
# Cloud Run reads it from this Secret Manager secret, so no service or revision configuration
# holds the database credential (operations spec-40 t-23). See the pre-flight check below.
RUNTIME_DB_URL_SECRET="memex-api-database-url"

# ── Secret prerequisites ──────────────────────────────────────
# These secrets must exist in GCP Secret Manager before --update-secrets below
# can wire them into the Cloud Run revision. Create once per project (see
# scripts/deploy-config.sh comments + b-9 t-1 for the prod provisioning notes).
#
# For prod, all 5 secrets (auth-jwt-secret, anthropic-api-key,
# postmark-server-token, openai-api-key, memex-prod-db-password) are stored
# with --replication-policy=user-managed --locations=us-east4 to satisfy the
# org policy `constraints/gcp.resourceLocations`.
#
# Rotating AUTH_JWT_SECRET invalidates every active session (everyone signs in again).
# Pre-flight: fail fast if the required secrets don't exist, so we don't ship a broken revision.

echo "Verifying required secrets exist in Secret Manager (project=${GCP_PROJECT})..."
for S in auth-jwt-secret postmark-server-token anthropic-api-key openai-api-key; do
  if ! gcloud secrets describe "$S" --project "${GCP_PROJECT}" >/dev/null 2>&1; then
    echo ""
    echo "ERROR: secret '$S' not found in project '${GCP_PROJECT}'."
    echo "See the comment block at the top of deploy.sh / scripts/deploy-config.sh for creation commands."
    exit 1
  fi
done
# NOTE (spec-641): the optional-secret checks below (cohere, slack, mixpanel, stripe) and
# the later postmark-webhook-token and mindset-org-api-key checks use `gcloud secrets
# describe` and treat ANY failure, including PERMISSION_DENIED, as "absent". That is safe
# only because no --remove-secrets step exists for them: --update-secrets merges, so an
# absent group leaves its live wiring in place. If a remove step is ever added for one of
# them, move its check to secret_group_enabled (scripts/deploy-secret-checks.sh) first,
# or a permission problem will silently strip it from the live service.
# COHERE_API_KEY is optional — only needed if EMBEDDING_PROVIDER=cohere is set
# for A/B comparison. Default provider is OpenAI.
if gcloud secrets describe cohere-api-key --project "${GCP_PROJECT}" >/dev/null 2>&1; then
  echo "  ✓ all required secrets present (+ cohere-api-key for optional A/B)"
  HAS_COHERE=1
else
  echo "  ✓ all required secrets present (cohere-api-key not configured — OpenAI-only)"
  HAS_COHERE=0
fi
# SLACK_CLIENT_SECRET is optional until b-23 (Slack integration) ships to prod.
# Once b-23 is live, the decision in b-23 covers whether to make this mandatory.
if gcloud secrets describe slack-client-secret --project "${GCP_PROJECT}" >/dev/null 2>&1; then
  echo "  ✓ slack-client-secret present — Slack integration enabled"
  HAS_SLACK=1
else
  echo "  ⚠ slack-client-secret not found — Slack integration disabled (see b-23)"
  HAS_SLACK=0
fi
# MIXPANEL_TOKEN is optional (spec-244 analytics forwarder, dec-2/dec-9). Wired ONLY
# if the secret exists, so a deploy never breaks before it's provisioned — the
# forwarder simply stays in capture-only mode (events land in usage_events and are
# queryable in SQL; nothing forwards) until the secret lands. Same two-step
# provisioning as the other optional secrets (NO further code change): create the per-env
# secret AND grant the Cloud Run runtime SA read access. The per-env separation
# (dec-9) is the VALUE — the int secret holds the memex-int Mixpanel project token,
# prod holds memex-prod's — so int events never reach the prod project.
#   printf %s "<project-token>" | gcloud secrets create memex-mixpanel-token --data-file=- \
#     --project "${GCP_PROJECT}" --replication-policy=user-managed --locations=us-east4
#   gcloud secrets add-iam-policy-binding memex-mixpanel-token --project "${GCP_PROJECT}" \
#     --member="serviceAccount:<cloud-run-runtime-SA>" \
#     --role="roles/secretmanager.secretAccessor"
if gcloud secrets describe memex-mixpanel-token --project "${GCP_PROJECT}" >/dev/null 2>&1; then
  echo "  ✓ memex-mixpanel-token present — analytics forwarder enabled"
  HAS_MIXPANEL=1
else
  echo "  ⚠ memex-mixpanel-token not found — analytics forwarder in capture-only mode (spec-244)"
  HAS_MIXPANEL=0
fi
# Outcome events (spec-692 t-3, dec-7): Memex sends its own onboarding steps to its Outcome
# events address. Optional; the two secrets are wired only when BOTH
# exist — the Outcome events sending key of the Memex holding the onboarding Outcome, and the
# key the subject hash is made with (never the sending key). Without them the destination is
# off and the server makes no request (services/.ee/outcomes/forwarder-sink.ts). Same two-step
# provisioning as MIXPANEL above (create the per-env secret, grant the runtime SA
# secretAccessor):
#   printf %s "<mxk_... outcome events key>" | gcloud secrets create memex-outcome-events-sending-key --data-file=- \
#     --project "${GCP_PROJECT}" --replication-policy=user-managed --locations=us-east4
#   openssl rand -hex 32 | tr -d '\n' | gcloud secrets create memex-outcome-subject-hash-key --data-file=- \
#     --project "${GCP_PROJECT}" --replication-policy=user-managed --locations=us-east4
# OUTCOME_EVENTS_URL (deploy-config.sh, from the memex-<env>-deploy-env secret) names where
# they go, e.g. https://memex.ai; it is declared, never defaulted [per std-50].
if gcloud secrets describe memex-outcome-events-sending-key --project "${GCP_PROJECT}" >/dev/null 2>&1 \
   && gcloud secrets describe memex-outcome-subject-hash-key --project "${GCP_PROJECT}" >/dev/null 2>&1; then
  echo "  ✓ Outcome events secrets present — Memex sends its own onboarding steps (spec-692)"
  HAS_OUTCOME_EVENTS=1
else
  echo "  ⚠ Outcome events secrets not found — Memex sends no onboarding steps (spec-692)"
  HAS_OUTCOME_EVENTS=0
fi
# STRIPE secrets are optional (spec-171 hosted purchase flow). Wired ONLY if BOTH
# secrets exist, so an env without billing configured deploys fine. Same two-step
# provisioning as MIXPANEL above (NO further code change): create the per-env
# secrets AND grant the Cloud Run runtime SA read access. Per-env VALUES differ —
# int holds Stripe TEST keys, prod holds LIVE keys (the secret's value carries the
# separation, like MIXPANEL).
#   printf %s "<sk_...>"    | gcloud secrets create memex-stripe-secret-key --data-file=- \
#     --project "${GCP_PROJECT}" --replication-policy=user-managed --locations=us-east4
#   printf %s "<whsec_...>" | gcloud secrets create memex-stripe-webhook-secret --data-file=- \
#     --project "${GCP_PROJECT}" --replication-policy=user-managed --locations=us-east4
#   # then add-iam-policy-binding secretAccessor for the Cloud Run runtime SA on each.
if gcloud secrets describe memex-stripe-secret-key --project "${GCP_PROJECT}" >/dev/null 2>&1 \
   && gcloud secrets describe memex-stripe-webhook-secret --project "${GCP_PROJECT}" >/dev/null 2>&1; then
  echo "  ✓ Stripe secrets present — hosted purchase flow enabled"
  HAS_STRIPE=1
else
  echo "  ⚠ Stripe secrets not found — hosted purchase flow disabled (spec-171)"
  HAS_STRIPE=0
fi
# Conversion API credentials (spec-21 issue-3). One optional block per ad platform —
# wired only if ALL secrets for that platform exist, so a partial or missing setup
# never breaks the deploy. When any secret is absent the corresponding conversion
# function in conversion-apis.ts silently skips. Same two-step provisioning as
# MIXPANEL above (create secret + grant runtime SA secretAccessor). Provisioning
# commands (substitute the correct project, SA, and credential values):
#   printf %s "<id>"     | gcloud secrets create google-ads-client-id           --data-file=- --project "${GCP_PROJECT}" --replication-policy=user-managed --locations=us-east4
#   printf %s "<secret>" | gcloud secrets create google-ads-client-secret       --data-file=- --project "${GCP_PROJECT}" --replication-policy=user-managed --locations=us-east4
#   printf %s "<token>"  | gcloud secrets create google-ads-refresh-token       --data-file=- --project "${GCP_PROJECT}" --replication-policy=user-managed --locations=us-east4
#   printf %s "<token>"  | gcloud secrets create google-ads-developer-token     --data-file=- --project "${GCP_PROJECT}" --replication-policy=user-managed --locations=us-east4
#   printf %s "<id>"     | gcloud secrets create google-ads-customer-id         --data-file=- --project "${GCP_PROJECT}" --replication-policy=user-managed --locations=us-east4
#   printf %s "<id>"     | gcloud secrets create google-ads-conversion-action-id --data-file=- --project "${GCP_PROJECT}" --replication-policy=user-managed --locations=us-east4
#   printf %s "<token>"  | gcloud secrets create linkedin-access-token        --data-file=- --project "${GCP_PROJECT}" --replication-policy=user-managed --locations=us-east4
#   printf %s "<id>"     | gcloud secrets create linkedin-ad-account-id       --data-file=- --project "${GCP_PROJECT}" --replication-policy=user-managed --locations=us-east4
#   printf %s "<id>"     | gcloud secrets create linkedin-conversion-id       --data-file=- --project "${GCP_PROJECT}" --replication-policy=user-managed --locations=us-east4
#   # then for each: gcloud secrets add-iam-policy-binding <secret> --project "${GCP_PROJECT}" --member="serviceAccount:<runtime-SA>" --role="roles/secretmanager.secretAccessor"
# spec-21: a conversion secret is only USABLE if it has an ENABLED `latest` VERSION.
# `gcloud secrets describe` passes on an empty (versionless) container, which would flip a
# guard ON and then fail the Cloud Run deploy resolving `:latest` (the linkedin-ad-account-id
# half-provisioned incident). So the version is checked, and a half-provisioned secret
# cleanly DISABLES its conversion group rather than breaking the deploy.
# spec-641: the check reads METADATA (`versions describe`, needs secretmanager.versions.get),
# never the value, and FAILS CLOSED. NOT_FOUND or a non-ENABLED latest version disables the
# group; PERMISSION_DENIED or any other error ABORTS the deploy here, before any build,
# migration or Cloud Run change. A permission problem must never read as "absent", because a
# disabled group's env vars are stripped from the live service below (--remove-secrets).
# spec-641 dec-4: a GENUINE absence must not silently strip a group that is live either.
# When a group resolves absent, the live service is read (read-only, run.services.get); if
# it carries any of the group's env vars the deploy ABORTS here unless the operator sets the
# group's override to exactly 1, in the deploy shell or, for a CI deploy, as a line in the
# memex-<env>-deploy-env secret (remove it again afterwards):
#   ALLOW_DISABLE_GOOGLE_ADS=1   deliberately disable Google Ads conversions
#   ALLOW_DISABLE_LINKEDIN=1     deliberately disable LinkedIn conversions
# A first deploy (service not found) proceeds; any other failure to read the service aborts.
# The always-on OPENAI_PIXEL_* removal below is intentional (spec-38 dec-1) and not guarded.
# Logic and rationale: scripts/deploy-secret-checks.sh.
source "${PKG_DIR}/scripts/deploy-secret-checks.sh"

# The runtime DATABASE_URL secret is REQUIRED and checked FAIL CLOSED (operations spec-40
# t-23). Metadata only (`versions describe latest`, secretmanager.versions.get, the same read
# as the spec-641 checks above); the value is never read here. Anything but an ENABLED latest
# version aborts: a missing secret, an empty container, a disabled or destroyed latest
# version, PERMISSION_DENIED or any other error. Cloud Run could not resolve `:latest` in any
# of those cases, and the service must never be deployed without its database URL.
# Provisioning (once per project, as an operator): create the secret holding
#   postgresql://memex_app:<url-encoded password>@localhost:5432/<db>
# (host and port are ignored at runtime, CLOUD_SQL_SOCKET wins) and give the Cloud Run
# runtime SA secretAccessor on it. Rotating the memex_app password means adding a new
# version here; the next revision picks it up.
RUNTIME_DB_URL_STATUS="$(secret_version_status "${RUNTIME_DB_URL_SECRET}")"
if [ "${RUNTIME_DB_URL_STATUS}" != "present" ]; then
  {
    echo ""
    echo "ERROR: the runtime database URL secret '${RUNTIME_DB_URL_SECRET}' is not usable in project '${GCP_PROJECT}'."
    echo "  - ${RUNTIME_DB_URL_STATUS}"
    echo "Cloud Run reads DATABASE_URL from this secret, so the deploy stops here, before any build,"
    echo "migration or Cloud Run change. Create the secret with an ENABLED version (see the comment"
    echo "above this check). The deploying identity needs secretmanager.versions.get on it, not value access."
  } >&2
  exit 1
fi
echo "  ✓ ${RUNTIME_DB_URL_SECRET} present — DATABASE_URL served from Secret Manager"

if secret_group_enabled "Google Ads conversion" \
     google-ads-client-id \
     google-ads-client-secret \
     google-ads-refresh-token \
     google-ads-developer-token \
     google-ads-customer-id \
     google-ads-conversion-action-id; then
  echo "  ✓ Google Ads conversion secrets present — Enhanced Conversions enabled (spec-21)"
  HAS_GOOGLE_ADS_CONVERSIONS=1
else
  guard_live_conversion_group "Google Ads conversion" ALLOW_DISABLE_GOOGLE_ADS \
    GOOGLE_ADS_CLIENT_ID \
    GOOGLE_ADS_CLIENT_SECRET \
    GOOGLE_ADS_REFRESH_TOKEN \
    GOOGLE_ADS_DEVELOPER_TOKEN \
    GOOGLE_ADS_CUSTOMER_ID \
    GOOGLE_ADS_CONVERSION_ACTION_ID
  echo "  ⚠ Google Ads conversion secrets not found — Enhanced Conversions disabled (spec-21 issue-3)"
  HAS_GOOGLE_ADS_CONVERSIONS=0
fi
if secret_group_enabled "LinkedIn conversion" \
     linkedin-access-token \
     linkedin-ad-account-id \
     linkedin-conversion-id; then
  echo "  ✓ LinkedIn Conversions API secrets present — server-side conversions enabled (spec-21)"
  HAS_LINKEDIN_CONVERSIONS=1
else
  guard_live_conversion_group "LinkedIn conversion" ALLOW_DISABLE_LINKEDIN \
    LINKEDIN_ACCESS_TOKEN \
    LINKEDIN_AD_ACCOUNT_ID \
    LINKEDIN_CONVERSION_ID
  echo "  ⚠ LinkedIn Conversions API secrets not found — LinkedIn server-side conversions disabled (spec-21 issue-3)"
  HAS_LINKEDIN_CONVERSIONS=0
fi

# ── KMS prerequisite ─────────────────────────────────────────
# The Slack token encryption path (services/slack/crypto.ts) requires a
# symmetric CryptoKey 'slack-tokens' in keyRing 'memex'. Without it the
# production server cannot encrypt or decrypt Slack OAuth tokens. This guard
# prevents deploying a revision that would fail silently on first token write.
# Provision once via the commands in b-23 T-11.
echo "Verifying KMS key for Slack token encryption..."
if ! gcloud kms keys describe slack-tokens \
    --keyring=memex \
    --location="$REGION" \
    --project="$GCP_PROJECT" >/dev/null 2>&1; then
  echo ""
  echo "ERROR: KMS CryptoKey 'slack-tokens' not found in keyRing 'memex' ($REGION, $GCP_PROJECT)."
  echo "This key is required before deploying any revision that includes the Slack integration."
  echo "Run the provisioning commands in b-23 T-11 first."
  exit 1
fi
echo "  ✓ KMS key 'slack-tokens' present"

# ── spec-665 t-4: memex-ingest sizing pre-flight ─────────────
# The INGEST_* values are declared in scripts/deploy-config.sh (dec-2's numbers, overridable
# per env in memex-<env>-deploy-env). Refuse a malformed value HERE, before any build,
# migration or Cloud Run change, rather than letting gcloud or the budget guard trip on it
# half-way through a deploy. The worker's share must leave the accept path at least one
# connection of the pool, or a busy drain starves the very insert it exists to keep cheap.
for INGEST_VAR in INGEST_MIN_INSTANCES INGEST_MAX_INSTANCES INGEST_DB_POOL_MAX INGEST_WORKER_CONNECTIONS; do
  if ! [[ "${!INGEST_VAR:-}" =~ ^[0-9]+$ ]]; then
    echo "ERROR: ${INGEST_VAR}='${!INGEST_VAR:-}' is not a non-negative integer (spec-665 t-4; see scripts/deploy-config.sh)." >&2
    exit 1
  fi
done
if [ "${INGEST_MAX_INSTANCES}" -lt 1 ] || [ "${INGEST_MIN_INSTANCES}" -gt "${INGEST_MAX_INSTANCES}" ]; then
  echo "ERROR: memex-ingest needs max ≥ 1 and min ≤ max (min=${INGEST_MIN_INSTANCES} max=${INGEST_MAX_INSTANCES})." >&2
  exit 1
fi
if [ "${INGEST_WORKER_CONNECTIONS}" -lt 1 ] || [ "${INGEST_WORKER_CONNECTIONS}" -ge "${INGEST_DB_POOL_MAX}" ]; then
  echo "ERROR: INGEST_WORKER_CONNECTIONS=${INGEST_WORKER_CONNECTIONS} must be ≥ 1 and < INGEST_DB_POOL_MAX=${INGEST_DB_POOL_MAX} (the accept path needs the rest)." >&2
  exit 1
fi
echo "  ✓ ${INGEST_SERVICE}: min ${INGEST_MIN_INSTANCES} / max ${INGEST_MAX_INSTANCES}, pool ${INGEST_DB_POOL_MAX} (worker ${INGEST_WORKER_CONNECTIONS})"

# ── spec-676 t-1: heap-declaration pre-flight ────────────────
# Each service's container memory and V8 heap ceiling are declared as a pair in
# scripts/deploy-config.sh. Refuse HERE, before any build, migration or Cloud Run change, when
# either half is missing or the ceiling is not at or below 80% of the container. An undeclared
# ceiling is how memex-api ran a ~258 MB heap in a 512Mi container until 2026-12-10; a ceiling
# above the container is what the next deploy after that day's by-hand fix would have shipped.
# The arithmetic is pure and unit-tested (src/deploy/heap-declaration.ts); this line only hands
# it the values the two `gcloud run deploy` calls below will apply. `${VAR:-}` so a missing value
# reaches the guard, which names it, instead of dying here on `set -u` with no explanation.
HEAP_DECLARATIONS="${SERVICE}:${API_MEMORY:-}:${API_HEAP_MB:-},${INGEST_SERVICE}:${INGEST_MEMORY:-}:${INGEST_HEAP_MB:-}" pnpm run deploy:verify-heap

# ── Step 1: Local build check ────────────────────────────────
# spec-417 dec-5 + dec-6 — the deploy order is:
#   Step 1 local build check → Step 2 container build/push → Step 3 SCHEMA migrations
#   (1a/1b) → Step 4 Cloud Run cutover → Step 5 DATA backfills (1c–1f, post-cutover).
# dec-5 moved build/push ahead of migrations; dec-6 then moved the data backfills
# past the cutover. Together they collapse the window in which the OLD revision runs
# against the NEW schema to ~schema-DDL-apply + cutover time. On the 2026-06-26
# incident that window was ~20 min — but the driver was the first-run data backfills
# (~18 min), NOT the build (~89s cache-hit); see issue-1. SCHEMA migrations (1a/1b)
# still land BEFORE the revision swap, so the b-36 invariant in Step 3 is preserved —
# and a build failure now aborts BEFORE any migration runs, which is strictly safer.
echo ""
echo "Running local build check..."
pnpm run build

# ── Step 2: Build and push container ──────────────────────────
echo ""
echo "Building container image (${IMAGE})..."

# Submit from the repo root so the build context includes packages/shared
# (workspace dep of @memex/server). The Dockerfile at the repo root is
# workspace-aware; .gcloudignore there keeps the upload lean.
#
# spec-281 Fix 2: build via cloudbuild.yaml (not bare `--tag`) so the build reuses
# cached layers from the previously-pushed image (`--cache-from` + BuildKit inline
# cache). `--tag` gives the clean Cloud Build worker no cache, so the pnpm-install
# `deps` layer rebuilt every deploy even when only source changed (~2min wasted on
# int + prod). `_IMAGE` is env-keyed, so this lands identically on both.
( cd "${REPO_ROOT}" && gcloud builds submit \
  --config cloudbuild.yaml \
  --substitutions "_IMAGE=${IMAGE}" \
  --project "${GCP_PROJECT}" \
  --region "${REGION}" \
  --default-buckets-behavior=regional-user-owned-bucket )

# ── Step 3: Run SCHEMA migrations (pre-cutover) ───────────────
# Two phases, matching the project convention (packages/server/TEST.md):
#   1a. drizzle-kit migrate  → journal-tracked files (0000–0008)
#   1b. apply-hand-migrations.sh → hand-written files (0009+), tracked in manual_migrations
#
# spec-417 dec-6 — only the SCHEMA DDL (1a/1b) runs here, before the cutover. The
# DATA backfills/generation (formerly 1c–1f) moved to Step 5, AFTER the Cloud Run
# revision is serving traffic. Reason (issue-1): the 2026-06-26 ~18-min downtime
# was the first-run backfills sitting in the OLD-revision-vs-NEW-schema window, not
# the build (which was ~89s cache-hit). The DDL itself is seconds, so keeping only
# 1a/1b pre-cutover collapses that window to ~DDL + cutover; the backfills (idempotent,
# non-gating, and not required for the new code to boot) run post-cutover where they
# cost wall-clock but never downtime. The cloud-sql-proxy started below stays UP
# across the cutover and is torn down in Step 5.
#
# ⚠️  b-36 canonical-refs hard switch: SCHEMA migrations MUST land before the Cloud
# Run revision swap (Step 4 below). The new server resolves entities by canonical
# ref + `seq` columns added in 0052 (doc_comments_seq) and rejects UUID inputs
# at the MCP boundary. Swapping the revision first would leave the old code
# running against a fresh schema (harmless) but the new code running against
# the old schema (broken section / comment lookups). The invariant is only that
# SCHEMA migrations (1a/1b) land BEFORE the Cloud Run revision swap (Step 4) — NOT
# before the image build, and the data backfills (Step 5) carry no such constraint.
# Per spec-417 dec-5 + dec-6 the order is now build → push → schema migrations →
# deploy → data backfills, which preserves this invariant while shrinking the window
# in which the OLD revision runs against the NEW schema to ~DDL-apply + cutover time.
#
# FIRST-TIME BOOTSTRAP (run once per environment before the first deploy through this
# path, e.g. against prod that's had 0009–0017 applied manually):
#   DATABASE_URL="..." ./scripts/apply-hand-migrations.sh --seed
# That marks every existing hand-written file as already-applied without running it.
# Subsequent deploys then only execute genuinely new files.
#
# ⚠️  PREREQUISITES for the standards-embeddings stack (doc-8 / migrations 0023+ and 0032):
#
#   1. pgvector extension MUST be available on the Cloud SQL instance.
#      It is available by default on POSTGRES_17 in Cloud SQL — migrations
#      `CREATE EXTENSION IF NOT EXISTS vector` self-install at the DB level.
#      (Do NOT set --database-flags=cloudsql.enable_pgvector=on — Cloud SQL
#      rejects that flag on POSTGRES_17 as "invalidFlagName".)
#
#   2. OPENAI_API_KEY secret MUST be set in Secret Manager (checked in the pre-flight
#      block above). Standards-search runs OpenAI text-embedding-3-large at
#      query-time AND document-time — without it, every standard write fails and the
#      agent's `search_memex` tool returns nothing useful. If you ever rotate the
#      key, also re-run `pnpm tsx packages/server/scripts/backfill-memex-embeddings.ts`
#      to re-embed any docs that were inserted during the gap.

echo "Running database migrations (ENV=${ENV})..."

# Kill any stale proxy on our port (leftover from a failed earlier run).
lsof -ti tcp:${PROXY_PORT} 2>/dev/null | xargs kill -9 2>/dev/null || true
cloud-sql-proxy "${CLOUD_SQL_INSTANCE_CONN}" --port ${PROXY_PORT} &
PROXY_PID=$!
sleep 3

# URL-encode DB_PASS to survive postgresql:// parsing (random base64 contains '+/=' chars).
DB_PASS_ENC=$(python3 -c "import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1], safe=''))" "${DB_PASS}")
DB_URL="postgresql://${DB_USER}:${DB_PASS_ENC}@localhost:${PROXY_PORT}/${DB_NAME}"

# Runtime credentials for Cloud Run (spec-199 t-14). Migrations ALWAYS use the
# superuser path (DB_USER/DB_PASS); the request path runs as the restricted memex_app
# role that RLS enforces on (verified 2026-08-31 on int and prod).
#
# The runtime connection string is no longer built in this shell. Until operations spec-40
# t-23 it was composed here from RUNTIME_DB_USER / RUNTIME_DB_PASS and passed through
# --update-env-vars, which wrote the memex_app password into the service and every revision
# as a plain value. Cloud Run now reads DATABASE_URL from the ${RUNTIME_DB_URL_SECRET}
# secret (Step 4 below), checked fail closed in the pre-flight. The old fallback to the
# owner credential went with it: a new environment must provision that secret, and a
# deploy without it stops in pre-flight rather than quietly running the request path as
# the owner.

# ── spec-515 t-3: reserved-root collision gate (PRE-condition, gating) ────────
# `memexResolver` treats a word in RESERVED_API_ROOTS as "not a tenant", which is
# what makes a flat /api/<root> mount reachable — and what would strand a tenant
# that already owns that word as its namespace slug. The two features compete for
# one vocabulary (std-3 cl-7); this is the interlock.
#
# Runs BEFORE migrations on purpose: it is a precondition, so it must fail while
# the schema is still untouched. GATING (no `|| true`) — unlike the idempotent
# backfills in Step 5, a collision here means a live tenant is about to go
# unroutable. Exit 2 ("could not check") is treated exactly like exit 1: an
# unverified deploy is not a verified one.
#
# Invoked through the package's own `check-reserved-roots` script, matching every
# sibling one-off in packages/server (`db:backfill-*`, `db:seed*`). The first
# attempt was `pnpm --filter @memex/server tsx <file>`, which pnpm reads as "run
# the script NAMED tsx" — there is none, so it died with
# ERR_PNPM_RECURSIVE_RUN_NO_SCRIPT and, because this gate is fail-closed, aborted
# the whole deploy on its first real run. A named script keeps the deploy calling
# exactly what a developer can call locally, and deploy-script-parity.test.ts now
# asserts every script deploy.sh invokes actually exists.
echo "  1·pre. reserved-root collision check (spec-515)..."
if ! DATABASE_URL="${DB_URL}" pnpm --filter @memex/server check-reserved-roots; then
  echo ""
  echo "ERROR: reserved-root collision check did not pass — aborting before migrations."
  kill ${PROXY_PID} 2>/dev/null || true
  exit 1
fi

echo "  1a. drizzle-kit journal migrations..."
DATABASE_URL="${DB_URL}" pnpm db:migrate

echo "  1b. hand-written migrations..."
DATABASE_URL="${DB_URL}" bash "${PKG_DIR}/scripts/apply-hand-migrations.sh"

# spec-520 t-12 / spec-622 t-1: create the days ahead, drop the days past the retention window.
#
# ⚠ THIS IS THE SECOND RUNNER, NOT THE PRIMARY ONE (spec-622 dec-1). Since the 2026-11-12
# outage — a week without a deploy let test_events fill the memex-prod disk — the primary
# runner is the daily 01:00 UTC Cloud Run job. This step runs the same script after each
# deploy's migrations. It needs no lock code of its own: the script takes a Postgres advisory
# lock first. If the job is mid-run and visible as such, this step skips with exit 0; if the
# holder cannot be judged, the script waits for the lock (at most 180 s) rather than failing.
#
# SAME WINDOW, SAME RECORD (spec-622 round 2, R4/R5). Retention is a constant in the script
# (3 days, pinned to test-event-retention.ts by a test), so this step and the job cannot enforce
# different windows — nothing here, and no TEST_EVENTS_RETENTION_DAYS in this shell, changes it.
# Both runners write the same run record (COMMENT ON TABLE public.test_events), carrying
# firstRunAt forward, so the canary sees the latest run whichever runner made it.
#
# INTEGRITY FIRST (R1). Before any DDL the script checks test_events against the shared
# allow-list in scripts/test-events-integrity.mjs. A migration in this deploy that changes a
# test_events default, constraint or expression index must update EXPECTED there in the same
# change, or this step (and every job run after it) refuses with reason "integrity".
#
# ⚠ HERE, AND NOT IN THE SERVER. Partition DDL needs ownership, and the request path's role
# must not have it [per std-36]. This runs on DB_URL — the migration user, a member of the
# test_events_owner role since 0180 (the script SET ROLEs to it) — never on the runtime role. It
# is deliberately not the in-process setInterval shape used by activity-log-sweep, which runs
# inside the API server as the runtime role.
#
# Idempotent and safe on a schema that predates 0142: it exits quietly if test_events is not
# partitioned yet. A failure here is NOT fatal to the deploy: the scheduled job is the runner
# that is relied on and alerts on failure (spec-622 dec-2), 60 days of partitions exist ahead,
# and aborting a deploy over housekeeping would be the wrong trade. The script prints one
# JSON result line saying what it did either way.
echo "  1c. test_events partition maintenance..."
if ! DATABASE_URL="${DB_URL}" node "${PKG_DIR}/scripts/maintain-test-events-partitions.mjs"; then
  echo "  WARNING: partition maintenance failed — deploy continues (the scheduled job is the primary runner)."
  echo "           Read its JSON result line above; check the job's last run before the disk or horizon runs out."
fi

# 1c-2. Stale test names: REPORT ONLY (spec-676 t-4, dec-2).
#
# scripts/prune-stale-test-names.mjs deletes a test_event_latest row when its test last
# reported more than 30 days ago while another test on the same criterion reported since. The
# runner that deletes is the scheduled memex-stale-test-name-prune job
# (scripts/partition-maintenance/deploy-prune-job.sh). This step runs the same script with
# --dry-run: it reads, takes no lock, deletes nothing and writes no run record, and its one
# JSON line (event test_event_latest_stale_name_prune) puts the per-Memex backlog in every
# deploy log.
#
# WHY NOT A SECOND RUNNER, as 1c is for partitions. A missed partition run fills the disk, so
# two runners are worth having. A missed prune costs nothing — the rows wait for the next
# scheduled run — and a deploy should not be the moment evidence rows are deleted unattended,
# least of all the first time, when the backlog is a quarter of a million rows. So the deploy
# shows the number and the job does the deleting.
#
# Runs on DB_URL (the migration user), which may SET ROLE to test_name_pruner since 0223.
# Not fatal, for the reason 1c is not: housekeeping must never abort a deploy.
echo "  1c-2. stale test names (dry run — nothing is deleted)..."
if ! DATABASE_URL="${DB_URL}" node "${PKG_DIR}/scripts/prune-stale-test-names.mjs" --dry-run; then
  echo "  WARNING: the stale-test-name dry run failed — deploy continues. Read its output above."
fi

# NOTE (spec-417 dec-6): the data backfills/generation that used to run here (1c–1f)
# now run in Step 5, AFTER the Cloud Run cutover. The cloud-sql-proxy started above
# is deliberately LEFT RUNNING across the cutover (Step 4) and is torn down at the end
# of Step 5 — DB_URL stays valid for the backfills without re-establishing the proxy.
echo "Schema migrations complete (1a/1b) — proxy stays up for post-cutover backfills (Step 5)."

# DB_CONNECTIONS_PER_INSTANCE (spec-525 t-15) — memex-api declaring its OWN complete
# per-instance connection footprint to the budget guard, which stops inferring it.
#
# DERIVED from the pool this same command passes, not hand-set beside it: a literal here
# would go stale the day DB_POOL_MAX moves, and staleness in a declaration is worse than an
# inference because the guard TRUSTS it. One pool (db/connection.ts) + the spec-156 bus
# relay's `max: 1` (bus-relay.ts) = pool + 1. Unset DB_POOL_MAX means the code default of 5
# applies, hence the fallback.
#
# ⚠ THE LIMIT, recorded rather than assumed: this arithmetic knows about TWO pools because a
# human wrote it here. A third pool added anywhere in the server moves the real footprint and
# NOT this number, and the guard would trust the stale declaration. The durable fix is a pool
# registry that makes the total complete by construction — `memex-backstage` spec-19 t-3 built
# one on their side (#65). Nothing equivalent exists here, so this line is a hand-maintained
# contract, and that is the honest description of it.
#
# Derived HERE, ahead of the pre-flight, and passed to it: phase B refuses an undeclared
# service, and the plan run must budget the declaration this deploy is about to apply — not
# the live revision's, which it replaces.
MEMEX_DECLARED_CONNECTIONS=$(( ${DB_POOL_MAX:-5} + 1 ))
# spec-665 t-4: memex-ingest runs the same image, so the same arithmetic: one pool (the drain
# worker draws its INGEST_WORKER_CONNECTIONS from INSIDE it, dec-2) + the bus relay LISTEN.
INGEST_DECLARED_CONNECTIONS=$(( INGEST_DB_POOL_MAX + 1 ))

# ── Step 3b: connection-budget PRE-FLIGHT (spec-518 t-7) ──────
# The cheap save: refuse to touch prod at all if the scaling config is not explicit, or if the
# values about to be applied do not fit the connection ceiling. Runs HERE because the proxy from
# Step 3 is up, so the ceiling is read from Postgres (`pg_settings`) rather than from
# `gcloud sql describe`'s recorded flags — prod ran a week on a recorded ceiling sized for a
# machine that no longer existed (spec-518 dec-2). On prod an absent MAX_INSTANCES / MIN_INSTANCES /
# DB_POOL_MAX aborts: `${VAR:-default}` below turns a missing variable into a live configuration
# change, and that default is the trap rather than the arithmetic. On int the guard warns and
# continues (spec-518 dec-5) — int violates the corrected invariant at its own defaults
# (2 × 3 × (5+1) = 36 against 22 usable) and survives it, because int's load never extends the pools.
#
# spec-665 t-4: PLANNED_SERVICES adds memex-ingest's term at the values this deploy applies —
# appended when the service does not exist yet, so its FIRST deploy is budgeted before the
# cutover rather than discovered at Step 4b. Σ now includes 2 × INGEST_MAX × (INGEST_POOL + 1).
DB_URL="${DB_URL}" DB_CONNECTIONS_PER_INSTANCE="${MEMEX_DECLARED_CONNECTIONS}" PLANNED_SERVICES="${INGEST_SERVICE}:${INGEST_MAX_INSTANCES}:${INGEST_DECLARED_CONNECTIONS}" pnpm run deploy:verify-scaling -- --mode=plan

# ── Step 4: Deploy to Cloud Run ───────────────────────────────
echo ""
echo "Deploying to Cloud Run..."

# Build the secrets wiring string. OPENAI_API_KEY is required for
# semantic code search; COHERE_API_KEY is only wired if the secret exists
# (optional A/B provider for embedding experimentation).
#
# DATABASE_URL comes first and is unconditional (operations spec-40 t-23): the runtime
# connection string is a secret reference, never a plain value, and its secret was checked
# fail closed in the pre-flight. It must never appear in --update-env-vars again
# (runtime-database-url-secret.regression.test.ts).
SECRETS_WIRING="DATABASE_URL=${RUNTIME_DB_URL_SECRET}:latest"
SECRETS_WIRING+=",ANTHROPIC_API_KEY=anthropic-api-key:latest"
SECRETS_WIRING+=",POSTMARK_SERVER_TOKEN=postmark-server-token:latest"
SECRETS_WIRING+=",AUTH_JWT_SECRET=auth-jwt-secret:latest"
# spec-341: Basic-auth credential for the Postmark delivery webhook
# (/api/postmark/webhook). OPTIONAL — only wired if the secret exists (same
# posture as COHERE below), so this deploy never breaks if it's not yet created.
# Until the secret is present the webhook route returns 401 (deliveries rejected);
# email send-logging + Stripe capture work regardless. Create with:
#   gcloud secrets create postmark-webhook-token --replication-policy=user-managed \
#     --locations=us-east4 --data-file=- --project "<project>"
# Any failure reads as absent; safe only while no remove step exists (see the spec-641 NOTE
# above the optional-secret checks).
if gcloud secrets describe postmark-webhook-token --project "${GCP_PROJECT}" >/dev/null 2>&1; then
  SECRETS_WIRING+=",POSTMARK_WEBHOOK_TOKEN=postmark-webhook-token:latest"
fi
# spec-427 t-3 / dec-8 (ac-15): the lifecycle/broadcast path uses the REAL Postmark
# token ONLY in prod (the same server-token secret, on the real broadcast stream —
# no second Postmark server). int deliberately leaves POSTMARK_BROADCAST_TOKEN unset
# so the server defaults to Postmark's sandbox token and delivers no real broadcast
# mail (fail-safe — see getEmailSender). The transactional POSTMARK_SERVER_TOKEN
# wiring above is unchanged in both envs.
if [ "$ENV" = "prod" ]; then
  SECRETS_WIRING+=",POSTMARK_BROADCAST_TOKEN=postmark-server-token:latest"
fi
SECRETS_WIRING+=",OPENAI_API_KEY=openai-api-key:latest"
if [ "$HAS_SLACK" = "1" ]; then
  SECRETS_WIRING+=",SLACK_CLIENT_SECRET=slack-client-secret:latest"
fi
if [ "$HAS_COHERE" = "1" ]; then
  SECRETS_WIRING+=",COHERE_API_KEY=cohere-api-key:latest"
fi
# spec-585 (dec-1, dec-8, std-50): in-app Mindset agents. ALL-OR-NOTHING — the server
# refuses to boot on a partial Mindset config, so the org key and its three env vars
# are wired together or not at all. Wired only when BOTH the `mindset-org-api-key`
# secret exists in this project AND the env declares MINDSET_ENV (the Mindset
# Environment its key is bound to — int and prod use different Environments, never
# the same key). Otherwise the server runs in its explicit agents-off mode. The
# runtime SA needs its own secretAccessor binding on the secret (std-9 s-4).
# MINDSET_LEGACY_MODES (comma-separated modes kept on the legacy engine) is the per-env
# rollback lever: it rides --update-env-vars below in set-vs-unset form, OUTSIDE this
# all-or-nothing block — it is meaningful only while legacy exists, and an empty value
# clears a previous rollback (the flag merges, so dropping the key would not).
# Any failure of the describe below reads as absent; safe only while no remove step exists
# (see the spec-641 NOTE above the optional-secret checks).
MINDSET_ENV_VARS=""
if [ -n "${MINDSET_ENV:-}" ] && gcloud secrets describe mindset-org-api-key --project "${GCP_PROJECT}" >/dev/null 2>&1; then
  SECRETS_WIRING+=",MINDSET_ORG_API_KEY=mindset-org-api-key:latest"
  MINDSET_ENV_VARS="|MINDSET_HOST=${MINDSET_HOST:-eu.mindset.ai}|MINDSET_ORG=${MINDSET_ORG:-memex-ai}|MINDSET_ENV=${MINDSET_ENV}"
  echo "  ✓ in-app agents: Mindset ${MINDSET_HOST:-eu.mindset.ai}/${MINDSET_ORG:-memex-ai}/${MINDSET_ENV}"
else
  echo "  ⚠ in-app agents OFF: set MINDSET_ENV and create the mindset-org-api-key secret to enable (spec-585)"
fi
if [ "$HAS_MIXPANEL" = "1" ]; then
  SECRETS_WIRING+=",MIXPANEL_TOKEN=memex-mixpanel-token:latest"
fi
# spec-692 t-3: the two Outcome secrets together or not at all. Both services get the same
# SECRETS_WIRING, and OUTCOME_EVENTS_URL rides both --update-env-vars lists in set-vs-unset form.
# spec-692 t-4: OUTCOME_PAGE_MEMEXES (the hidden Outcome page's allow-list, deploy-config.sh)
# rides both lists the same way: unset is not sent, so the page stays closed by default.
# The server sends only when all three are present.
if [ "${HAS_OUTCOME_EVENTS:-0}" = "1" ]; then
  SECRETS_WIRING+=",OUTCOME_EVENTS_SENDING_KEY=memex-outcome-events-sending-key:latest,OUTCOME_EVENTS_SUBJECT_HASH_KEY=memex-outcome-subject-hash-key:latest"
fi
if [ "$HAS_STRIPE" = "1" ]; then
  SECRETS_WIRING+=",STRIPE_SECRET_KEY=memex-stripe-secret-key:latest,STRIPE_WEBHOOK_SECRET=memex-stripe-webhook-secret:latest"
fi
if [ "$HAS_GOOGLE_ADS_CONVERSIONS" = "1" ]; then
  SECRETS_WIRING+=",GOOGLE_ADS_CLIENT_ID=google-ads-client-id:latest,GOOGLE_ADS_CLIENT_SECRET=google-ads-client-secret:latest,GOOGLE_ADS_REFRESH_TOKEN=google-ads-refresh-token:latest,GOOGLE_ADS_DEVELOPER_TOKEN=google-ads-developer-token:latest,GOOGLE_ADS_CUSTOMER_ID=google-ads-customer-id:latest,GOOGLE_ADS_CONVERSION_ACTION_ID=google-ads-conversion-action-id:latest"
fi
if [ "$HAS_LINKEDIN_CONVERSIONS" = "1" ]; then
  SECRETS_WIRING+=",LINKEDIN_ACCESS_TOKEN=linkedin-access-token:latest,LINKEDIN_AD_ACCOUNT_ID=linkedin-ad-account-id:latest,LINKEDIN_CONVERSION_ID=linkedin-conversion-id:latest"
fi

# spec-21: --update-secrets is a MERGE, not a replace — so a conversion group's
# secret env-refs LINGER on the live service after the group is disabled (e.g. a
# secret loses its ENABLED `latest` version). The next deploy then FAILS creating
# the revision, because Cloud Run re-validates the stale `:latest` ref that
# --update-secrets never removed — the linkedin-ad-account-id / linkedin-conversion-id
# prod incident: the guard above correctly stopped ADDING them, but the old refs
# stayed wired on memex-api. So for every DISABLED group, explicitly REMOVE its keys.
# gcloud applies --remove-secrets BEFORE --update-secrets, and an enabled group is
# never in this list, so the two never fight; removing an absent key is a no-op.
REMOVE_CONVERSION_SECRETS=""
if [ "$HAS_GOOGLE_ADS_CONVERSIONS" != "1" ]; then
  REMOVE_CONVERSION_SECRETS+=",GOOGLE_ADS_CLIENT_ID,GOOGLE_ADS_CLIENT_SECRET,GOOGLE_ADS_REFRESH_TOKEN,GOOGLE_ADS_DEVELOPER_TOKEN,GOOGLE_ADS_CUSTOMER_ID,GOOGLE_ADS_CONVERSION_ACTION_ID"
fi
if [ "$HAS_LINKEDIN_CONVERSIONS" != "1" ]; then
  REMOVE_CONVERSION_SECRETS+=",LINKEDIN_ACCESS_TOKEN,LINKEDIN_AD_ACCOUNT_ID,LINKEDIN_CONVERSION_ID"
fi
# spec-38 dec-1: OpenAI conversions are gone from the server, so always unbind any
# OpenAI pixel secret refs a past deploy left wired (same stale-ref hazard as above).
REMOVE_CONVERSION_SECRETS+=",OPENAI_PIXEL_ID,OPENAI_PIXEL_API_KEY"
REMOVE_CONVERSION_SECRETS="${REMOVE_CONVERSION_SECRETS#,}"  # strip leading comma

# Optional per-env values (SIGNUP_DOMAIN_ALLOWLIST and the rest) are appended to
# --update-env-vars ONLY when set (see deploy-config.sh): ${VAR+...} expands to the entry
# when set (including an explicit empty value) and to nothing when unset. An unset value
# is therefore OMITTED, so the Cloud Run --update-env-vars MERGE leaves the live setting
# intact rather than blanking it (spec-168 dec-4). The ${var+...} form is safe under `set -u`.
# Resource/scaling flags are re-asserted every deploy: gcloud reverts anything a deploy
# doesn't restate, so a console-set value silently disappears on the next deploy (std-26 §6
# cl-136, spec-489). --concurrency/--cpu-boost restate the current live values so they
# survive. --memory and NODE_OPTIONS (the V8 heap ceiling) are a DECLARED PAIR per service
# (spec-676 dec-5): API_MEMORY / API_HEAP_MB here, INGEST_MEMORY / INGEST_HEAP_MB in Step 4a,
# both from scripts/deploy-config.sh and checked against each other by the heap-declaration
# pre-flight. NODE_OPTIONS is ALWAYS sent, never omitted-when-unset like the optional keys:
# --update-env-vars merges, so a deploy that restated only --memory would keep whatever heap
# ceiling the live service already carried, under a container it no longer fits. --min-instances/--max-instances are ENV-KEYED per-env (spec-518): MIN_INSTANCES /
# MAX_INSTANCES come from the memex-<env>-deploy-env secret and default to 0/3 (today's
# behaviour) when unset, so prod and int can differ and the live scaling can't drift from
# config. Budget invariant (spec-518 t-7) — now ASSERTED, in Steps 3b and 4b, not merely stated
# here. The single-term form this comment used to carry (MAX_INSTANCES × (DB_POOL_MAX + 1) < ~47)
# was not wrong, it was a sum with terms missing, and it was green throughout BOTH of this Spec's
# incidents:
#     Σ over every Cloud Run service on this Cloud SQL instance of
#       2 × MAX_INSTANCES × (DB_POOL_MAX + 1 relay LISTEN)   +   admin reserve
#     ≤ max_connections − superuser_reserved − reserved      (read from Postgres, not from gcloud)
# The 2× is the cutover: a draining revision holds its pool while serving nothing, so a deploy is
# the one moment the budget must hold twice over — and the only moment anyone changes the config.
# Prod today: 2×8×(4+1)=80 + backstage 2×3×(10+1)=66 + admin 5 = 151 against 197 usable (dec-2
# raised max_connections 50 → 200 on 2026-08-12; the old ~47 is what the 2026-08-03 FATAL and the
# 2026-08-11 outage were measured against). DB_POOL_MAX is the per-env pool cap (prod=4 under
# maxScale 8; spec-489/spec-518/spec-332); omitted when unset.
# DB_CONNECTIONS_PER_INSTANCE: derived above Step 3b (spec-525 t-15), so the pre-flight budgets it.

# The admission gate's knobs (spec-525 t-6, reworked by spec-665 dec-4): MEMEX_EMISSION_GATE_MODE
# (shadow|enforcing — default shadow, the SAFE one, so a wiring mistake under-protects) and
# MEMEX_INGEST_BACKLOG_MARK (the per-Memex pending-row high-water mark). Both optional; unset
# means the code default. Guarded by spec-525-gate-knobs.regression.test.ts so a dropped entry
# fails CI, not production.
#
# --remove-env-vars DATABASE_URL (operations spec-40 t-23) converts the old PLAIN DATABASE_URL
# into the secret reference wired in SECRETS_WIRING. gcloud refuses to give an existing plain
# variable a secret source ("Cannot update environment variable [DATABASE_URL] to the given
# type because it has already been set with a different type"), so the plain one must be
# removed in the same call. gcloud applies the env-var changes (removals first) before the
# secret changes, and --update-env-vars and --remove-env-vars are allowed together. Once the
# service carries the secret reference the removal is a no-op: it only ever matches a plain
# value, never a secret-sourced one. Kept permanently so a service that somehow regains a
# plain DATABASE_URL is converted back on the next deploy.
gcloud run deploy "${SERVICE}" \
  --image "${IMAGE}" \
  --platform managed \
  --region "${REGION}" \
  --project "${GCP_PROJECT}" \
  ${SERVICE_ACCOUNT:+--service-account=${SERVICE_ACCOUNT}} \
  --allow-unauthenticated \
  --port 8080 \
  --memory "${API_MEMORY}" \
  --min-instances "${MIN_INSTANCES:-0}" \
  --max-instances "${MAX_INSTANCES:-3}" \
  --concurrency 80 \
  --cpu-boost \
  --add-cloudsql-instances "${CLOUD_SQL_INSTANCE_CONN}" \
  --update-env-vars "^|^NODE_ENV=production|MEMEX_DEPLOY_ENV=${ENV}|CLOUD_SQL_SOCKET=/cloudsql/${CLOUD_SQL_INSTANCE_CONN}|GOOGLE_CLIENT_ID=${GOOGLE_CLIENT_ID}|EMAIL_FROM=${EMAIL_FROM}|APP_BASE_URL=${APP_BASE_URL}|OAUTH_ENABLED=1|MEMEX_RLS_GUARD_THROW=1|SLACK_CLIENT_ID=${SLACK_CLIENT_ID}|SLACK_OAUTH_REDIRECT_URI=${API_BASE_URL}/api/auth/slack/callback|KMS_KEY_NAME=projects/${GCP_PROJECT}/locations/${REGION}/keyRings/memex/cryptoKeys/slack-tokens${DB_POOL_MAX+|DB_POOL_MAX=${DB_POOL_MAX}}|DB_CONNECTIONS_PER_INSTANCE=${MEMEX_DECLARED_CONNECTIONS}|MEMEX_INGEST_WORKER=0|NODE_OPTIONS=--max-old-space-size=${API_HEAP_MB}${SIGNUP_DOMAIN_ALLOWLIST+|SIGNUP_DOMAIN_ALLOWLIST=${SIGNUP_DOMAIN_ALLOWLIST}}${STRIPE_PREMIUM_MONTHLY_PRICE_ID+|STRIPE_PREMIUM_MONTHLY_PRICE_ID=${STRIPE_PREMIUM_MONTHLY_PRICE_ID}}${STRIPE_PREMIUM_ANNUAL_PRICE_ID+|STRIPE_PREMIUM_ANNUAL_PRICE_ID=${STRIPE_PREMIUM_ANNUAL_PRICE_ID}}${STRIPE_ENTERPRISE_MONTHLY_PRICE_ID+|STRIPE_ENTERPRISE_MONTHLY_PRICE_ID=${STRIPE_ENTERPRISE_MONTHLY_PRICE_ID}}${STRIPE_ENTERPRISE_ANNUAL_PRICE_ID+|STRIPE_ENTERPRISE_ANNUAL_PRICE_ID=${STRIPE_ENTERPRISE_ANNUAL_PRICE_ID}}${OTEL_EXPORTER_OTLP_ENDPOINT+|OTEL_EXPORTER_OTLP_ENDPOINT=${OTEL_EXPORTER_OTLP_ENDPOINT}}${MEMEX_OTEL_EXPORT_INTERVAL_MS+|MEMEX_OTEL_EXPORT_INTERVAL_MS=${MEMEX_OTEL_EXPORT_INTERVAL_MS}}${EMAIL_ACTIVATION_FROM+|EMAIL_ACTIVATION_FROM=${EMAIL_ACTIVATION_FROM}}${EMAIL_ACTIVATION_REPLY_TO+|EMAIL_ACTIVATION_REPLY_TO=${EMAIL_ACTIVATION_REPLY_TO}}${EMAIL_SENDER_NAME+|EMAIL_SENDER_NAME=${EMAIL_SENDER_NAME}}${ACTIVATION_EMAILS_ENABLED+|ACTIVATION_EMAILS_ENABLED=${ACTIVATION_EMAILS_ENABLED}}${ACTIVATION_CONNECT_GO_LIVE+|ACTIVATION_CONNECT_GO_LIVE=${ACTIVATION_CONNECT_GO_LIVE}}${COST_PANEL_MEMEXES+|COST_PANEL_MEMEXES=${COST_PANEL_MEMEXES}}${STORAGE_PROVIDER+|STORAGE_PROVIDER=${STORAGE_PROVIDER}}${STORAGE_GCS_BUCKET+|STORAGE_GCS_BUCKET=${STORAGE_GCS_BUCKET}}${MEMEX_EMISSION_GATE_MODE+|MEMEX_EMISSION_GATE_MODE=${MEMEX_EMISSION_GATE_MODE}}${MEMEX_INGEST_BACKLOG_MARK+|MEMEX_INGEST_BACKLOG_MARK=${MEMEX_INGEST_BACKLOG_MARK}}${MINDSET_ENV_VARS}${OUTCOME_EVENTS_URL+|OUTCOME_EVENTS_URL=${OUTCOME_EVENTS_URL}}${OUTCOME_PAGE_MEMEXES+|OUTCOME_PAGE_MEMEXES=${OUTCOME_PAGE_MEMEXES}}${MINDSET_LEGACY_MODES+|MINDSET_LEGACY_MODES=${MINDSET_LEGACY_MODES}}" \
  --remove-env-vars DATABASE_URL \
  --update-secrets "${SECRETS_WIRING}" \
  ${REMOVE_CONVERSION_SECRETS:+--remove-secrets="${REMOVE_CONVERSION_SECRETS}"}

# ── Step 4a: deploy memex-ingest from the SAME image (spec-665 t-4, dec-2) ──
# A second Cloud Run service, sent /api/test-events and /api/test-events/* by the load balancer
# (scripts/provision-ingest-route.sh, run once per env), so a CI upload burst can only exhaust
# ingest's own instances and connections — never the pool that serves pages, /mcp and streams.
#
# What differs from memex-api, and why — everything else is deliberately identical (same image,
# secrets, runtime service account, Cloud SQL attachment and runtime env), so ingest can never
# behave differently for a reason nobody wrote down. ingest-service.spec-665.regression.test.ts
# fails CI if the two --update-env-vars lists drift apart outside these keys:
#   --min/--max-instances    INGEST_MIN/MAX_INSTANCES (1/3 on prod): the cap IS the isolation.
#   DB_POOL_MAX              INGEST_DB_POOL_MAX, ALWAYS set (never left to the code default).
#   DB_CONNECTIONS_PER_INSTANCE   its own declaration, pool + 1 relay LISTEN, for the guard.
#   MEMEX_INGEST_WORKER=1    the drain worker runs HERE and nowhere else (memex-api carries =0
#                            explicitly — declared, not defaulted [per std-50]).
#   MEMEX_INGEST_WORKER_CONNECTIONS   the worker's share of the pool (2 of 4 on prod).
#   --no-cpu-throttling      CPU stays allocated between requests: a background worker that
#                            only gets CPU while a request is in flight drains nothing.
#   --memory / NODE_OPTIONS  INGEST_MEMORY / INGEST_HEAP_MB (512Mi / 384): its own declared
#                            pair, smaller than memex-api's 2Gi / 1536 (spec-676 dec-5).
# --cpu-boost and --concurrency are restated like memex-api's (std-26 Gotcha #11).
# --allow-unauthenticated matches memex-api: the external LB's serverless NEG reaches Cloud Run
# as an unauthenticated caller, and the routes do their own (emission-key) auth.
# The secrets wiring and the conversion-secret removals are the SAME variables memex-api used.
echo ""
echo "Deploying ${INGEST_SERVICE} (same image; min ${INGEST_MIN_INSTANCES} / max ${INGEST_MAX_INSTANCES}, pool ${INGEST_DB_POOL_MAX}, worker on)..."
gcloud run deploy "${INGEST_SERVICE}" \
  --image "${IMAGE}" \
  --platform managed \
  --region "${REGION}" \
  --project "${GCP_PROJECT}" \
  ${SERVICE_ACCOUNT:+--service-account=${SERVICE_ACCOUNT}} \
  --allow-unauthenticated \
  --port 8080 \
  --memory "${INGEST_MEMORY}" \
  --min-instances "${INGEST_MIN_INSTANCES}" \
  --max-instances "${INGEST_MAX_INSTANCES}" \
  --concurrency 80 \
  --cpu-boost \
  --no-cpu-throttling \
  --add-cloudsql-instances "${CLOUD_SQL_INSTANCE_CONN}" \
  --update-env-vars "^|^NODE_ENV=production|MEMEX_DEPLOY_ENV=${ENV}|CLOUD_SQL_SOCKET=/cloudsql/${CLOUD_SQL_INSTANCE_CONN}|GOOGLE_CLIENT_ID=${GOOGLE_CLIENT_ID}|EMAIL_FROM=${EMAIL_FROM}|APP_BASE_URL=${APP_BASE_URL}|OAUTH_ENABLED=1|MEMEX_RLS_GUARD_THROW=1|SLACK_CLIENT_ID=${SLACK_CLIENT_ID}|SLACK_OAUTH_REDIRECT_URI=${API_BASE_URL}/api/auth/slack/callback|KMS_KEY_NAME=projects/${GCP_PROJECT}/locations/${REGION}/keyRings/memex/cryptoKeys/slack-tokens|DB_POOL_MAX=${INGEST_DB_POOL_MAX}|DB_CONNECTIONS_PER_INSTANCE=${INGEST_DECLARED_CONNECTIONS}|MEMEX_INGEST_WORKER=1|MEMEX_INGEST_WORKER_CONNECTIONS=${INGEST_WORKER_CONNECTIONS}|NODE_OPTIONS=--max-old-space-size=${INGEST_HEAP_MB}${SIGNUP_DOMAIN_ALLOWLIST+|SIGNUP_DOMAIN_ALLOWLIST=${SIGNUP_DOMAIN_ALLOWLIST}}${STRIPE_PREMIUM_MONTHLY_PRICE_ID+|STRIPE_PREMIUM_MONTHLY_PRICE_ID=${STRIPE_PREMIUM_MONTHLY_PRICE_ID}}${STRIPE_PREMIUM_ANNUAL_PRICE_ID+|STRIPE_PREMIUM_ANNUAL_PRICE_ID=${STRIPE_PREMIUM_ANNUAL_PRICE_ID}}${STRIPE_ENTERPRISE_MONTHLY_PRICE_ID+|STRIPE_ENTERPRISE_MONTHLY_PRICE_ID=${STRIPE_ENTERPRISE_MONTHLY_PRICE_ID}}${STRIPE_ENTERPRISE_ANNUAL_PRICE_ID+|STRIPE_ENTERPRISE_ANNUAL_PRICE_ID=${STRIPE_ENTERPRISE_ANNUAL_PRICE_ID}}${OTEL_EXPORTER_OTLP_ENDPOINT+|OTEL_EXPORTER_OTLP_ENDPOINT=${OTEL_EXPORTER_OTLP_ENDPOINT}}${MEMEX_OTEL_EXPORT_INTERVAL_MS+|MEMEX_OTEL_EXPORT_INTERVAL_MS=${MEMEX_OTEL_EXPORT_INTERVAL_MS}}${EMAIL_ACTIVATION_FROM+|EMAIL_ACTIVATION_FROM=${EMAIL_ACTIVATION_FROM}}${EMAIL_ACTIVATION_REPLY_TO+|EMAIL_ACTIVATION_REPLY_TO=${EMAIL_ACTIVATION_REPLY_TO}}${EMAIL_SENDER_NAME+|EMAIL_SENDER_NAME=${EMAIL_SENDER_NAME}}${ACTIVATION_EMAILS_ENABLED+|ACTIVATION_EMAILS_ENABLED=${ACTIVATION_EMAILS_ENABLED}}${ACTIVATION_CONNECT_GO_LIVE+|ACTIVATION_CONNECT_GO_LIVE=${ACTIVATION_CONNECT_GO_LIVE}}${COST_PANEL_MEMEXES+|COST_PANEL_MEMEXES=${COST_PANEL_MEMEXES}}${STORAGE_PROVIDER+|STORAGE_PROVIDER=${STORAGE_PROVIDER}}${STORAGE_GCS_BUCKET+|STORAGE_GCS_BUCKET=${STORAGE_GCS_BUCKET}}${MEMEX_EMISSION_GATE_MODE+|MEMEX_EMISSION_GATE_MODE=${MEMEX_EMISSION_GATE_MODE}}${MEMEX_INGEST_BACKLOG_MARK+|MEMEX_INGEST_BACKLOG_MARK=${MEMEX_INGEST_BACKLOG_MARK}}${MINDSET_ENV_VARS}${OUTCOME_EVENTS_URL+|OUTCOME_EVENTS_URL=${OUTCOME_EVENTS_URL}}${OUTCOME_PAGE_MEMEXES+|OUTCOME_PAGE_MEMEXES=${OUTCOME_PAGE_MEMEXES}}${MINDSET_LEGACY_MODES+|MINDSET_LEGACY_MODES=${MINDSET_LEGACY_MODES}}" \
  --remove-env-vars DATABASE_URL \
  --update-secrets "${SECRETS_WIRING}" \
  ${REMOVE_CONVERSION_SECRETS:+--remove-secrets="${REMOVE_CONVERSION_SECRETS}"}
# END memex-ingest deploy

# ── Step 4b: assert what the deploy ACTUALLY applied (spec-518 t-7) ──
# Every check that runs before this line reads the SOURCE — this file's flag syntax,
# deploy-config.sh's exports, the budget arithmetic in a regression test. All of them were green
# throughout the 2026-08-03 and 2026-08-11 incidents, because none of them can observe what
# reached the running revision. This one reads the OUTCOME: it resolves the revision traffic is
# actually on (never spec.template, which is intent), compares every value config SET against
# what that revision carries, and re-checks the connection budget on the numbers in force,
# summed over EVERY Cloud Run service attached to this Cloud SQL instance (`backstage` included —
# it carries no pool cap and appeared in no arithmetic until now, spec-518 issue-2).
#
# Deliberately AFTER the cutover: what was applied cannot be known before applying it. So this
# gate is loud, not preventive — on a mismatch, roll back by re-running the deploy workflow
# (workflow_dispatch) against the previous SHA. A mismatch aborts in EVERY environment: a value
# set in config that did not arrive is a plumbing defect with no environmental excuse, and int is
# where it must be caught, since int deploys first.
#
# Placed BEFORE Step 5, so an abort here also skips the post-cutover data backfills. That is
# acceptable and deliberate: 1d/1f are idempotent and resume on the next deploy (spec-417 dec-6),
# and a deploy whose applied configuration is wrong should not go on to do more work.
DB_URL="${DB_URL}" pnpm run deploy:verify-scaling -- --mode=applied
# spec-665 t-4: the same assertion for memex-ingest — its values are always set (deploy-config.sh
# declares them), so they are compared in EVERY environment, and the budget is re-checked with
# both services live. MEMEX_EMIT=false: the deploy-observed ACs above speak for memex-api's run;
# a second emission under the same test identifier would overwrite that verdict.
DB_URL="${DB_URL}" SERVICE="${INGEST_SERVICE}" MIN_INSTANCES="${INGEST_MIN_INSTANCES}" MAX_INSTANCES="${INGEST_MAX_INSTANCES}" DB_POOL_MAX="${INGEST_DB_POOL_MAX}" MEMEX_EMIT=false pnpm run deploy:verify-scaling -- --mode=applied

# ── Step 5: Post-cutover data backfills (spec-417 dec-6) ──────
# The new revision is now serving 100% of traffic. These DATA backfills/generation
# steps (formerly 1c–1f inside the migration step) seed/decorate EXISTING rows and
# are NOT required for the new code to boot — so they run HERE, off the
# old-revision-vs-new-schema window that caused the 2026-06-26 outage (issue-1).
# Each stays bounded (`timeout 600`) + non-gating (`|| echo`) exactly as before, so a
# failure/timeout never aborts the (already-live) deploy and the next deploy resumes
# idempotently. The cloud-sql-proxy from Step 3 is still up; DB_URL is still valid.
# These run before the caller's post-deploy smoke, which only costs the smoke FLAG
# some wall-clock on a heavy first-run backfill — traffic is already live and healthy,
# so there is no downtime. (Moving them after smoke would mean re-plumbing the proxy +
# DB creds in the root deploy.sh; the fully-async form is dec-6 option 1, deferred.)
echo ""
echo "Running post-cutover data backfills (ENV=${ENV})..."

# 1c. REMOVED by spec-474 — the Handhold onboarding demo is deleted. The old auto-backfill
# (spec-178 t-5 / ac-28) seeded the demo into existing Memexes on every deploy; that
# capability, its `db:backfill-handhold` script, and the fixture are all gone. Existing
# demo docs are reconciled once by the operator-run demo→starter sweep
# (`pnpm --filter @memex/server db:sweep-demo-to-starter`), which is deliberately NOT
# wired here — it must be dry-run-rehearsed against a restored snapshot first (spec-474 ac-9).

# 1d. spec-654 dec-3 — add the `design-ux` discipline to every existing facet owner and
# narrow `accessibility` where it still reads the previous default. (Until spec-654 this
# step backfilled default Standards into personal Memexes; that backfill is gone, since
# default Standards are no longer seeded into personal Memexes.) Additive + idempotent: two
# set-based statements that do zero work after the first pass, safe on every deploy in
# BOTH environments. Bounded + non-gating like 1c: `timeout` caps the run and `|| echo`
# swallows a timeout (124) or any error so `set -e` can never abort a live deploy.
echo "  1d. design-ux facet backfill (spec-654)..."
DATABASE_URL="${DB_URL}" timeout 300 pnpm db:backfill-design-ux-facet \
  || echo "  ⚠ design-ux facet backfill timed out or failed (non-gating, exit $?) — deploy continues; next deploy resumes (idempotent)."


# 1f. spec-200 t-3 / ac-8 — generate "What's New" feed entries for Specs newly
# shipped to prod. dec-2: this runs at the daily promotion so the feed tracks
# what's actually live; dec-3: it sources the global memex (mindset-prod/
# memex-building-itself) — on INT, where that memex doesn't exist, the script
# no-ops. dec-1: entries publish straight to the feed (no human approval).
#
# Bounded + non-gating, exactly like 1c/1d/1e — AND specifically hardened against
# the spec-178 t-5 hang: runWhatsNewGeneration skips already-published Specs
# BEFORE any LLM call and caps new entries per run (MAX_PER_RUN), so the daily
# cost is just today's promotions and the first backfill resumes idempotently.
# A missing Anthropic key just means no drafts land (next deploy retries) — it
# never fails the deploy.
#
# The Anthropic key is wired into the Cloud Run SERVICE at step 4 (--set-secrets),
# but that wiring never reaches THIS deploy-phase shell on the CI runner, where
# the generation script actually runs. So fetch it from Secret Manager here, the
# same way scripts/deploy-config.sh sources DB_PASS (`versions access`). Guarded
# with `|| true` so a fetch hiccup can't trip `set -e` and abort the deploy — an
# empty key just yields no drafts, exactly like the missing-key case above. The
# secret's existence is already asserted in the pre-flight block.
ANTHROPIC_API_KEY="$(gcloud secrets versions access latest --secret=anthropic-api-key --project="${GCP_PROJECT}" 2>/dev/null)" || true
echo "  1f. What's New generation (spec-200 t-3 / ac-8)..."
DATABASE_URL="${DB_URL}" ANTHROPIC_API_KEY="${ANTHROPIC_API_KEY}" timeout 600 pnpm db:generate-whats-new \
  || echo "  ⚠ What's New generation timed out or failed (non-gating, exit $?) — deploy continues; next deploy resumes (idempotent)."

# Tear down the cloud-sql-proxy started in Step 3 (kept alive across the cutover).
kill $PROXY_PID 2>/dev/null
wait $PROXY_PID 2>/dev/null || true

echo "Post-cutover data backfills complete."

# ── spec-665 t-4: memex-ingest is up (std-17 — checked on every deploy) ──
# Not a curl of its run.app URL: hostGuard (middleware/memex-resolver.ts, std-2) 404s every host
# but the apex ones, so the service's own URL can never answer /api/health, and the LB sends
# /api/health to memex-api. What CAN be read here is Cloud Run's own verdict: the newest revision
# it created is the one it reports READY (a revision that fails its startup probe never becomes
# ready). Step 4b's applied check proved traffic is on it. That the LB actually routes
# /api/test-events/* to it is the smoke suite's job (ingest-route.smoke.test.ts).
INGEST_REVISIONS=$(gcloud run services describe "${INGEST_SERVICE}" --region "${REGION}" --project "${GCP_PROJECT}" --format='value(status.latestCreatedRevisionName,status.latestReadyRevisionName)')
read -r INGEST_CREATED INGEST_READY <<<"${INGEST_REVISIONS}"
if [ -z "${INGEST_READY:-}" ] || [ "${INGEST_CREATED:-}" != "${INGEST_READY}" ]; then
  echo "ERROR: ${INGEST_SERVICE}'s newest revision (${INGEST_CREATED:-none}) is not its ready one (${INGEST_READY:-none}) — test-event ingest is not serving what was just deployed. Roll back (workflow_dispatch the previous SHA)." >&2
  exit 1
fi
echo "  ✓ ${INGEST_SERVICE} ready on ${INGEST_READY}"

# ── Done ──────────────────────────────────────────────────────
URL=$(gcloud run services describe "${SERVICE}" --region "${REGION}" --project "${GCP_PROJECT}" --format='value(status.url)')
echo ""
echo "Deployed to: $URL"
echo "Health check: $URL/api/health"
echo "MCP endpoint: $URL/mcp"
echo "Public host:  ${API_BASE_URL} (when DNS / domain mapping lands — see b-9 t-5)"
