// spec-641 — deploy-time conversion-secret checks read METADATA, not values, and
// FAIL CLOSED on anything that is not a clear "absent".
//
// The bug this guards: packages/server/deploy.sh decided whether to wire the Google
// Ads / LinkedIn conversion groups by READING each secret's value. Any failure —
// including PERMISSION_DENIED for a least-privilege deployer — was read as "absent",
// the group was disabled, and `--remove-secrets` stripped its env vars from the live
// service. Green deploy, Google Ads conversions silently off.
//
// The fix (dec-1 + dec-2): `gcloud secrets versions describe latest` (needs only
// secretmanager.versions.get), ENABLED = present; NOT_FOUND or a non-ENABLED latest
// version = absent (the spec-21 empty-container protection is kept); PERMISSION_DENIED
// or any other error aborts the deploy in pre-flight, before anything changes.
//
// Same harness style as deploy-config-secret-fetch.regression.test.ts: REAL shell
// code under `set -euo pipefail`, a FAKE `gcloud` on PATH standing in for Secret
// Manager, no cloud access. Three layers:
//   1. the helper (scripts/deploy-secret-checks.sh) per outcome,
//   2. the REAL deploy.sh run up to its first build step (fake pnpm stops it there),
//   3. static guards on deploy.sh / setup-github-deployer.sh bytes.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, chmodSync, rmSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-641";
const PKG_DIR = join(__dirname, "..", "..");
const REPO_ROOT = join(PKG_DIR, "..", "..");
const HELPER = join(PKG_DIR, "scripts", "deploy-secret-checks.sh");
const DEPLOY_SH = join(PKG_DIR, "deploy.sh");
const SETUP_DEPLOYER = join(REPO_ROOT, "scripts", "setup-github-deployer.sh");

const GOOGLE_ADS = [
  "google-ads-client-id",
  "google-ads-client-secret",
  "google-ads-refresh-token",
  "google-ads-developer-token",
  "google-ads-customer-id",
  "google-ads-conversion-action-id",
];
const LINKEDIN = ["linkedin-access-token", "linkedin-ad-account-id", "linkedin-conversion-id"];
const CONVERSION_SECRETS = [...GOOGLE_ADS, ...LINKEDIN];

let TMP: string;
let FAKE_BIN: string;
let GCLOUD_LOG: string;
let PNPM_LOG: string;

