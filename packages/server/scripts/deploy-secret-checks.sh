# shellcheck shell=bash
# Sourced by packages/server/deploy.sh (never executed directly).
#
# spec-641: deploy-time checks for OPTIONAL secret groups (the spec-21 Google Ads and
# LinkedIn conversion groups) read secret METADATA, never the value, and FAIL CLOSED.
#
# Why metadata: the deploy never uses these values. The Cloud Run runtime service
# account reads them at startup. Reading the value needed secretmanager.versions.access
# on every deployer for secrets it does not consume; `versions describe` needs only
# secretmanager.versions.get (roles/secretmanager.viewer, or the custom memexOperate
# role). Adding a secret must never require widening deployer access.
#
# Why fail closed: the old check read ANY failure as "absent". A deployer without value
# access (the memex-prod-deploy-server PAM entitlement) therefore disabled the group,
# and deploy.sh's --remove-secrets then stripped its env vars from the live service:
# a green deploy that silently turned Google Ads conversions off. Now only an
# unambiguous answer counts as absent:
#
#   versions describe latest succeeds, state ENABLED        -> present
#   succeeds, state DISABLED or DESTROYED                   -> absent  (Cloud Run could
#                                                              not resolve :latest either)
#   succeeds with no state, any other state, or more than
#   one line of output                                      -> ABORT the deploy
#   fails with NOT_FOUND for this secret                    -> absent  (missing secret, or
#                                                              an empty container: the
#                                                              spec-21 half-provisioned case)
#   fails with PERMISSION_DENIED, or anything else          -> ABORT the deploy
#
# Secret Manager answers a caller without versions.get with PERMISSION_DENIED even for a
# secret that does not exist ("or it may not exist"), so such a caller cannot tell absent
# from present. Refusing to guess is the point.

# secret_version_status <secret>
#   Prints one line on stdout and always returns 0:
#     present
#     absent <reason>
#     error <gcloud error text>
#   Reads ${GCP_PROJECT}. stdout (the state) and stderr (errors, warnings) are captured
#   separately so a gcloud WARNING can never be mistaken for a state.
secret_version_status() {
  local secret="$1" state err_file err rc
  err_file="$(mktemp "${TMPDIR:-/tmp}/secret-check.XXXXXX")" || {
    echo "error could not create a temp file for the gcloud error output"
    return 0
  }
  if state="$(gcloud secrets versions describe latest --secret="${secret}" \
      --project "${GCP_PROJECT}" --format='value(state)' 2>"${err_file}")"; then
    rc=0
  else
    rc=$?
  fi
  err="$(tr '\n' ' ' <"${err_file}")"
  rm -f "${err_file}"
  # Trim leading/trailing whitespace ONLY. Inner newlines are kept, so a second line on
  # stdout can never collapse into a matching token (review MEDIUM-1).
  state="${state#"${state%%[![:space:]]*}"}"
  state="${state%"${state##*[![:space:]]}"}"

  if [ "${rc}" -eq 0 ]; then
    # Only the documented states are answers; anything else is not "absent".
    case "${state}" in
      ENABLED) echo "present" ;;
      DISABLED | DESTROYED) echo "absent latest version is ${state}" ;;
      "") echo "error gcloud returned no state for the latest version ${err}" ;;
      *) echo "error unexpected state '$(printf '%s' "${state}" | tr '\n' ' ')' for the latest version" ;;
    esac
    return 0
  fi
  # PERMISSION_DENIED first: it must never be read as absent, whatever else the text says.
  case "${err}" in
    *PERMISSION_DENIED*) echo "error ${err}" ;;
    *NOT_FOUND*"secrets/${secret}]"*) echo "absent not found, or no versions" ;;
    *) echo "error ${err:-gcloud exited ${rc} with no error output}" ;;
  esac
  return 0
}

# secret_group_enabled <label> <secret>...
#   Returns 0 when every secret is present, 1 when at least one is absent and none is
#   ambiguous. Checks EVERY member (no short-circuit) so one run names every secret the
#   caller cannot see. On any ambiguous result it prints an error naming each secret and
#   the permission needed, then EXITS the calling shell with status 1. deploy.sh calls
#   this in its pre-flight block, before the image build, migrations and the Cloud Run
#   cutover, so an abort changes nothing on the live service.
secret_group_enabled() {
  local label="$1" secret result
  shift
  local -a absent=() errors=()
  for secret in "$@"; do
    result="$(secret_version_status "${secret}")"
    case "${result}" in
      present) ;;
      absent*) absent+=("${secret}: ${result#absent }") ;;
      *) errors+=("${secret}: ${result#error }") ;;
    esac
  done

  if [ "${#errors[@]}" -gt 0 ]; then
    {
      echo ""
      echo "ERROR: cannot tell whether the ${label} secrets exist in project '${GCP_PROJECT}' (spec-641)."
      echo "The deploy stops here, before any build, migration or Cloud Run change, rather than"
      echo "guess 'absent' and strip the ${label} env vars from the live service."
      local e
      for e in "${errors[@]}"; do
        echo "  - ${e}"
      done
      echo "The deploying identity needs secretmanager.versions.get on each secret above"
      echo "(roles/secretmanager.viewer on the secret or project). It does NOT need value access."
    } >&2
    exit 1
  fi

  SECRET_GROUP_ABSENT=""
  if [ "${#absent[@]}" -gt 0 ]; then
    local a
    for a in "${absent[@]}"; do
      echo "    · ${a}"
      SECRET_GROUP_ABSENT+="${a}"$'\n'
    done
    return 1
  fi
  return 0
}

