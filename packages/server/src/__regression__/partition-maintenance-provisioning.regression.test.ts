// spec-622 t-6 — scripts/partition-maintenance/deploy-partition-job.sh provisions the
// partition-maintenance job, its daily schedule and the 50% disk alert, idempotently.
//
//   ac-11: the job SA, the scheduler SA, the Cloud Run job and its Cloud Scheduler
//          trigger (01:00 UTC daily); at most 2 task retries; the maintenance identity,
//          never the migration user's credential; re-running changes nothing.
//   ac-17: a 50% disk-utilisation alert policy posting through the SAME notification
//          channel(s) as the existing 85% policy, created by the same script, unchanged
//          on re-run.
//   ac-6:  (the scope AC behind ac-17) the team is warned at 50%.
//
// This runs the REAL script with bash and a FAKE `gcloud` first on PATH (same harness
// shape as deploy-config-secret-fetch.regression.test.ts). The fake logs every argv and
// answers describe/list/get-iam-policy calls from fixtures, so a "fresh" project and a
// fully "existing" one can both be driven without touching GCP. Nothing here can reach
// a real project: the fake is the only gcloud the script can find.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, rmSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";
// @ts-expect-error - untyped provisioning helper (no .d.ts)
import { hasBinding, planDiskAlert, databaseFlag } from "../../../../scripts/partition-maintenance/gcloud-json.mjs";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-622";
const AC11 = `${SPEC}/acs/ac-11`;
const AC17 = `${SPEC}/acs/ac-17`;
const AC6 = `${SPEC}/acs/ac-6`;
const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
const SCRIPT = join(REPO_ROOT, "scripts", "partition-maintenance", "deploy-partition-job.sh");

const PROJECT = "memex-ai-prod";
const SA = `partition-maint-job@${PROJECT}.iam.gserviceaccount.com`;
const SCHED_SA = `partition-maint-scheduler@${PROJECT}.iam.gserviceaccount.com`;
const IAM_USER = `partition-maint-job@${PROJECT}.iam`;
const CH_A = `projects/${PROJECT}/notificationChannels/1111`;
const CH_B = `projects/${PROJECT}/notificationChannels/2222`;
const CH_OTHER = `projects/${PROJECT}/notificationChannels/9999`;
const ALERT_NAME = "memex-prod disk utilisation above 50% (spec-622)";
const DISK_METRIC = "cloudsql.googleapis.com/database/disk/utilization";
const SEP = "\u001f";

// ── fixtures ────────────────────────────────────────────────────────────────
const POLICY_85 = {
  name: `projects/${PROJECT}/alertPolicies/85pct`,
  displayName: "memex-prod disk > 85%",
  conditions: [
    {
      displayName: "disk utilization",
      conditionThreshold: {
        filter: `resource.type = "cloudsql_database" AND resource.labels.database_id = "${PROJECT}:memex-prod" AND metric.type = "${DISK_METRIC}"`,
        comparison: "COMPARISON_GT",
        thresholdValue: 0.85,
      },
    },
  ],
  notificationChannels: [CH_A, CH_B],
};
const POLICY_CPU = {
  name: `projects/${PROJECT}/alertPolicies/cpu`,
  displayName: "memex-prod CPU > 85%",
  conditions: [
    {
      conditionThreshold: {
        filter: `metric.type = "cloudsql.googleapis.com/database/cpu/utilization"`,
        comparison: "COMPARISON_GT",
        thresholdValue: 0.85,
      },
    },
  ],
  notificationChannels: [CH_OTHER],
};
// An 85% disk policy on a DIFFERENT instance whose id merely starts with ours. A
// substring match on `memex-ai-prod:memex-prod` would wrongly reuse its channel.
const CH_REPLICA = `projects/${PROJECT}/notificationChannels/7777`;
const POLICY_85_REPLICA = {
  name: `projects/${PROJECT}/alertPolicies/85pct-replica`,
  displayName: "memex-prod-replica disk > 85%",
  conditions: [
    {
      conditionThreshold: {
        filter: `resource.type = "cloudsql_database" AND resource.labels.database_id = "${PROJECT}:memex-prod-replica" AND metric.type = "${DISK_METRIC}"`,
        comparison: "COMPARISON_GT",
        thresholdValue: 0.85,
      },
    },
  ],
  notificationChannels: [CH_REPLICA],
};
const POLICY_50 = {
  name: `projects/${PROJECT}/alertPolicies/50pct`,
  displayName: ALERT_NAME,
  conditions: [{ conditionThreshold: { filter: `metric.type = "${DISK_METRIC}"`, thresholdValue: 0.5 } }],
  notificationChannels: [CH_A, CH_B],
};