// Per-secret behaviour is chosen by FAKE_SECRET_<NAME> (dashes → underscores,
// upper-cased); unset = "enabled". Error text mirrors real gcloud output (the
// NOT_FOUND line was captured live from Secret Manager on 2026-11-25).
//   enabled      describe → ENABLED; access → a value
//   enabled_warn describe → ENABLED on stdout plus a WARNING on stderr
//   metaonly     describe → ENABLED; access → PERMISSION_DENIED (a deployer with
//                metadata access but no value access: memex-prod-deploy-server)
//   disabled / destroyed   describe → that state; access → FAILED_PRECONDITION
//   notfound     NOT_FOUND (missing secret, or an empty container)
//   denied       PERMISSION_DENIED on describe AND access
//   unavailable  a non-NOT_FOUND, non-permission failure (auth refresh error)
//   blank        describe exits 0 with no state
//   unspecified / lowercase   exits 0 with a state that is neither ENABLED nor a
//                known absent state (STATE_UNSPECIFIED, "enabled")
//   multiline    exits 0 with two lines on stdout ("ENABLED" twice)
//   notfound_other   NOT_FOUND that is not about this secret (a missing project)
//   denied_notfound  stderr carries BOTH PERMISSION_DENIED and a NOT_FOUND for this
//                secret: guards the classification order
const FAKE_GCLOUD = `#!/bin/bash
echo "gcloud $*" >> "\${FAKE_GCLOUD_LOG}"
secret=""
for a in "$@"; do
  case "$a" in --secret=*) secret="\${a#--secret=}" ;; esac
done
key="FAKE_SECRET_$(printf '%s' "$secret" | tr 'a-z-' 'A-Z_')"
mode="\${!key:-enabled}"
notfound() { echo "ERROR: (gcloud.secrets.versions.$1) NOT_FOUND: Secret [projects/123456789/secrets/$secret] not found or has no versions. This command is authenticated as deployer@example.com which is the active account specified by the [core/account] property." >&2; exit 1; }
denied()   { echo "ERROR: (gcloud.secrets.versions.$1) PERMISSION_DENIED: Permission 'secretmanager.versions.$2' denied for resource 'projects/fake-int-project/secrets/$secret/versions/latest' (or it may not exist). This command is authenticated as deployer@example.com which is the active account specified by the [core/account] property." >&2; exit 1; }

if [[ "$1 $2 $3" == "secrets versions access" && "$secret" == "memex-int-deploy-env" ]]; then
  cat <<'BODY'
GCP_PROJECT="fake-int-project"
REGION="us-fake1"
CLOUD_SQL_INSTANCE_NAME="fake-sql"
DB_NAME="memex"
DB_USER="postgres"
DB_PASS="fake-db-pass"
SERVICE="memex-api"
STATIC_BUCKET="gs://fake-static-bucket"
URL_MAP_NAME="fake-lb"
PUBLIC_HOST="fake.example.com"
API_PUBLIC_HOST="fake.example.com"
GOOGLE_CLIENT_ID="fake-client-id.apps.googleusercontent.com"
EMAIL_FROM="Fake <support@example.com>"
SLACK_CLIENT_ID="fake-slack-id"
MEMEX_OWN_NAMESPACE="fake-ns"
BODY
  exit 0
fi

if [[ "$1 $2 $3" == "secrets versions describe" ]]; then
  case "$mode" in
    enabled|metaonly) echo "ENABLED" ;;
    enabled_warn) echo "WARNING: a newer gcloud is available (fake)" >&2; echo "ENABLED" ;;
    disabled)  echo "DISABLED" ;;
    destroyed) echo "DESTROYED" ;;
    notfound)  notfound describe ;;
    denied)    denied describe get ;;
    unavailable) echo "ERROR: (gcloud.secrets.versions.describe) There was a problem refreshing your current auth tokens: connection reset (fake)" >&2; exit 1 ;;
    blank) ;;
    unspecified) echo "STATE_UNSPECIFIED" ;;
    lowercase) echo "enabled" ;;
    multiline) printf 'ENABLED\\nENABLED\\n' ;;
    notfound_other) echo "ERROR: (gcloud.secrets.versions.describe) NOT_FOUND: Project [projects/no-such-project] not found (fake)" >&2; exit 1 ;;
    denied_notfound) echo "ERROR: (gcloud.secrets.versions.describe) PERMISSION_DENIED: Permission 'secretmanager.versions.get' denied (fake). NOT_FOUND: Secret [projects/123456789/secrets/$secret] not found or has no versions." >&2; exit 1 ;;
  esac
  exit 0
fi

if [[ "$1 $2 $3" == "secrets versions access" ]]; then
  case "$mode" in
    enabled|enabled_warn) echo "fake-secret-value" ;;
    metaonly|denied) denied access access ;;
    disabled|destroyed) echo "ERROR: (gcloud.secrets.versions.access) FAILED_PRECONDITION: Secret Version is in $mode state." >&2; exit 1 ;;
    notfound) notfound access ;;
    *) exit 1 ;;
  esac
  exit 0
fi

# dec-4 live-service guard: \`gcloud run services describe\`, chosen by FAKE_RUN_SERVICE.
#   none (default) the live service carries no conversion env vars
#   google_ads / linkedin   it carries that group's secret refs
#   notfound       first deploy: gcloud's real "Cannot find service [<name>]" text
#   denied         PERMISSION_DENIED on run.services.get
#   badjson        exits 0 with output that is not JSON
if [[ "$1 $2 $3" == "run services describe" ]]; then
  ref() { printf '{"name":"%s","valueFrom":{"secretKeyRef":{"key":"latest","name":"x"}}}' "$1"; }
  case "\${FAKE_RUN_SERVICE:-none}" in
    none) extra="" ;;
    google_ads) extra=",$(ref GOOGLE_ADS_CLIENT_ID),$(ref GOOGLE_ADS_CLIENT_SECRET),$(ref GOOGLE_ADS_REFRESH_TOKEN),$(ref GOOGLE_ADS_DEVELOPER_TOKEN),$(ref GOOGLE_ADS_CUSTOMER_ID),$(ref GOOGLE_ADS_CONVERSION_ACTION_ID)" ;;
    linkedin) extra=",$(ref LINKEDIN_ACCESS_TOKEN),$(ref LINKEDIN_AD_ACCOUNT_ID),$(ref LINKEDIN_CONVERSION_ID)" ;;
    notfound) echo "ERROR: (gcloud.run.services.describe) Cannot find service [memex-api]" >&2; exit 1 ;;
    denied) echo "ERROR: (gcloud.run.services.describe) PERMISSION_DENIED: Permission 'run.services.get' denied on resource 'namespaces/fake-int-project/services/memex-api' (or resource may not exist)." >&2; exit 1 ;;
    badjson) echo "this is not json"; exit 0 ;;
  esac
  printf '{"apiVersion":"serving.knative.dev/v1","kind":"Service","spec":{"template":{"spec":{"containers":[{"image":"x","env":[{"name":"NODE_ENV","value":"production"}%s]}]}}}}\\n' "$extra"
  exit 0
fi

# Everything else the pre-flight touches (secrets describe, kms keys describe) succeeds.
exit 0
`;

