// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-3 — deploy wires Memex's own Outcome destination into BOTH Cloud Run services
// identically: the two secrets (the sending key and the subject hash key) together or not at
// all, and the URL when the env declares it. A deploy step's call site never runs in CI, so
// this runs deploy.sh's real Step 4 / 4a block with gcloud stubbed and reads the two
// recorded `gcloud run deploy` calls, on the pattern of ingest-service.spec-665.

import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { tagAc } from "@memex-ai-ac/vitest";

const AC_7 = "mindset-prod/memex-building-itself/specs/spec-692/acs/ac-7";
const AC_17 = "mindset-prod/memex-building-itself/specs/spec-692/acs/ac-17";

const PKG = join(import.meta.dirname, "..", "..", "..", "..");
const DEPLOY_SH = readFileSync(join(PKG, "deploy.sh"), "utf8");
const DEPLOY_CONFIG = readFileSync(join(PKG, "..", "..", "scripts", "deploy-config.sh"), "utf8");
const ENV_EXAMPLE = readFileSync(join(PKG, ".env.example"), "utf8");

const SECRETS = [
  "OUTCOME_EVENTS_SENDING_KEY=memex-outcome-events-sending-key:latest",
  "OUTCOME_EVENTS_SUBJECT_HASH_KEY=memex-outcome-subject-hash-key:latest",
];

function step4Block(): string {
  const start = DEPLOY_SH.indexOf("# Build the secrets wiring string.");
  const end = DEPLOY_SH.indexOf("# END memex-ingest deploy");
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return DEPLOY_SH.slice(start, end);
}

function deploys(extra: string): Array<{ service: string; env: Map<string, string>; secrets: string[] }> {
  const dir = mkdtempSync(join(tmpdir(), "spec692-deploy-"));
  const out = join(dir, "calls");
  try {
    const harness = `
set -euo pipefail
out="${out}"
gcloud() {
  if [ "$1 $2" = "run deploy" ]; then printf '%s\\0' "$@" >> "\${out}"; printf '\\n--CALL--\\n' >> "\${out}"; fi
  return 0
}
ENV=prod GCP_PROJECT=p REGION=r SERVICE=memex-api IMAGE=i SERVICE_ACCOUNT=sa CLOUD_SQL_INSTANCE_CONN=c
GOOGLE_CLIENT_ID=g EMAIL_FROM=e APP_BASE_URL=https://app.example API_BASE_URL=https://api.example SLACK_CLIENT_ID=s
RUNTIME_DB_URL_SECRET=db HAS_SLACK=0 HAS_COHERE=0 HAS_MIXPANEL=0 HAS_STRIPE=0
HAS_GOOGLE_ADS_CONVERSIONS=0 HAS_LINKEDIN_CONVERSIONS=0 MIN_INSTANCES=1 MAX_INSTANCES=2 DB_POOL_MAX=4
MEMEX_DECLARED_CONNECTIONS=5 INGEST_SERVICE=memex-ingest INGEST_MIN_INSTANCES=1 INGEST_MAX_INSTANCES=3
INGEST_DB_POOL_MAX=4 INGEST_WORKER_CONNECTIONS=2 INGEST_DECLARED_CONNECTIONS=5
API_MEMORY=2Gi API_HEAP_MB=1536 INGEST_MEMORY=512Mi INGEST_HEAP_MB=384
${extra}
${step4Block()}
`;
    const script = join(dir, "harness.sh");
    writeFileSync(script, harness);
    const res = spawnSync("bash", [script], { encoding: "utf-8" });
    expect(res.status, res.stderr).toBe(0);
    return readFileSync(out, "utf-8")
      .split("\n--CALL--\n")
      .filter((c) => c.trim() !== "")
      .map((c) => {
        const args = c.split("\0").filter(Boolean);
        const flag = (name: string) => args[args.indexOf(name) + 1] ?? "";
        const env = new Map(
          flag("--update-env-vars")
            .replace(/^\^\|\^/, "")
            .split("|")
            .filter(Boolean)
            .map((kv) => [kv.slice(0, kv.indexOf("=")), kv.slice(kv.indexOf("=") + 1)] as [string, string]),
        );
        return { service: args[2]!, env, secrets: flag("--update-secrets").split(",") };
      });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("deploy wires the Outcome destination into both services, all or nothing (ac-7, ac-17)", () => {
  it("with both secrets present and the URL declared, memex-api and memex-ingest each get the two secrets and the URL", () => {
    tagAc(AC_7);
    tagAc(AC_17);
    const calls = deploys('HAS_OUTCOME_EVENTS=1\nOUTCOME_EVENTS_URL="https://api.example"');
    expect(calls.map((c) => c.service)).toEqual(["memex-api", "memex-ingest"]);
    for (const c of calls) {
      for (const s of SECRETS) expect(c.secrets, c.service).toContain(s);
      expect(c.env.get("OUTCOME_EVENTS_URL"), c.service).toBe("https://api.example");
      // The secrets are never plain env values.
      expect(c.env.has("OUTCOME_EVENTS_SENDING_KEY")).toBe(false);
      expect(c.env.has("OUTCOME_EVENTS_SUBJECT_HASH_KEY")).toBe(false);
    }
  });

  it("an undeclared OUTCOME_EVENTS_URL is not sent at all (never an empty value), in either service", () => {
    tagAc(AC_7);
    const calls = deploys("HAS_OUTCOME_EVENTS=1");
    for (const c of calls) expect(c.env.has("OUTCOME_EVENTS_URL"), c.service).toBe(false);
  });

  it("without the secrets, neither service gets a sending key or hash key, so the server sends nothing", () => {
    tagAc(AC_7);
    tagAc(AC_17);
    for (const extra of ["HAS_OUTCOME_EVENTS=0", "", 'HAS_OUTCOME_EVENTS=0\nOUTCOME_EVENTS_URL="https://api.example"']) {
      const calls = deploys(extra);
      expect(calls).toHaveLength(2);
      for (const c of calls) {
        expect(c.secrets.join(",")).not.toContain("OUTCOME_EVENTS");
        expect(c.env.has("OUTCOME_EVENTS_SENDING_KEY") || c.env.has("OUTCOME_EVENTS_SUBJECT_HASH_KEY")).toBe(false);
      }
    }
  });

  it("the secrets are discovered before wiring, the URL is exported by deploy-config.sh, and .env.example lists the names with no values", () => {
    tagAc(AC_7);
    expect(DEPLOY_SH).toContain("gcloud secrets describe memex-outcome-events-sending-key");
    expect(DEPLOY_SH).toContain("gcloud secrets describe memex-outcome-subject-hash-key");
    expect(DEPLOY_CONFIG).toMatch(/if \[ -n "\$\{OUTCOME_EVENTS_URL\+set\}" \]; then\n\s+export OUTCOME_EVENTS_URL/);
    for (const name of ["OUTCOME_EVENTS_URL", "OUTCOME_EVENTS_SENDING_KEY", "OUTCOME_EVENTS_SUBJECT_HASH_KEY"]) {
      expect(ENV_EXAMPLE).toMatch(new RegExp(`^# ${name}=$`, "m"));
    }
  });
});