function iamPolicy(bindings: Array<[string, string]>) {
  return JSON.stringify({ bindings: bindings.map(([role, member]) => ({ role, members: [member] })) });
}

// The fake gcloud. FIXTURE=existing|fresh decides whether describe calls find things.
const FAKE_GCLOUD = `#!/usr/bin/env bash
LOG="$FAKE_DIR/calls.log"
( IFS=$'\\x1f'; printf '%s\\n' "$*" ) >> "$LOG"
exists() { [ "\${FIXTURE:-fresh}" = "existing" ]; }
if [ -n "\${FAKE_DESCRIBE_ERROR:-}" ] && [[ "$*" == *describe* ]] && [[ "$*" != "sql instances describe"* ]]; then
  echo "ERROR: PERMISSION_DENIED: caller lacks permission (fake)" >&2; exit 1
fi
if [ -n "\${FAKE_BAD_POLICY:-}" ] && [[ "$*" == "projects get-iam-policy"* ]]; then echo "not json"; exit 0; fi
case "$*" in
  "builds submit"*)
    cfg=""; prev=""
    for a in "$@"; do [ "$prev" = "--config" ] && cfg="$a"; prev="$a"; done
    if [ -z "$cfg" ] || [ "$cfg" = "/dev/stdin" ]; then cat > "$FAKE_DIR/build-stdin.yaml"
    else cp "$cfg" "$FAKE_DIR/build-stdin.yaml"; fi
    exit 0 ;;
  "run jobs describe"*"--format=value(spec.template.spec.template.spec.containers[0].image)"*)
    echo "\${FAKE_JOB_IMAGE-us-east4-docker.pkg.dev/${PROJECT}/memex/memex-partition-maintenance:latest}"; exit 0 ;;
  "iam service-accounts describe"*|"secrets describe"*|"run jobs describe"*|"scheduler jobs describe"*)
    exists && exit 0; echo "NOT_FOUND (fake)" >&2; exit 1 ;;
  "secrets get-iam-policy"*)
    if exists; then cat "$FAKE_DIR/secret-policy.json"; else echo '{}'; fi; exit 0 ;;
  "projects get-iam-policy"*)
    if exists; then cat "$FAKE_DIR/project-policy-existing.json"; else cat "$FAKE_DIR/project-policy-fresh.json"; fi; exit 0 ;;
  "run jobs get-iam-policy"*)
    if exists; then cat "$FAKE_DIR/job-policy.json"; else echo '{}'; fi; exit 0 ;;
  "sql instances describe"*)
    # gcloud 558+ rejects --filter here; the script must read the flag from JSON.
    if [[ "$*" == *--filter* ]]; then echo "ERROR: (gcloud.sql.instances.describe) unrecognized arguments: --filter (fake)" >&2; exit 2; fi
    f="\${FAKE_IAM_FLAG-on}"
    if [ -n "$f" ]; then
      printf '{"settings":{"databaseFlags":[{"name":"log_min_duration_statement","value":"500"},{"name":"cloudsql.iam_authentication","value":"%s"}]}}\\n' "$f"
    else
      echo '{"settings":{"databaseFlags":[{"name":"log_min_duration_statement","value":"500"}]}}'
    fi
    exit 0 ;;
  "sql users list"*)
    echo postgres; echo memex_app; exists && echo "${IAM_USER}"; exit 0 ;;
  "monitoring policies list"*) cat "$FAKE_DIR/\${FAKE_POLICIES:-policies}.json"; exit 0 ;;
  "secrets versions list"*)
    [ -n "\${FAKE_SECRET_VERSIONS-1}" ] && echo "projects/p/secrets/s/versions/1"; exit 0 ;;
esac
exit 0
`;

let TMP: string;
let FAKE_DIR: string;
let BIN: string;

function bashExecutable(): string {
  if (process.platform !== "win32") return "bash";
  // NOT a bare "bash" on Windows: System32\\bash.exe (WSL) can precede Git Bash on PATH.
  const candidates = [
    process.env.GIT_BASH,
    "C:\\Program Files\\Git\\bin\\bash.exe",
    "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
  ].filter((p): p is string => !!p);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error("Git Bash not found; set GIT_BASH to bash.exe");
  return found;
}