// A fake pnpm that records the call and stops deploy.sh at its first build step
// (`pnpm run build`), so the real script can be exercised end to end up to there
// without building, migrating or deploying anything.
const FAKE_PNPM = `#!/bin/bash
echo "pnpm $*" >> "\${FAKE_PNPM_LOG}"
exit 97
`;
const STOPPED_AT_BUILD = 97;

function envName(secret: string): string {
  return `FAKE_SECRET_${secret.toUpperCase().replace(/-/g, "_")}`;
}

function modes(m: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(m).map(([k, v]) => [envName(k), v]));
}

// Clean env for every run: no FAKE_SECRET_* leaks between tests, fakes first on PATH.
function baseEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith("FAKE_SECRET_") && k !== "FAKE_RUN_SERVICE" && !k.startsWith("ALLOW_DISABLE_")) env[k] = v;
  }
  return {
    ...env,
    PATH: `${FAKE_BIN}:${process.env.PATH}`,
    FAKE_GCLOUD_LOG: GCLOUD_LOG,
    FAKE_PNPM_LOG: PNPM_LOG,
    ...extra,
  };
}

function resetLogs(): void {
  writeFileSync(GCLOUD_LOG, "");
  writeFileSync(PNPM_LOG, "");
}

type RunResult = { status: number | null; stdout: string; stderr: string; gcloud: string; pnpm: string };

// Source the helper and resolve one group the way deploy.sh does.
function runGroup(secrets: string[], secretModes: Record<string, string>): RunResult {
  resetLogs();
  const harness = `
set -euo pipefail
GCP_PROJECT="fake-int-project"
source "${HELPER}"
if secret_group_enabled "Test group" ${secrets.join(" ")}; then
  echo "__GROUP__=enabled"
else
  echo "__GROUP__=disabled"
fi
echo "__AFTER__"
`;
  const res = spawnSync("bash", ["-c", harness], { encoding: "utf-8", env: baseEnv(modes(secretModes)) });
  return {
    status: res.status,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
    gcloud: readFileSync(GCLOUD_LOG, "utf-8"),
    pnpm: readFileSync(PNPM_LOG, "utf-8"),
  };
}

// Run the REAL packages/server/deploy.sh (ENV=int, config from the fake secret).
function runDeploy(secretModes: Record<string, string>, extraEnv: Record<string, string> = {}): RunResult {
  resetLogs();
  const res = spawnSync("bash", [DEPLOY_SH], {
    encoding: "utf-8",
    env: baseEnv({
      ENV: "int",
      DEPLOY_CONFIG_SOURCE: "secret",
      DEPLOY_CONFIG_PROJECT: "fake-int-project",
      ...modes(secretModes),
      ...extraEnv,
    }),
  });
  return {
    status: res.status,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
    gcloud: readFileSync(GCLOUD_LOG, "utf-8"),
    pnpm: readFileSync(PNPM_LOG, "utf-8"),
  };
}

