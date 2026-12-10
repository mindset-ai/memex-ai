// operations spec-40 t-23: memex-api reads its runtime DATABASE_URL from Secret Manager.
//
// The defect this guards: packages/server/deploy.sh composed the runtime connection string
// (the memex_app role, password included) in the deploy shell and passed it to Cloud Run
// through --update-env-vars. That wrote the database credential into the service and every
// revision as a PLAIN value. It now arrives as a secret reference
// (DATABASE_URL=memex-api-database-url:latest) through --update-secrets.
//
// Three layers, no cloud access:
//   1. static guards on deploy.sh bytes (no plain DATABASE_URL, no runtime credential built);
//   2. the REAL secrets-wiring and `gcloud run deploy` block lifted from deploy.sh and run
//      against a recording `gcloud`, so the test reads the arguments gcloud would receive;
//   3. the REAL deploy.sh run up to its first build step with a fake gcloud and pnpm on PATH,
//      proving the pre-flight fails closed when the secret is missing or unreadable.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PKG_DIR = join(__dirname, "..", "..");
const DEPLOY_SH = join(PKG_DIR, "deploy.sh");
const SECRET = "memex-api-database-url";

function deploySource(): string {
  return readFileSync(DEPLOY_SH, "utf-8");
}

/** deploy.sh with every comment line removed, so prose about the old shape cannot match. */
function executableLines(src: string): string {
  return src
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");
}

/** The single argument passed to --update-env-vars on the `gcloud run deploy` call. */
function updateEnvVarsArgument(src: string): string {
  const m = src.match(/^\s*--update-env-vars\s+"([^"]*)"/m);
  expect(m, "--update-env-vars argument not found in deploy.sh").not.toBeNull();
  return m?.[1] ?? "";
}