/** A Windows path as Git Bash spells it; unchanged elsewhere. */
function posixPath(p: string): string {
  if (process.platform !== "win32") return p;
  return p.replace(/^([A-Za-z]):/, (_, d: string) => `/${d.toLowerCase()}`).replace(/\\/g, "/");
}

type Run = { status: number | null; stdout: string; stderr: string; calls: string[][]; buildYaml: string };

function runScript(env: Record<string, string>, args: string[] = ["prod"]): Run {
  rmSync(join(FAKE_DIR, "calls.log"), { force: true });
  rmSync(join(FAKE_DIR, "build-stdin.yaml"), { force: true });
  // PATH is prepended INSIDE bash so the fake wins over the real gcloud on every OS.
  const res = spawnSync(
    bashExecutable(),
    ["-c", 'export PATH="$FAKE_BIN:$PATH"; exec bash "$0" "$@"', posixPath(SCRIPT), ...args],
    {
      encoding: "utf-8",
      env: {
        ...process.env,
        FAKE_BIN: posixPath(BIN),
        FAKE_DIR: posixPath(FAKE_DIR),
        FIXTURE: "fresh",
        DRY_RUN: "",
        SKIP_SCHEDULER: "",
        UPDATE_IMAGE: "",
        IMAGE_ONLY: "",
        DB_AUTH: "",
        DISK_ALERT: "",
        PROJECT: "",
        INSTANCE: "",
        ...env,
      },
      timeout: 60_000,
    },
  );
  const logPath = join(FAKE_DIR, "calls.log");
  const calls = existsSync(logPath)
    ? readFileSync(logPath, "utf-8")
        .split("\n")
        .filter(Boolean)
        .map((l) => l.split(SEP))
    : [];
  const yamlPath = join(FAKE_DIR, "build-stdin.yaml");
  return {
    status: res.status,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
    calls,
    buildYaml: existsSync(yamlPath) ? readFileSync(yamlPath, "utf-8") : "",
  };
}

function find(calls: string[][], prefix: string[]): string[][] {
  return calls.filter((c) => prefix.every((p, i) => c[i] === p));
}
function flag(call: string[], name: string): string | undefined {
  const i = call.indexOf(name);
  return i >= 0 ? call[i + 1] : undefined;
}
const MUTATING = /^(create|update|delete|patch|add-iam-policy-binding|remove-iam-policy-binding|set-iam-policy|submit|execute|replace|deploy)$/;
function mutatingCalls(calls: string[][]): string[][] {
  return calls.filter((c) => c.slice(0, 4).some((w) => MUTATING.test(w)));
}

beforeAll(() => {
  TMP = mkdtempSync(join(tmpdir(), "pm-provision-"));
  FAKE_DIR = join(TMP, "fake");
  BIN = join(TMP, "bin");
  mkdirSync(FAKE_DIR);
  mkdirSync(BIN);
  writeFileSync(join(BIN, "gcloud"), FAKE_GCLOUD.replace(/\r\n/g, "\n"));
  chmodSync(join(BIN, "gcloud"), 0o755);
  writeFileSync(join(FAKE_DIR, "policies.json"), JSON.stringify([POLICY_CPU, POLICY_85_REPLICA, POLICY_85]));
  writeFileSync(join(FAKE_DIR, "policies-with-50.json"), JSON.stringify([POLICY_CPU, POLICY_85, POLICY_50]));
  writeFileSync(join(FAKE_DIR, "policies-no-85.json"), JSON.stringify([POLICY_CPU]));
  writeFileSync(join(FAKE_DIR, "secret-policy.json"), iamPolicy([["roles/secretmanager.secretAccessor", `serviceAccount:${SA}`]]));
  writeFileSync(join(FAKE_DIR, "job-policy.json"), iamPolicy([["roles/run.invoker", `serviceAccount:${SCHED_SA}`]]));
  writeFileSync(join(FAKE_DIR, "project-policy-fresh.json"), iamPolicy([["roles/owner", "user:someone@example.com"]]));
  writeFileSync(
    join(FAKE_DIR, "project-policy-existing.json"),
    iamPolicy([
      ["roles/owner", "user:someone@example.com"],
      ["roles/cloudsql.client", `serviceAccount:${SA}`],
      ["roles/cloudsql.instanceUser", `serviceAccount:${SA}`],
    ]),
  );
});

afterAll(() => {
  if (TMP) rmSync(TMP, { recursive: true, force: true });
});