// The REMOVE_CONVERSION_SECRETS block, lifted verbatim from deploy.sh and evaluated
// under the given group flags, so the test reads what the real script would pass.
function removeListFor(flags: { googleAds: boolean; linkedin: boolean }): string[] {
  const src = readFileSync(DEPLOY_SH, "utf-8");
  const start = src.indexOf('REMOVE_CONVERSION_SECRETS=""');
  const endMarker = 'REMOVE_CONVERSION_SECRETS="${REMOVE_CONVERSION_SECRETS#,}"';
  const end = src.indexOf(endMarker);
  expect(start, "REMOVE_CONVERSION_SECRETS block not found in deploy.sh").toBeGreaterThan(-1);
  expect(end, "REMOVE_CONVERSION_SECRETS strip line not found in deploy.sh").toBeGreaterThan(start);
  const block = src.slice(start, end + endMarker.length);
  const harness = `
set -euo pipefail
HAS_GOOGLE_ADS_CONVERSIONS=${flags.googleAds ? 1 : 0}
HAS_LINKEDIN_CONVERSIONS=${flags.linkedin ? 1 : 0}
${block}
echo "$REMOVE_CONVERSION_SECRETS"
`;
  const res = spawnSync("bash", ["-c", harness], { encoding: "utf-8" });
  expect(res.status).toBe(0);
  return (res.stdout ?? "").trim().split(",").filter(Boolean);
}

const GOOGLE_ADS_ENV_VARS = [
  "GOOGLE_ADS_CLIENT_ID",
  "GOOGLE_ADS_CLIENT_SECRET",
  "GOOGLE_ADS_REFRESH_TOKEN",
  "GOOGLE_ADS_DEVELOPER_TOKEN",
  "GOOGLE_ADS_CUSTOMER_ID",
  "GOOGLE_ADS_CONVERSION_ACTION_ID",
];

beforeAll(() => {
  TMP = mkdtempSync(join(tmpdir(), "deploy-secret-checks-"));
  FAKE_BIN = join(TMP, "bin");
  mkdirSync(FAKE_BIN);
  for (const [name, body] of [
    ["gcloud", FAKE_GCLOUD],
    ["pnpm", FAKE_PNPM],
  ] as const) {
    const p = join(FAKE_BIN, name);
    writeFileSync(p, body);
    chmodSync(p, 0o755);
  }
  GCLOUD_LOG = join(TMP, "gcloud.log");
  PNPM_LOG = join(TMP, "pnpm.log");
});

afterAll(() => {
  if (TMP) rmSync(TMP, { recursive: true, force: true });
});