describe("runtime DATABASE_URL is a secret reference (static)", () => {
  it("deploy.sh names the runtime URL secret", () => {
    expect(deploySource()).toMatch(new RegExp(`^RUNTIME_DB_URL_SECRET="${SECRET}"$`, "m"));
  });

  it("DATABASE_URL is never in --update-env-vars", () => {
    const arg = updateEnvVarsArgument(deploySource());
    // Entries are |-separated after the ^|^ delimiter prefix.
    const keys = arg
      .replace(/^\^\|\^/, "")
      .split("|")
      .map((e) => e.split("=")[0]);
    expect(keys).not.toContain("DATABASE_URL");
    expect(arg).not.toMatch(/DATABASE_URL/);
    expect(arg).not.toMatch(/postgres(ql)?:\/\//);
  });

  it("DATABASE_URL is the first, unconditional entry of SECRETS_WIRING", () => {
    expect(deploySource()).toMatch(/^SECRETS_WIRING="DATABASE_URL=\$\{RUNTIME_DB_URL_SECRET\}:latest"$/m);
  });

  it("the deploy shell no longer builds a runtime credential", () => {
    const code = executableLines(deploySource());
    expect(code).not.toMatch(/RUNTIME_DB_PASS/);
    expect(code).not.toMatch(/RUNTIME_DB_USER/);
    expect(code).not.toMatch(/DATABASE_URL=postgres/);
    expect(code).not.toMatch(/versions access[^\n]*memex-app-db-password/);
    expect(code).not.toMatch(new RegExp(`versions access[^\\n]*${SECRET}`));
  });

  it("the required-secret check runs before the build, Cloud Build and the Cloud Run deploy", () => {
    const src = deploySource();
    const check = src.indexOf('secret_version_status "${RUNTIME_DB_URL_SECRET}"');
    expect(check, "runtime URL secret check not found").toBeGreaterThan(-1);
    for (const later of ["pnpm run build", "gcloud builds submit", "gcloud run deploy"]) {
      const at = src.indexOf(later);
      expect(at, `${later} not found`).toBeGreaterThan(-1);
      expect(check, `${later} must come after the runtime URL secret check`).toBeLessThan(at);
    }
  });

  it("deploy.sh still parses", () => {
    const res = spawnSync("bash", ["-n", DEPLOY_SH], { encoding: "utf-8" });
    expect(res.status, res.stderr).toBe(0);
  });
});

// ── Layer 2: the arguments gcloud actually receives ────────────────────────────────────

/** The block from the secrets wiring through the end of the `gcloud run deploy` call. */
function deployBlock(src: string): string {
  const start = src.indexOf("# Build the secrets wiring string.");
  const deployAt = src.indexOf('gcloud run deploy "${SERVICE}"');
  const endMarker = '${REMOVE_CONVERSION_SECRETS:+--remove-secrets="${REMOVE_CONVERSION_SECRETS}"}';
  const end = src.indexOf(endMarker, deployAt);
  expect(start, "secrets wiring block not found").toBeGreaterThan(-1);
  expect(deployAt, "gcloud run deploy not found").toBeGreaterThan(start);
  expect(end, "end of gcloud run deploy not found").toBeGreaterThan(deployAt);
  return src.slice(start, end + endMarker.length);
}

/** Runs the lifted block with a recording gcloud; returns the `run deploy` arguments. */
function recordedDeployArgs(env: "int" | "prod"): string[] {
  const dir = mkdtempSync(join(tmpdir(), "t23-args-"));
  const out = join(dir, "args");
  try {
    const harness = `
set -euo pipefail
gcloud() {
  if [ "$1 $2" = "run deploy" ]; then printf '%s\\0' "$@" > "${out.replace(/\\/g, "/")}"; fi
  return 0
}
ENV="${env}"
GCP_PROJECT="fake-project"
REGION="us-fake1"
SERVICE="memex-api"
IMAGE="fake-image"
CLOUD_SQL_INSTANCE_CONN="fake-project:us-fake1:fake-sql"
GOOGLE_CLIENT_ID="fake-client"
EMAIL_FROM="Fake <support@example.com>"
APP_BASE_URL="https://fake.example.com"
API_BASE_URL="https://fake.example.com"
SLACK_CLIENT_ID="fake-slack"
MEMEX_DECLARED_CONNECTIONS=6
API_MEMORY="2Gi"
API_HEAP_MB="1536"
RUNTIME_DB_URL_SECRET="${SECRET}"
HAS_SLACK=1
HAS_COHERE=0
HAS_MIXPANEL=0
HAS_STRIPE=0
HAS_GOOGLE_ADS_CONVERSIONS=1
HAS_LINKEDIN_CONVERSIONS=0
${deployBlock(deploySource())}
`;
    // Run from a file, not `bash -c`: a multi-line argument full of quotes and line
    // continuations does not survive the Windows command line intact.
    const script = join(dir, "harness.sh");
    writeFileSync(script, harness);
    const res = spawnSync("bash", [script], { encoding: "utf-8" });
    expect(res.status, res.stderr).toBe(0);
    return readFileSync(out, "utf-8").split("\0").filter((a) => a !== "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function flagValue(args: string[], flag: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === flag) return args[i + 1];
    if (args[i].startsWith(`${flag}=`)) return args[i].slice(flag.length + 1);
  }
  return undefined;
}

describe.each(["int", "prod"] as const)("gcloud run deploy arguments (%s)", (env) => {
  it("wires DATABASE_URL as a secret, never as a plain env var", () => {
    const args = recordedDeployArgs(env);
    const secrets = (flagValue(args, "--update-secrets") ?? "").split(",");
    expect(secrets).toContain(`DATABASE_URL=${SECRET}:latest`);
    expect(secrets.filter((s) => s.startsWith("DATABASE_URL="))).toHaveLength(1);

    const envVars = flagValue(args, "--update-env-vars") ?? "";
    expect(envVars.length).toBeGreaterThan(0);
    expect(envVars).not.toMatch(/(^|\|)DATABASE_URL=/);
    expect(envVars).not.toMatch(/postgres(ql)?:\/\//);
  });

  it("removes a plain DATABASE_URL in the same call (the first deploy converts it)", () => {
    // gcloud refuses to give an existing plain env var a secret source; removing the plain
    // one in the same call is what makes the first deploy succeed, and it is a no-op after.
    const args = recordedDeployArgs(env);
    expect(flagValue(args, "--remove-env-vars")).toBe("DATABASE_URL");
    expect(args).not.toContain("--set-env-vars");
    expect(args).not.toContain("--set-secrets");
  });

  it("leaves the Google Ads conversion wiring unchanged", () => {
    const args = recordedDeployArgs(env);
    const secrets = (flagValue(args, "--update-secrets") ?? "").split(",");
    expect(secrets).toContain("GOOGLE_ADS_CLIENT_ID=google-ads-client-id:latest");
    expect(secrets).toContain("GOOGLE_ADS_CONVERSION_ACTION_ID=google-ads-conversion-action-id:latest");
    const removed = (flagValue(args, "--remove-secrets") ?? "").split(",");
    expect(removed).toContain("LINKEDIN_ACCESS_TOKEN");
    expect(removed).not.toContain("DATABASE_URL");
  });
});

// ── Layer 3: the real deploy.sh fails closed in pre-flight ─────────────────────────────

let TMP: string;
let FAKE_BIN: string;
let GCLOUD_LOG: string;
let PNPM_LOG: string;

// FAKE_DB_URL_SECRET picks the answer for the runtime URL secret's latest version:
//   enabled (default)  ENABLED
//   notfound           NOT_FOUND (missing secret, or an empty container)
//   disabled           DISABLED
//   denied             PERMISSION_DENIED
// Every other secret describes as ENABLED, so nothing else in the pre-flight stops the run.
const FAKE_GCLOUD = `#!/bin/bash
echo "gcloud $*" >> "\${FAKE_GCLOUD_LOG}"
secret=""
for a in "$@"; do
  case "$a" in --secret=*) secret="\${a#--secret=}" ;; esac
done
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
BODY
  exit 0
fi
if [[ "$1 $2 $3" == "secrets versions describe" ]]; then
  mode="enabled"
  [[ "$secret" == "${SECRET}" ]] && mode="\${FAKE_DB_URL_SECRET:-enabled}"
  case "$mode" in
    enabled) echo "ENABLED" ;;
    disabled) echo "DISABLED" ;;
    notfound) echo "ERROR: (gcloud.secrets.versions.describe) NOT_FOUND: Secret [projects/123456789/secrets/$secret] not found or has no versions." >&2; exit 1 ;;
    denied) echo "ERROR: (gcloud.secrets.versions.describe) PERMISSION_DENIED: Permission 'secretmanager.versions.get' denied for resource 'projects/fake-int-project/secrets/$secret/versions/latest' (or it may not exist)." >&2; exit 1 ;;
  esac
  exit 0
fi
if [[ "$1 $2 $3" == "secrets versions access" ]]; then
  exit 1
fi
exit 0
`;

// Stops deploy.sh at its first build step (`pnpm run build`). The spec-676 heap-declaration
// pre-flight runs just ahead of it and is let through, recording what deploy.sh handed it.
const FAKE_PNPM = `#!/bin/bash
if [ "$*" = "run deploy:verify-heap" ]; then
  echo "pnpm $* HEAP_DECLARATIONS=\${HEAP_DECLARATIONS:-}" >> "\${FAKE_PNPM_LOG}"
  exit 0
fi
echo "pnpm $*" >> "\${FAKE_PNPM_LOG}"
exit 97
`;
const STOPPED_AT_BUILD = 97;

beforeAll(() => {
  TMP = mkdtempSync(join(tmpdir(), "t23-deploy-"));
  FAKE_BIN = join(TMP, "bin");
  mkdirSync(FAKE_BIN, { recursive: true });
  writeFileSync(join(FAKE_BIN, "gcloud"), FAKE_GCLOUD);
  writeFileSync(join(FAKE_BIN, "pnpm"), FAKE_PNPM);
  chmodSync(join(FAKE_BIN, "gcloud"), 0o755);
  chmodSync(join(FAKE_BIN, "pnpm"), 0o755);
  GCLOUD_LOG = join(TMP, "gcloud.log");
  PNPM_LOG = join(TMP, "pnpm.log");
});

afterAll(() => {
  rmSync(TMP, { recursive: true, force: true });
});

function runDeploy(mode: string): { status: number | null; stderr: string; gcloud: string; pnpm: string } {
  writeFileSync(GCLOUD_LOG, "");
  writeFileSync(PNPM_LOG, "");
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith("FAKE_") && !k.startsWith("ALLOW_DISABLE_")) env[k] = v;
  }
  const res = spawnSync("bash", [DEPLOY_SH], {
    encoding: "utf-8",
    env: {
      ...env,
      PATH: `${FAKE_BIN}:${process.env.PATH}`,
      FAKE_GCLOUD_LOG: GCLOUD_LOG,
      FAKE_PNPM_LOG: PNPM_LOG,
      FAKE_DB_URL_SECRET: mode,
      ENV: "int",
      DEPLOY_CONFIG_SOURCE: "secret",
      DEPLOY_CONFIG_PROJECT: "fake-int-project",
    },
  });
  return {
    status: res.status,
    stderr: res.stderr ?? "",
    gcloud: readFileSync(GCLOUD_LOG, "utf-8"),
    pnpm: readFileSync(PNPM_LOG, "utf-8"),
  };
}

describe("deploy.sh pre-flight for the runtime URL secret (end to end, up to the build)", () => {
  it("an ENABLED secret lets the deploy reach the build", () => {
    const r = runDeploy("enabled");
    expect(r.status, r.stderr).toBe(STOPPED_AT_BUILD);
    expect(r.pnpm).toContain("pnpm run build");
    // spec-676 t-1: the REAL deploy-config.sh's memory / heap pairs reach the guard, through
    // the real deploy.sh, before the build.
    expect(r.pnpm.split("\n")[0]).toBe(
      "pnpm run deploy:verify-heap HEAP_DECLARATIONS=memex-api:2Gi:1536,memex-ingest:512Mi:384",
    );
    expect(r.gcloud).toContain(`secrets versions describe latest --secret=${SECRET}`);
    expect(r.gcloud).not.toMatch(new RegExp(`versions access[^\\n]*${SECRET}`));
  });

  it.each(["notfound", "disabled", "denied"])("a %s secret aborts before the build", (mode) => {
    const r = runDeploy(mode);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`the runtime database URL secret '${SECRET}' is not usable`);
    expect(r.pnpm).toBe("");
    expect(r.gcloud).not.toContain("builds submit");
    expect(r.gcloud).not.toContain("run deploy");
  });
});