describe("spec-622 ac-11: a fresh prod project is provisioned with the right shape", () => {
  let run: Run;
  beforeAll(() => {
    run = runScript({ FIXTURE: "fresh" });
  });

  it("the script succeeds against the fake", () => {
    tagAc(AC11);
    expect(run.status, run.stderr).toBe(0);
  });

  it("the trigger fires once a day at 01:00 UTC, via the scheduler SA, on this job's run URI", () => {
    tagAc(AC11);
    const [sched] = find(run.calls, ["scheduler", "jobs", "create", "http"]);
    expect(sched).toBeDefined();
    expect(flag(sched, "--schedule")).toBe("0 1 * * *");
    expect(flag(sched, "--time-zone")).toBe("Etc/UTC");
    expect(flag(sched, "--oauth-service-account-email")).toBe(SCHED_SA);
    expect(flag(sched, "--uri")).toBe(
      `https://us-east4-run.googleapis.com/apis/run.googleapis.com/v1/namespaces/${PROJECT}/jobs/memex-partition-maintenance:run`,
    );
  });

  it("the job allows at most 2 task retries, attaches the instance, and runs as the job SA with IAM DB auth", () => {
    tagAc(AC11);
    const [job] = find(run.calls, ["run", "jobs", "create", "memex-partition-maintenance"]);
    expect(job).toBeDefined();
    expect(flag(job, "--max-retries")).toBe("2");
    expect(flag(job, "--service-account")).toBe(SA);
    expect(flag(job, "--set-cloudsql-instances")).toBe(`${PROJECT}:us-east4:memex-prod`);
    expect(flag(job, "--task-timeout")).toMatch(/^\d+s$/);
    const envVars = flag(job, "--set-env-vars") ?? "";
    expect(envVars.split(",")).toEqual(
      expect.arrayContaining([
        "MAINT_ENV=prod",
        "MAX_RETRIES=2",
        "MAINT_DEADLINE_SECONDS=540",
        `DB_IAM_USER=${IAM_USER}`,
        `CLOUDSQL_CONNECTION_NAME=${PROJECT}:us-east4:memex-prod`,
      ]),
    );
    // Retention is a code constant in the script (round-2 R4): the job must not carry a knob
    // that runWithOverrides or a deployer's shell could turn.
    expect(envVars).not.toContain("TEST_EVENTS_RETENTION_DAYS");
    expect(readFileSync(SCRIPT, "utf-8")).not.toContain("TEST_EVENTS_RETENTION_DAYS");
    // Its secrets are the Slack webhook and nothing else in IAM mode.
    expect(flag(job, "--set-secrets")).toBe("SLACK_WEBHOOK_PROD=slack-webhook-prod:latest");
  });

  it("the job SA's grants are least-privilege: cloudsql.client + instanceUser on the project, accessor on its own secret", () => {
    tagAc(AC11);
    expect(find(run.calls, ["iam", "service-accounts", "create", "partition-maint-job"])).toHaveLength(1);
    expect(find(run.calls, ["iam", "service-accounts", "create", "partition-maint-scheduler"])).toHaveLength(1);

    const projectGrants = find(run.calls, ["projects", "add-iam-policy-binding", PROJECT]);
    expect(projectGrants.map((c) => flag(c, "--member"))).toEqual([`serviceAccount:${SA}`, `serviceAccount:${SA}`]);
    expect(projectGrants.map((c) => flag(c, "--role")).sort()).toEqual(["roles/cloudsql.client", "roles/cloudsql.instanceUser"]);

    const secretGrants = find(run.calls, ["secrets", "add-iam-policy-binding"]);
    expect(secretGrants.map((c) => c[2])).toEqual(["slack-webhook-prod"]);
    expect(flag(secretGrants[0], "--member")).toBe(`serviceAccount:${SA}`);
    expect(flag(secretGrants[0], "--role")).toBe("roles/secretmanager.secretAccessor");

    // The scheduler SA gets run.invoker on THIS job only — never a project-level role.
    const jobGrants = find(run.calls, ["run", "jobs", "add-iam-policy-binding", "memex-partition-maintenance"]);
    expect(jobGrants).toHaveLength(1);
    expect(flag(jobGrants[0], "--member")).toBe(`serviceAccount:${SCHED_SA}`);
    expect(flag(jobGrants[0], "--role")).toBe("roles/run.invoker");
    expect(projectGrants.some((c) => (flag(c, "--member") ?? "").includes("scheduler"))).toBe(false);

    // No broad role anywhere.
    const roles = run.calls.map((c) => flag(c, "--role")).filter(Boolean);
    for (const r of roles) expect(r).not.toMatch(/owner|editor|admin|cloudsql\.(admin|editor)/i);
  });

  it("creates the Cloud SQL IAM database user for the job SA and prints the DB grant to run by hand", () => {
    tagAc(AC11);
    const [user] = find(run.calls, ["sql", "users", "create", IAM_USER]);
    expect(user).toBeDefined();
    expect(flag(user, "--type")).toBe("cloud_iam_service_account");
    expect(flag(user, "--instance")).toBe("memex-prod");
    // R2: the login holds nothing until the script's SET ROLE — no inherited privileges.
    expect(run.stdout).toContain(`GRANT test_events_owner TO "${IAM_USER}" WITH INHERIT FALSE, SET TRUE;`);
    expect(run.stdout).not.toMatch(/GRANT test_events_owner TO "[^"]+";/);
  });

  it("builds the job image from the repo root with this directory's Dockerfile", () => {
    tagAc(AC11);
    expect(find(run.calls, ["builds", "submit"])).toHaveLength(1);
    expect(run.buildYaml).toContain("scripts/partition-maintenance/Dockerfile");
    expect(run.buildYaml).toContain(`us-east4-docker.pkg.dev/${PROJECT}/memex/memex-partition-maintenance`);
  });

  it("passes the build config as a file, never /dev/stdin, and removes the file afterwards", () => {
    // gcloud on Windows cannot read /dev/stdin ("Unable to read file [/proc/self/fd/0]"):
    // operations spec-50's first int run stopped there. A temp file works on every platform.
    tagAc(AC11);
    const [submit] = find(run.calls, ["builds", "submit"]);
    const config = flag(submit, "--config");
    expect(config).toBeTruthy();
    expect(config).not.toBe("/dev/stdin");
    expect(existsSync(config as string)).toBe(false);
  });

  it("never reads, wires or names the migration user's credential", () => {
    tagAc(AC11);
    expect(readFileSync(SCRIPT, "utf-8")).not.toContain("memex-prod-db-password");
    expect(JSON.stringify(run.calls)).not.toContain("memex-prod-db-password");
    expect(run.stdout + run.stderr).not.toContain("memex-prod-db-password");
  });

  it("never patches the Cloud SQL instance (a flag change can restart prod)", () => {
    tagAc(AC11);
    expect(find(run.calls, ["sql", "instances", "patch"])).toHaveLength(0);
    expect(run.calls.some((c) => c.includes("--database-flags"))).toBe(false);
  });

  it("closes with the checklist: secrets to seed, the grant, a manual execute, and the change record [per std-56]", () => {
    tagAc(AC11);
    expect(run.stdout).toContain("gcloud secrets versions add slack-webhook-prod");
    expect(run.stdout).toContain("gcloud run jobs execute memex-partition-maintenance");
    expect(run.stdout).toMatch(/operations Memex/);
    // A job built before 0181 runs a script that predates the partition schema.
    expect(run.stdout).toMatch(/provisioned before migration 0181.*UPDATE_IMAGE=1/s);
  });
});