describe("spec-641 helper: present and ENABLED enables the group (ac-1, ac-4)", () => {
  it("every member ENABLED → group enabled, checked by `versions describe latest`, no value read", () => {
    tagAc(`${SPEC}/acs/ac-1`);
    tagAc(`${SPEC}/acs/ac-4`);
    const r = runGroup(GOOGLE_ADS, {});
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("__GROUP__=enabled");
    for (const s of GOOGLE_ADS) {
      expect(r.gcloud).toContain(`secrets versions describe latest --secret=${s}`);
    }
    expect(r.gcloud).not.toContain("versions access");
  });

  it("a deployer with metadata access but NO value access keeps the group enabled", () => {
    tagAc(`${SPEC}/acs/ac-1`);
    const r = runGroup(GOOGLE_ADS, Object.fromEntries(GOOGLE_ADS.map((s) => [s, "metaonly"])));
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("__GROUP__=enabled");
  });

  it("a gcloud WARNING on stderr does not corrupt the state read from stdout", () => {
    tagAc(`${SPEC}/acs/ac-4`);
    const r = runGroup(GOOGLE_ADS, { "google-ads-client-id": "enabled_warn" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("__GROUP__=enabled");
  });
});

describe("spec-641 helper: a secret that does not exist disables the group (ac-3)", () => {
  it("NOT_FOUND on one member → group disabled, deploy continues", () => {
    tagAc(`${SPEC}/acs/ac-3`);
    const r = runGroup(GOOGLE_ADS, { "google-ads-customer-id": "notfound" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("__GROUP__=disabled");
    expect(r.stdout).toContain("__AFTER__");
  });
});

describe("spec-641 helper: a secret with no enabled version disables the group (ac-2)", () => {
  it("an empty container (NOT_FOUND: has no versions) → group disabled", () => {
    tagAc(`${SPEC}/acs/ac-2`);
    const r = runGroup(LINKEDIN, { "linkedin-ad-account-id": "notfound" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("__GROUP__=disabled");
  });

  it.each(["disabled", "destroyed"])("latest version %s → group disabled", (state) => {
    tagAc(`${SPEC}/acs/ac-2`);
    const r = runGroup(LINKEDIN, { "linkedin-conversion-id": state });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("__GROUP__=disabled");
    expect(r.stdout).toContain("__AFTER__");
  });
});

describe("spec-641 helper: a permission problem can never silently disable a group (ac-5)", () => {
  it("PERMISSION_DENIED aborts, naming the secret and secretmanager.versions.get", () => {
    tagAc(`${SPEC}/acs/ac-5`);
    const r = runGroup(GOOGLE_ADS, { "google-ads-refresh-token": "denied" });
    expect(r.status).not.toBe(0);
    expect(r.stdout).not.toContain("__GROUP__");
    expect(r.stdout).not.toContain("__AFTER__");
    expect(r.stderr).toContain("google-ads-refresh-token");
    expect(r.stderr).toContain("secretmanager.versions.get");
    expect(r.stderr).toContain("PERMISSION_DENIED");
  });

  it("PERMISSION_DENIED wins even when another member of the group is genuinely absent", () => {
    tagAc(`${SPEC}/acs/ac-5`);
    const r = runGroup(GOOGLE_ADS, {
      "google-ads-client-id": "notfound",
      "google-ads-developer-token": "denied",
    });
    expect(r.status).not.toBe(0);
    expect(r.stdout).not.toContain("__AFTER__");
    expect(r.stderr).toContain("google-ads-developer-token");
  });

  it("checks every member, so one run names every secret the caller cannot see", () => {
    tagAc(`${SPEC}/acs/ac-5`);
    const r = runGroup(GOOGLE_ADS, {
      "google-ads-client-id": "denied",
      "google-ads-conversion-action-id": "denied",
    });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("google-ads-client-id");
    expect(r.stderr).toContain("google-ads-conversion-action-id");
  });

  // Review MEDIUM-1: with gcloud exit 0, only ENABLED / DISABLED / DESTROYED are
  // known answers. Any other stdout, including a second line, is not "absent".
  it.each(["unspecified", "lowercase", "multiline"])(
    "an unexpected state on a successful describe (%s) aborts rather than reading as absent",
    (mode) => {
      tagAc(`${SPEC}/acs/ac-5`);
      const r = runGroup(GOOGLE_ADS, { "google-ads-customer-id": mode });
      expect(r.status).not.toBe(0);
      expect(r.stdout).not.toContain("__GROUP__");
      expect(r.stdout).not.toContain("__AFTER__");
      expect(r.stderr).toContain("google-ads-customer-id");
      expect(r.stderr).toContain("unexpected state");
    },
  );

  it("a NOT_FOUND that is not about this secret (e.g. a missing project) aborts", () => {
    tagAc(`${SPEC}/acs/ac-5`);
    const r = runGroup(LINKEDIN, { "linkedin-access-token": "notfound_other" });
    expect(r.status).not.toBe(0);
    expect(r.stdout).not.toContain("__AFTER__");
    expect(r.stderr).toContain("linkedin-access-token");
  });

  it("stderr carrying both PERMISSION_DENIED and NOT_FOUND aborts (PERMISSION_DENIED is classified first)", () => {
    tagAc(`${SPEC}/acs/ac-5`);
    const r = runGroup(LINKEDIN, { "linkedin-conversion-id": "denied_notfound" });
    expect(r.status).not.toBe(0);
    expect(r.stdout).not.toContain("__AFTER__");
    expect(r.stderr).toContain("linkedin-conversion-id");
    expect(r.stderr).toContain("PERMISSION_DENIED");
  });

  it.each(["unavailable", "blank"])("an unclassified outcome (%s) aborts rather than reading as absent", (mode) => {
    tagAc(`${SPEC}/acs/ac-5`);
    const r = runGroup(LINKEDIN, { "linkedin-access-token": mode });
    expect(r.status).not.toBe(0);
    expect(r.stdout).not.toContain("__AFTER__");
    expect(r.stderr).toContain("linkedin-access-token");
  });
});

describe("spec-641 deploy.sh end to end, up to the first build step", () => {
  it("metadata-only deployer: both conversion groups stay enabled and no conversion value is read (ac-1, ac-4)", () => {
    tagAc(`${SPEC}/acs/ac-1`);
    tagAc(`${SPEC}/acs/ac-4`);
    const r = runDeploy(Object.fromEntries(CONVERSION_SECRETS.map((s) => [s, "metaonly"])));
    expect(r.status, r.stderr).toBe(STOPPED_AT_BUILD);
    expect(r.stdout).toContain("Enhanced Conversions enabled");
    expect(r.stdout).toContain("LinkedIn Conversions API secrets present");
    for (const s of CONVERSION_SECRETS) {
      expect(r.gcloud).not.toMatch(new RegExp(`versions access[^\\n]*--secret=${s}(\\s|$)`));
    }
  });

  it("a missing Google Ads secret disables only that group and the deploy carries on (ac-3)", () => {
    tagAc(`${SPEC}/acs/ac-3`);
    const r = runDeploy({ "google-ads-client-secret": "notfound" });
    expect(r.status, r.stderr).toBe(STOPPED_AT_BUILD);
    expect(r.stdout).toContain("Enhanced Conversions disabled");
    expect(r.stdout).toContain("LinkedIn Conversions API secrets present");
  });

  it("PERMISSION_DENIED aborts in pre-flight: no build, no Cloud Build, no Cloud Run deploy (ac-5, ac-6)", () => {
    tagAc(`${SPEC}/acs/ac-5`);
    tagAc(`${SPEC}/acs/ac-6`);
    const r = runDeploy({ "google-ads-client-id": "denied" });
    expect(r.status).not.toBe(0);
    expect(r.status).not.toBe(STOPPED_AT_BUILD);
    expect(r.pnpm).toBe(""); // never reached `pnpm run build`
    expect(r.gcloud).not.toContain("builds submit");
    expect(r.gcloud).not.toContain("run deploy"); // so no --remove-secrets ever reaches the service
    expect(r.stderr).toContain("google-ads-client-id");
    expect(r.stderr).toContain("secretmanager.versions.get");
  });
});

// dec-4 (review MEDIUM-2): a GENUINE absence must not silently strip a group that is
// live on the service either. Real deploy.sh, stopped at its first build step.
describe("spec-641 dec-4: a conversion group live on the service is not stripped on a genuine absence", () => {
  it("live GOOGLE_ADS_* refs + a NOT_FOUND google-ads secret → abort in pre-flight, naming secret, reason and override (ac-8)", () => {
    tagAc(`${SPEC}/acs/ac-8`);
    const r = runDeploy({ "google-ads-client-id": "notfound" }, { FAKE_RUN_SERVICE: "google_ads" });
    expect(r.status).not.toBe(0);
    expect(r.status).not.toBe(STOPPED_AT_BUILD);
    expect(r.pnpm).toBe("");
    expect(r.gcloud).not.toContain("builds submit");
    expect(r.gcloud).not.toContain("run deploy");
    expect(r.gcloud).toContain("run services describe memex-api");
    expect(r.stderr).toContain("google-ads-client-id");
    expect(r.stderr).toContain("not found");
    expect(r.stderr).toContain("GOOGLE_ADS_CLIENT_ID");
    expect(r.stderr).toContain("ALLOW_DISABLE_GOOGLE_ADS=1");
  });

  it("a DISABLED latest version is named with its state in the abort (ac-8)", () => {
    tagAc(`${SPEC}/acs/ac-8`);
    const r = runDeploy({ "google-ads-customer-id": "disabled" }, { FAKE_RUN_SERVICE: "google_ads" });
    expect(r.status).not.toBe(0);
    expect(r.status).not.toBe(STOPPED_AT_BUILD);
    expect(r.stderr).toContain("google-ads-customer-id");
    expect(r.stderr).toContain("DISABLED");
  });

  it("with ALLOW_DISABLE_GOOGLE_ADS=1 the deploy proceeds and the group is disabled (so stripped) (ac-8)", () => {
    tagAc(`${SPEC}/acs/ac-8`);
    const r = runDeploy(
      { "google-ads-client-id": "notfound" },
      { FAKE_RUN_SERVICE: "google_ads", ALLOW_DISABLE_GOOGLE_ADS: "1" },
    );
    expect(r.status, r.stderr).toBe(STOPPED_AT_BUILD);
    expect(r.stdout).toContain("ALLOW_DISABLE_GOOGLE_ADS=1");
    expect(r.stdout).toContain("Enhanced Conversions disabled");
  });

  it("an override value other than exactly 1 does not count (ac-8)", () => {
    tagAc(`${SPEC}/acs/ac-8`);
    const r = runDeploy(
      { "google-ads-client-id": "notfound" },
      { FAKE_RUN_SERVICE: "google_ads", ALLOW_DISABLE_GOOGLE_ADS: "true" },
    );
    expect(r.status).not.toBe(0);
    expect(r.status).not.toBe(STOPPED_AT_BUILD);
  });

  it("the group is not live on the service → proceeds and disables it, as today (ac-8)", () => {
    tagAc(`${SPEC}/acs/ac-8`);
    const r = runDeploy({ "google-ads-client-id": "notfound" }, { FAKE_RUN_SERVICE: "none" });
    expect(r.status, r.stderr).toBe(STOPPED_AT_BUILD);
    expect(r.stdout).toContain("Enhanced Conversions disabled");
  });

  it("first deploy (service does not exist) → proceeds (ac-8)", () => {
    tagAc(`${SPEC}/acs/ac-8`);
    const r = runDeploy({ "google-ads-client-id": "notfound" }, { FAKE_RUN_SERVICE: "notfound" });
    expect(r.status, r.stderr).toBe(STOPPED_AT_BUILD);
    expect(r.stdout).toContain("Enhanced Conversions disabled");
  });

  it("the same rule guards LinkedIn when it is live, with its own override (ac-8)", () => {
    tagAc(`${SPEC}/acs/ac-8`);
    const blocked = runDeploy({ "linkedin-ad-account-id": "notfound" }, { FAKE_RUN_SERVICE: "linkedin" });
    expect(blocked.status).not.toBe(0);
    expect(blocked.status).not.toBe(STOPPED_AT_BUILD);
    expect(blocked.stderr).toContain("ALLOW_DISABLE_LINKEDIN=1");
    const allowed = runDeploy(
      { "linkedin-ad-account-id": "notfound" },
      { FAKE_RUN_SERVICE: "linkedin", ALLOW_DISABLE_LINKEDIN: "1" },
    );
    expect(allowed.status, allowed.stderr).toBe(STOPPED_AT_BUILD);
  });

  it("LinkedIn absent while only Google Ads is live (today's prod shape) → proceeds, Google Ads stays enabled (ac-8)", () => {
    tagAc(`${SPEC}/acs/ac-8`);
    const r = runDeploy({ "linkedin-ad-account-id": "notfound" }, { FAKE_RUN_SERVICE: "google_ads" });
    expect(r.status, r.stderr).toBe(STOPPED_AT_BUILD);
    expect(r.stdout).toContain("Enhanced Conversions enabled");
    expect(r.stdout).toContain("LinkedIn server-side conversions disabled");
  });

  it("every group present → the live service is not read at all (ac-8)", () => {
    tagAc(`${SPEC}/acs/ac-8`);
    const r = runDeploy({}, { FAKE_RUN_SERVICE: "denied" });
    expect(r.status, r.stderr).toBe(STOPPED_AT_BUILD);
    expect(r.gcloud).not.toContain("run services describe");
  });

  it("PERMISSION_DENIED reading the live service → abort, naming run.services.get (ac-9)", () => {
    tagAc(`${SPEC}/acs/ac-9`);
    const r = runDeploy({ "google-ads-client-id": "notfound" }, { FAKE_RUN_SERVICE: "denied" });
    expect(r.status).not.toBe(0);
    expect(r.status).not.toBe(STOPPED_AT_BUILD);
    expect(r.pnpm).toBe("");
    expect(r.stderr).toContain("run.services.get");
  });

  it("unparseable live-service output → abort, never 'no live refs' (ac-9)", () => {
    tagAc(`${SPEC}/acs/ac-9`);
    const r = runDeploy({ "google-ads-client-id": "notfound" }, { FAKE_RUN_SERVICE: "badjson" });
    expect(r.status).not.toBe(0);
    expect(r.status).not.toBe(STOPPED_AT_BUILD);
    expect(r.pnpm).toBe("");
  });
});

describe("spec-641 --remove-secrets only ever names a group positively found absent (ac-6, ac-2, ac-3)", () => {
  it("an enabled group's env vars are never in the remove list", () => {
    tagAc(`${SPEC}/acs/ac-6`);
    const list = removeListFor({ googleAds: true, linkedin: true });
    for (const v of GOOGLE_ADS_ENV_VARS) expect(list).not.toContain(v);
    expect(list).not.toContain("LINKEDIN_ACCESS_TOKEN");
  });

  it("a group found absent still has its stale refs removed (spec-21 behaviour kept)", () => {
    tagAc(`${SPEC}/acs/ac-2`);
    tagAc(`${SPEC}/acs/ac-3`);
    const list = removeListFor({ googleAds: false, linkedin: true });
    for (const v of GOOGLE_ADS_ENV_VARS) expect(list).toContain(v);
    expect(list).not.toContain("LINKEDIN_ACCESS_TOKEN");
  });

  it("the group checks run before the build, Cloud Build and the Cloud Run deploy in deploy.sh", () => {
    tagAc(`${SPEC}/acs/ac-6`);
    const src = readFileSync(DEPLOY_SH, "utf-8");
    const firstCheck = src.indexOf("secret_group_enabled ");
    expect(firstCheck).toBeGreaterThan(-1);
    for (const later of ["pnpm run build", "gcloud builds submit", "gcloud run deploy", "REMOVE_CONVERSION_SECRETS=\"\""]) {
      const at = src.indexOf(later);
      expect(at, `${later} not found`).toBeGreaterThan(-1);
      expect(firstCheck, `${later} must come after the conversion checks`).toBeLessThan(at);
    }
  });
});

describe("spec-641 static guards", () => {
  it("deploy.sh and the helper never read a conversion secret's value (ac-4)", () => {
    tagAc(`${SPEC}/acs/ac-4`);
    expect(existsSync(HELPER)).toBe(true);
    const helper = readFileSync(HELPER, "utf-8");
    const deploy = readFileSync(DEPLOY_SH, "utf-8");
    expect(helper).toContain("secrets versions describe latest");
    expect(helper).not.toMatch(/versions access/);
    expect(deploy).not.toContain("secret_has_version");
    for (const s of CONVERSION_SECRETS) {
      expect(deploy).not.toMatch(new RegExp(`versions access[^\\n]*${s}`));
    }
  });

  it("deploy.sh lists each conversion secret on its own continuation line in the group checks (ac-4)", () => {
    tagAc(`${SPEC}/acs/ac-4`);
    const deploy = readFileSync(DEPLOY_SH, "utf-8");
    for (const s of CONVERSION_SECRETS) {
      expect(deploy, `${s} should sit on its own line`).toMatch(new RegExp(`^\\s+${s}(\\s+\\\\)?;?( then)?\\s*$`, "m"));
    }
  });

  it("each group's live-service guard covers exactly the env vars its remove step strips (ac-8)", () => {
    tagAc(`${SPEC}/acs/ac-8`);
    const deploy = readFileSync(DEPLOY_SH, "utf-8");
    const guarded = (label: string): string[] => {
      const m = deploy.match(new RegExp(`guard_live_conversion_group "${label}" \\w+((?:\\s*\\\\\\s*\\n\\s*[A-Z_]+)+)`));
      expect(m, `guard call for ${label} not found`).not.toBeNull();
      return (m?.[1] ?? "").split(/[\s\\]+/).filter(Boolean).sort();
    };
    const removedGoogle = removeListFor({ googleAds: false, linkedin: true }).filter((v) => v.startsWith("GOOGLE_ADS_"));
    const removedLinkedIn = removeListFor({ googleAds: true, linkedin: false }).filter((v) => v.startsWith("LINKEDIN_"));
    expect(guarded("Google Ads conversion")).toEqual([...removedGoogle].sort());
    expect(guarded("LinkedIn conversion")).toEqual([...removedLinkedIn].sort());
  });

  it("the CI deployer setup grants roles/secretmanager.viewer, which carries versions.get (ac-7)", () => {
    tagAc(`${SPEC}/acs/ac-7`);
    const setup = readFileSync(SETUP_DEPLOYER, "utf-8");
    expect(setup).toMatch(/^\s*roles\/secretmanager\.viewer\b/m);
  });
});