# ── dec-4: never silently strip a conversion group that is LIVE on the service ──────────
#
# secret_group_enabled stops a permission problem from disabling a group. A GENUINE
# absence (a google-ads-* secret deleted, or its latest version disabled or destroyed) is
# still reported as absent, and deploy.sh then removes the group's env vars from the live
# service with --remove-secrets. For a group that is live today that is a green deploy that
# turns the integration off. So before a group is stripped, read the live service: if it
# carries any of the group's env vars, abort unless the operator has said, explicitly, to
# disable it (ALLOW_DISABLE_<GROUP>=1).

# load_live_service_env
#   Reads the live Cloud Run service once (read-only; needs run.services.get) and sets
#   LIVE_SERVICE_ENV_NAMES (newline-separated env var names on the service template) and
#   LIVE_SERVICE_STATE (present | not-deployed). A first deploy, where gcloud reports
#   "Cannot find service [<name>]", has no live env. ANY other failure, including
#   PERMISSION_DENIED or output that is not the expected JSON, EXITS with status 1: an
#   unreadable service is never taken to mean "no live refs".
#   Reads ${SERVICE}, ${REGION}, ${GCP_PROJECT}.
load_live_service_env() {
  [ "${LIVE_SERVICE_ENV_LOADED:-0}" = "1" ] && return 0
  local out err_file err rc names
  err_file="$(mktemp "${TMPDIR:-/tmp}/service-check.XXXXXX")" || {
    _live_service_abort "could not create a temp file for the gcloud error output"
  }
  if out="$(gcloud run services describe "${SERVICE}" --region "${REGION}" \
      --project "${GCP_PROJECT}" --format=json 2>"${err_file}")"; then
    rc=0
  else
    rc=$?
  fi
  err="$(tr '\n' ' ' <"${err_file}")"
  rm -f "${err_file}"

  if [ "${rc}" -ne 0 ]; then
    case "${err}" in
      *PERMISSION_DENIED*) _live_service_abort "${err}" ;;
      *"Cannot find service [${SERVICE}]"*)
        LIVE_SERVICE_ENV_NAMES=""
        LIVE_SERVICE_STATE="not-deployed"
        LIVE_SERVICE_ENV_LOADED=1
        return 0
        ;;
      *) _live_service_abort "${err:-gcloud exited ${rc} with no error output}" ;;
    esac
  fi

  # Node is already a deploy prerequisite (pnpm). The template must have a containers
  # array; anything else is not the shape we know how to read, so it is an error.
  if ! names="$(printf '%s' "${out}" | node -e '
    let s = "";
    process.stdin.on("data", (c) => (s += c));
    process.stdin.on("end", () => {
      const d = JSON.parse(s);
      const cs = d?.spec?.template?.spec?.containers;
      if (!Array.isArray(cs)) throw new Error("no spec.template.spec.containers in the service JSON");
      for (const c of cs) for (const e of c.env ?? []) if (e && e.name) console.log(e.name);
    });
  ' 2>&1)"; then
    _live_service_abort "could not read the env vars from the service JSON: ${names}"
  fi
  LIVE_SERVICE_ENV_NAMES="${names}"
  LIVE_SERVICE_STATE="present"
  LIVE_SERVICE_ENV_LOADED=1
}

_live_service_abort() {
  {
    echo ""
    echo "ERROR: cannot read the live Cloud Run service '${SERVICE}' (project '${GCP_PROJECT}', region '${REGION}') (spec-641 dec-4)."
    echo "A conversion group came back absent, and the deploy must know whether it is live before"
    echo "removing it. It stops here, before any build, migration or Cloud Run change."
    echo "  - $1"
    echo "The deploying identity needs run.services.get on the service (roles/run.viewer or above)."
  } >&2
  exit 1
}

# guard_live_conversion_group <label> <override-var> <env-var>...
#   Call for a group that secret_group_enabled has just resolved ABSENT (it reads
#   SECRET_GROUP_ABSENT for the reasons). Returns 0 when the group may be removed: none of
#   its env vars is live on the service, or the override variable is set to exactly 1.
#   Otherwise prints which secrets came back absent and why, which env vars are live, and
#   how to override, then EXITS with status 1.
guard_live_conversion_group() {
  local label="$1" override="$2" v
  shift 2
  load_live_service_env
  local -a live=()
  for v in "$@"; do
    if printf '%s\n' "${LIVE_SERVICE_ENV_NAMES}" | grep -qxF "${v}"; then
      live+=("${v}")
    fi
  done
  [ "${#live[@]}" -eq 0 ] && return 0

  if [ "${!override:-}" = "1" ]; then
    echo "  ⚠ ${override}=1: ${label} is live on ${SERVICE} but its secrets are absent; removing ${live[*]} as instructed (spec-641 dec-4)"
    return 0
  fi

  {
    echo ""
    echo "ERROR: the ${label} group is LIVE on '${SERVICE}' but its secrets came back absent (spec-641 dec-4)."
    echo "Deploying would remove it from the live service. The deploy stops here, before any build,"
    echo "migration or Cloud Run change."
    echo "Absent secrets:"
    printf '%s' "${SECRET_GROUP_ABSENT:-}" | sed '/^$/d; s/^/  - /'
    echo "Live env vars that would be removed: ${live[*]}"
    echo "Fix the secret (add an ENABLED version), or, to disable ${label} deliberately, re-run with"
    echo "${override}=1 in the deploy environment (for a CI deploy, add the line ${override}=1 to the"
    echo "memex-<env>-deploy-env secret, deploy, then remove it)."
  } >&2
  exit 1
}