describe("spec-622 ac-17 / ac-6: the 50% disk alert reuses the 85% policy's channels", () => {
  let run: Run;
  beforeAll(() => {
    run = runScript({ FIXTURE: "fresh" });
  });

  it("creates one policy on memex-prod disk utilisation > 0.5, notifying exactly the 85% policy's channels", () => {
    tagAc(AC17);
    tagAc(AC6);
    const creates = find(run.calls, ["monitoring", "policies", "create"]);
    expect(creates).toHaveLength(1);
    const [c] = creates;
    expect(flag(c, "--display-name")).toBe(ALERT_NAME);
    expect(flag(c, "--if")).toBe("> 0.5");
    const filter = flag(c, "--condition-filter") ?? "";
    expect(filter).toContain(`metric.type = "${DISK_METRIC}"`);
    expect(filter).toContain(`resource.labels.database_id = "${PROJECT}:memex-prod"`);
    // Discovered at run time from the 85% policy — not the CPU policy's channel, not hardcoded.
    expect((flag(c, "--notification-channels") ?? "").split(",").sort()).toEqual([CH_A, CH_B]);
    expect(readFileSync(SCRIPT, "utf-8")).not.toMatch(/notificationChannels\/\d+/);
  });

  it("stops before changing anything when no 85% disk policy exists", () => {
    tagAc(AC17);
    const r = runScript({ FIXTURE: "fresh", FAKE_POLICIES: "policies-no-85" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/85%/);
    expect(mutatingCalls(r.calls)).toEqual([]);
  });

  it("int skips the disk alert by default (dec-6 scopes it to memex-prod)", () => {
    tagAc(AC17);
    const r = runScript({ FIXTURE: "fresh", FAKE_POLICIES: "policies-no-85" }, ["int"]);
    expect(r.status, r.stderr).toBe(0);
    expect(find(r.calls, ["monitoring", "policies", "create"])).toHaveLength(0);
    const [job] = find(r.calls, ["run", "jobs", "create", "memex-partition-maintenance"]);
    expect(flag(job, "--set-cloudsql-instances")).toBe("memex-ai-int:us-east4:memex-mvp");
    expect(flag(job, "--set-secrets")).toBe("SLACK_WEBHOOK_INT=slack-webhook-int:latest");
  });

  it("planDiskAlert matches on the disk metric and a 0.85 threshold, scoped to the instance", () => {
    tagAc(AC17);
    const opts = { displayName: ALERT_NAME, metric: DISK_METRIC, threshold: 0.85, databaseId: `${PROJECT}:memex-prod` };
    expect(planDiskAlert([POLICY_CPU, POLICY_85], opts)).toEqual({ existing: null, channels: [CH_A, CH_B] });
    expect(planDiskAlert([POLICY_CPU, POLICY_85, POLICY_50], opts).existing).toBe(POLICY_50.name);
    expect(planDiskAlert([POLICY_CPU], opts)).toEqual({ existing: null, channels: [] });
    // An 85% disk policy on ANOTHER instance does not count.
    expect(planDiskAlert([POLICY_85], { ...opts, databaseId: `${PROJECT}:other` }).channels).toEqual([]);
    // Nor one whose instance id merely STARTS with ours: the match is exact, closing quote included.
    expect(planDiskAlert([POLICY_85_REPLICA], opts).channels).toEqual([]);
    expect(planDiskAlert([POLICY_85_REPLICA, POLICY_85], opts).channels).toEqual([CH_A, CH_B]);
    // …and the replica's own run would find only its own channel.
    expect(planDiskAlert([POLICY_85_REPLICA, POLICY_85], { ...opts, databaseId: `${PROJECT}:memex-prod-replica` }).channels).toEqual([
      CH_REPLICA,
    ]);
  });
});

describe("spec-622 ac-11 / ac-17: re-running against a provisioned project changes nothing", () => {
  it("with every resource existing, no create/update/add-iam-policy-binding (or build) is issued", () => {
    tagAc(AC11);
    tagAc(AC17);
    const r = runScript({ FIXTURE: "existing", FAKE_POLICIES: "policies-with-50" });
    expect(r.status, r.stderr).toBe(0);
    expect(mutatingCalls(r.calls)).toEqual([]);
    // It did look: the reads ran.
    expect(find(r.calls, ["run", "jobs", "describe"]).length).toBeGreaterThan(0);
    expect(find(r.calls, ["monitoring", "policies", "list"]).length).toBeGreaterThan(0);
  });

  it("hasBinding reads a role/member pair out of an IAM policy", () => {
    tagAc(AC11);
    const policy = JSON.parse(iamPolicy([["roles/run.invoker", `serviceAccount:${SCHED_SA}`]]));
    expect(hasBinding(policy, "roles/run.invoker", `serviceAccount:${SCHED_SA}`)).toBe(true);
    expect(hasBinding(policy, "roles/run.invoker", `serviceAccount:${SA}`)).toBe(false);
    expect(hasBinding({}, "roles/run.invoker", `serviceAccount:${SCHED_SA}`)).toBe(false);
  });
});

describe("spec-622 ac-11: guards", () => {
  it("DRY_RUN=1 issues no mutating gcloud call but prints each one", () => {
    tagAc(AC11);
    const r = runScript({ FIXTURE: "fresh", DRY_RUN: "1" });
    expect(r.status, r.stderr).toBe(0);
    expect(mutatingCalls(r.calls)).toEqual([]);
    // Every mutation a real run would make is printed — bindings included.
    const real = runScript({ FIXTURE: "fresh" });
    const printed = r.stdout.split("\n").filter((l) => l.startsWith("[dry-run] gcloud "));
    expect(printed).toHaveLength(mutatingCalls(real.calls).length);
    expect(r.stdout).toContain("[dry-run] gcloud run jobs create memex-partition-maintenance");
    expect(r.stdout).toContain("[dry-run] gcloud monitoring policies create");
    expect(r.stdout).toContain("[dry-run] gcloud projects add-iam-policy-binding");
    expect(r.stdout).toContain("[dry-run] gcloud run jobs add-iam-policy-binding");
    expect(r.stdout).toContain("nothing was changed");
  });

  it("stops before changing anything when cloudsql.iam_authentication is off, pointing at the fallback", () => {
    tagAc(AC11);
    const r = runScript({ FIXTURE: "fresh", FAKE_IAM_FLAG: "" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("cloudsql.iam_authentication");
    expect(r.stderr).toContain("DB_AUTH=password");
    expect(mutatingCalls(r.calls)).toEqual([]);
  });

  it("the password fallback wires the job's own DB-URL secret, and skips the IAM user and instanceUser role", () => {
    tagAc(AC11);
    const r = runScript({ FIXTURE: "fresh", FAKE_IAM_FLAG: "", DB_AUTH: "password" });
    expect(r.status, r.stderr).toBe(0);
    const [job] = find(r.calls, ["run", "jobs", "create", "memex-partition-maintenance"]);
    expect((flag(job, "--set-secrets") ?? "").split(",").sort()).toEqual([
      "DATABASE_URL=partition-maint-db-url:latest",
      "SLACK_WEBHOOK_PROD=slack-webhook-prod:latest",
    ]);
    expect(flag(job, "--set-env-vars")).not.toContain("DB_IAM_USER");
    expect(find(r.calls, ["sql", "users", "create"])).toHaveLength(0);
    const roles = find(r.calls, ["projects", "add-iam-policy-binding"]).map((c) => flag(c, "--role"));
    expect(roles).toEqual(["roles/cloudsql.client"]);
    expect(find(r.calls, ["secrets", "add-iam-policy-binding"]).map((c) => c[2]).sort()).toEqual([
      "partition-maint-db-url",
      "slack-webhook-prod",
    ]);
    // The LOGIN role's password is set with psql's \password (a SCRAM verifier is sent),
    // never typed into SQL in plaintext where it would land in history and logs.
    expect(r.stdout).toContain("\\password partition_maint");
    expect(r.stdout).toContain("CREATE ROLE partition_maint LOGIN;");
    expect(r.stdout).toContain('GRANT test_events_owner TO "partition_maint" WITH INHERIT FALSE, SET TRUE;');
    expect(r.stdout).not.toMatch(/GRANT test_events_owner TO "?partition_maint"?;/);
    expect(r.stdout).not.toMatch(/PASSWORD\s+'/i);
  });

  it("stops before the job when the env's webhook secret has no enabled version", () => {
    tagAc(AC11);
    const r = runScript({ FIXTURE: "existing", FAKE_POLICIES: "policies-with-50", FAKE_SECRET_VERSIONS: "" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("slack-webhook-prod");
    expect(r.stderr).toMatch(/no enabled version/);
    expect(r.stderr).toContain("gcloud secrets versions add slack-webhook-prod");
    const versionReads = find(r.calls, ["secrets", "versions", "list", "slack-webhook-prod"]);
    expect(versionReads).toHaveLength(1);
    expect(flag(versionReads[0], "--filter")).toBe("state=ENABLED");
  });

  it("a SKIP_SCHEDULER=1 first pass may create the empty secret, then stops with the seeding step before the job", () => {
    tagAc(AC11);
    const r = runScript({ FIXTURE: "fresh", SKIP_SCHEDULER: "1", FAKE_SECRET_VERSIONS: "" }, ["int"]);
    expect(r.status, r.stderr).toBe(0);
    expect(find(r.calls, ["secrets", "create", "slack-webhook-int"])).toHaveLength(1);
    expect(r.stdout).toContain("gcloud secrets versions add slack-webhook-int --project memex-ai-int");
    expect(find(r.calls, ["builds", "submit"])).toHaveLength(0);
    expect(find(r.calls, ["run", "jobs", "create"])).toHaveLength(0);
    expect(find(r.calls, ["scheduler", "jobs", "create"])).toHaveLength(0);
  });

  it("int's checklist says its webhook secret is new and used by nothing else (not the canary's)", () => {
    tagAc(AC11);
    const r = runScript({ FIXTURE: "fresh", FAKE_POLICIES: "policies-no-85" }, ["int"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/slack-webhook-int is new in memex-ai-int/);
    expect(r.stdout).toMatch(/nothing else uses it/);
    expect(r.stdout).not.toContain("canary uses the same webhook");
  });

  it("SKIP_SCHEDULER=1 leaves the schedule (and its invoker grant) uncreated", () => {
    tagAc(AC11);
    const r = runScript({ FIXTURE: "fresh", SKIP_SCHEDULER: "1" });
    expect(r.status, r.stderr).toBe(0);
    expect(find(r.calls, ["scheduler", "jobs", "create"])).toHaveLength(0);
    expect(find(r.calls, ["run", "jobs", "add-iam-policy-binding"])).toHaveLength(0);
  });

  it("a describe that fails for any reason other than NOT_FOUND stops the run instead of creating", () => {
    tagAc(AC11);
    const r = runScript({ FIXTURE: "fresh", FAKE_DESCRIBE_ERROR: "1" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("PERMISSION_DENIED");
    expect(mutatingCalls(r.calls)).toEqual([]);
  });

  it('an unreadable IAM policy stops the run instead of being read as "binding absent"', () => {
    tagAc(AC11);
    const r = runScript({ FIXTURE: "existing", FAKE_POLICIES: "policies-with-50", FAKE_BAD_POLICY: "1" });
    expect(r.status).not.toBe(0);
    expect(find(r.calls, ["projects", "add-iam-policy-binding"])).toHaveLength(0);
  });

  it("refuses an unknown environment", () => {
    tagAc(AC11);
    const r = runScript({}, ["staging"]);
    expect(r.status).not.toBe(0);
    expect(r.calls).toEqual([]);
  });
});

// spec-692 issue-2 / operations spec-118: the prod image rebuild had to be done by hand,
// because the IAM pre-flight failed on gcloud 558 and UPDATE_IMAGE=1 needs actAs, which
// the operate tier lacks. These pin the two fixes.
describe("spec-692 issue-2: the image ships under the operate tier", () => {
  it("reads cloudsql.iam_authentication from JSON, never with --filter (gcloud 558+ rejects it)", () => {
    const r = runScript({ FIXTURE: "existing", FAKE_POLICIES: "policies-with-50" });
    expect(r.status, r.stderr).toBe(0);
    const [describe] = find(r.calls, ["sql", "instances", "describe"]);
    expect(describe).toBeDefined();
    expect(describe).toContain("--format=json");
    expect(describe.some((a) => a.startsWith("--filter"))).toBe(false);
    expect(r.stdout).toContain("cloudsql.iam_authentication=on");
  });

  it("databaseFlag reads one flag out of an instance, empty when unset", () => {
    const inst = { settings: { databaseFlags: [{ name: "a", value: "1" }, { name: "cloudsql.iam_authentication", value: "on" }] } };
    expect(databaseFlag(inst, "cloudsql.iam_authentication")).toBe("on");
    expect(databaseFlag(inst, "missing")).toBe("");
    expect(databaseFlag({}, "cloudsql.iam_authentication")).toBe("");
  });

  it("IMAGE_ONLY=1 builds the image and makes no other call but reading the job's image", () => {
    const r = runScript({ FIXTURE: "existing", IMAGE_ONLY: "1" });
    expect(r.status, r.stderr).toBe(0);
    expect(mutatingCalls(r.calls).map((c) => c.slice(0, 2).join(" "))).toEqual(["builds submit"]);
    expect(r.calls.map((c) => c.slice(0, 2).join(" "))).toEqual(["run jobs", "builds submit"]);
    expect(r.calls[0][2]).toBe("describe");
    expect(find(r.calls, ["run", "jobs", "update"])).toHaveLength(0);
    expect(r.buildYaml).toContain(`us-east4-docker.pkg.dev/${PROJECT}/memex/memex-partition-maintenance:latest`);
    expect(r.stdout).toContain("gcloud run jobs execute memex-partition-maintenance");
  });

  it("IMAGE_ONLY=1 refuses, changing nothing, when the job pins a digest (a build would not reach it)", () => {
    const r = runScript({
      FIXTURE: "existing",
      IMAGE_ONLY: "1",
      FAKE_JOB_IMAGE: `us-east4-docker.pkg.dev/${PROJECT}/memex/memex-partition-maintenance@sha256:abc`,
    });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("UPDATE_IMAGE=1");
    expect(mutatingCalls(r.calls)).toEqual([]);
  });

  it("IMAGE_ONLY=1 with DRY_RUN=1 prints the build and runs nothing", () => {
    const r = runScript({ FIXTURE: "existing", IMAGE_ONLY: "1", DRY_RUN: "1" });
    expect(r.status, r.stderr).toBe(0);
    expect(mutatingCalls(r.calls)).toEqual([]);
    expect(r.stdout).toContain("[dry-run] gcloud builds submit");
  });
});
