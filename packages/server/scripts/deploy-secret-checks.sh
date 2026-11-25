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

  if [ "${#absent[@]}" -gt 0 ]; then
    local a
    for a in "${absent[@]}"; do
      echo "    · ${a}"
    done
    return 1
  fi
  return 0
}
