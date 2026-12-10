// spec-676 t-4 — how the stale-test-name prune is run: the shared job entrypoint, the image,
// the provisioning script and the deploy step.
//
// The prune reuses the partition job's machinery (spec-622) rather than growing its own:
// the same image and entrypoint (scripts/partition-maintenance/run-job.mjs), selected by
// MAINT_TASK. These tests pin that the selection is a closed list, that the partition job's
// behaviour is unchanged when MAINT_TASK is absent, and that everything the new job needs is
// actually in the image and in the scripts that provision and run it.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";
// @ts-expect-error - untyped job entrypoint script (no .d.ts)
import { TASKS, buildFailureMessage, runJob } from "../../../../scripts/partition-maintenance/run-job.mjs";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-676";
const AC16 = `${SPEC}/acs/ac-16`;
const AC17 = `${SPEC}/acs/ac-17`;
const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
const PM_DIR = join(REPO_ROOT, "scripts", "partition-maintenance");
const PRUNE_SCRIPT = join(REPO_ROOT, "packages", "server", "scripts", "prune-stale-test-names.mjs");
const PARTITION_SCRIPT = join(REPO_ROOT, "packages", "server", "scripts", "maintain-test-events-partitions.mjs");
const PROVISION = join(PM_DIR, "deploy-prune-job.sh");
const SEP = "\u001f";

type Spawned = { script: string | undefined; env: Record<string, string | undefined> };

function job(extraEnv: Record<string, string | undefined>, code = 0) {
  const spawned: Spawned[] = [];
  const posts: string[] = [];
  const run = () =>
    runJob({
      env: {
        MAINT_ENV: "int",
        MAX_RETRIES: "2",
        CLOUD_RUN_TASK_ATTEMPT: "2",
        DATABASE_URL: ["postgresql", "//partition_maint:pw-for-a-fixture@/memex"].join(":"),
        CLOUDSQL_CONNECTION_NAME: "memex-ai-int:us-east4:memex-mvp",
        SLACK_WEBHOOK_INT: "http://127.0.0.1:1/hook",
        ...extraEnv,
      },
      fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({}) }),
      spawnScript: async (env: Record<string, string | undefined>, _opts: unknown, script?: string) => {
        spawned.push({ script, env });
        return { code, stdout: "", stderr: code === 0 ? "" : "Error: boom" };
      },
      post: async (_webhook: string, text: string) => {
        posts.push(text);
        return true;
      },
      log: () => {},
    });
  return { run, spawned, posts };
}

describe("spec-676 t-4: one entrypoint, two maintenance jobs", () => {
  it("MAINT_TASK=prune-stale-test-names runs the prune script, with the same identity handling", async () => {
    tagAc(AC16);
    const j = job({ MAINT_TASK: "prune-stale-test-names" });
    expect(await j.run()).toEqual({ exitCode: 0, posted: false });
    expect(j.spawned).toHaveLength(1);
    expect(j.spawned[0].script).toBe(PRUNE_SCRIPT);
    expect(existsSync(PRUNE_SCRIPT)).toBe(true);
    expect(j.spawned[0].env.CLOUD_SQL_SOCKET).toBe("/cloudsql/memex-ai-int:us-east4:memex-mvp");
  });

  it("with MAINT_TASK absent or empty it is still the partition job", async () => {
    tagAc(AC16);
    for (const extra of [{}, { MAINT_TASK: "" }, { MAINT_TASK: "partitions" }]) {
      const j = job(extra);
      await j.run();
      expect(j.spawned[0].script).toBe(PARTITION_SCRIPT);
    }
  });

  it("any other MAINT_TASK is a config failure: nothing is run, and the final attempt says so", async () => {
    tagAc(AC16);
    for (const bad of ["prune", "constructor", "../../etc/passwd", "partitions;prune-stale-test-names"]) {
      const j = job({ MAINT_TASK: bad });
      expect(await j.run()).toEqual({ exitCode: 1, posted: true });
      expect(j.spawned).toHaveLength(0);
      expect(j.posts[0]).toContain("MAINT_TASK must be one of partitions, prune-stale-test-names");
    }
  });

  it("the task list is closed: exactly the two scripts, both present", () => {
    tagAc(AC16);
    expect(Object.keys(TASKS)).toEqual(["partitions", "prune-stale-test-names"]);
    expect(Object.isFrozen(TASKS)).toBe(true);
    for (const t of Object.values(TASKS) as Array<{ script: string }>) expect(existsSync(t.script)).toBe(true);
  });

  it("a failed prune is reported as a prune, not as partition maintenance", async () => {
    tagAc(AC17);
    const j = job({ MAINT_TASK: "prune-stale-test-names" }, 1);
    expect(await j.run()).toEqual({ exitCode: 1, posted: true });
    expect(j.posts[0]).toContain("*stale test-name prune failed — int*");
    expect(j.posts[0]).not.toContain("partition maintenance");
    expect(j.posts[0]).not.toContain("disk is filling");
    // The partition job's message is word for word what it was.
    const partition = buildFailureMessage({ env: "prod", exitCode: 1, attempt: 2, maxRetries: 2, resultLine: null, stderr: "" });
    expect(partition).toContain("🚨 *test_events partition maintenance failed — prod*");
    expect(partition).toContain("The next scheduled run is 01:00 UTC. If the disk is filling, see std-56.");
  });
});

describe("spec-676 t-4: the image and the scripts that run it", () => {
  const DOCKERFILE = readFileSync(join(PM_DIR, "Dockerfile"), "utf-8");

  it("the job image carries the prune script at the path the entrypoint resolves, and everything it imports", () => {
    tagAc(AC16);
    expect(DOCKERFILE).toMatch(
      /^COPY packages\/server\/scripts\/prune-stale-test-names\.mjs \.\/packages\/server\/scripts\/prune-stale-test-names\.mjs$/m,
    );
    const script = readFileSync(PRUNE_SCRIPT, "utf-8");
    const imports = [...script.matchAll(/^\s*import\s[^;]*?from\s+["']([^"']+)["']/gm)].map((m) => m[1]);
    // `postgres` is the image's one dependency; a relative import would need its own COPY.
    expect(imports).toEqual(["postgres"]);
  });

  it("the rule is a code constant: no environment variable can shorten the 30 days", () => {
    tagAc(AC16);
    const script = readFileSync(PRUNE_SCRIPT, "utf-8");
    expect(script).toMatch(/^const RULE_DAYS = 30;$/m);
    expect(script).not.toMatch(/process\.env\.[A-Z_]*(RULE|DAYS|RETENTION)/);
    // The two knobs that exist can only lower their bound.
    expect(script).toMatch(/^const BATCH_SIZE = clampDown\(process\.env\.PRUNE_BATCH_SIZE, BATCH_SIZE_MAX\);$/m);
    expect(script).toMatch(/^const MAX_BATCHES = clampDown\(process\.env\.PRUNE_MAX_BATCHES, MAX_BATCHES_MAX\);$/m);
  });

  it("deploy.sh runs the prune as a dry run only, after partition maintenance, and never fatally", () => {
    tagAc(AC17);
    const deploy = readFileSync(join(REPO_ROOT, "packages", "server", "deploy.sh"), "utf-8");
    const lines = deploy.split(/\r?\n/).filter((l) => !/^\s*#/.test(l) && l.includes("prune-stale-test-names.mjs"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^if ! DATABASE_URL="\$\{DB_URL\}" node "\$\{PKG_DIR\}\/scripts\/prune-stale-test-names\.mjs" --dry-run; then$/);
    expect(deploy.indexOf("prune-stale-test-names.mjs\" --dry-run")).toBeGreaterThan(
      deploy.indexOf('node "${PKG_DIR}/scripts/maintain-test-events-partitions.mjs"'),
    );
  });

  it("the self-hosted image and maintenance loop run the prune beside partition upkeep", () => {
    tagAc(AC16);
    expect(readFileSync(join(REPO_ROOT, "Dockerfile.selfhost"), "utf-8")).toContain("packages/server/scripts/prune-stale-test-names.mjs");
    const compose = readFileSync(join(REPO_ROOT, "docker-compose.selfhost.yml"), "utf-8");
    expect(compose).toMatch(/node scripts\/maintain-test-events-partitions\.mjs; node scripts\/prune-stale-test-names\.mjs; sleep 86400/);
  });
});

// ── provisioning: the REAL script, a FAKE gcloud first on PATH ────────────────────────

const PROJECT = "memex-ai-int";
const SA = `partition-maint-job@${PROJECT}.iam.gserviceaccount.com`;
const SCHED_SA = `partition-maint-scheduler@${PROJECT}.iam.gserviceaccount.com`;

// FIXTURE: `fresh` = the partition job exists, the prune job and its schedule do not.
//          `existing` = everything exists and is bound.  `bare` = not even the partition job.
const FAKE_GCLOUD = `#!/usr/bin/env bash
( IFS=$'\\x1f'; printf '%s\\n' "$*" ) >> "$FAKE_DIR/calls.log"
case "$*" in
  "run jobs describe memex-partition-maintenance "*"--format"*)
    [ "\${FIXTURE}" = "bare" ] && { echo "NOT_FOUND (fake)" >&2; exit 1; }
    echo "us-east4-docker.pkg.dev/${PROJECT}/memex/memex-partition-maintenance:latest"; exit 0 ;;
  "run jobs describe memex-partition-maintenance "*)
    [ "\${FIXTURE}" = "bare" ] && { echo "NOT_FOUND (fake)" >&2; exit 1; }; exit 0 ;;
  "iam service-accounts describe"*)
    [ "\${FIXTURE}" = "bare" ] && { echo "NOT_FOUND (fake)" >&2; exit 1; }; exit 0 ;;
  "run jobs describe memex-stale-test-name-prune "*|"scheduler jobs describe"*)
    [ "\${FIXTURE}" = "existing" ] && exit 0; echo "NOT_FOUND (fake)" >&2; exit 1 ;;
  "run jobs get-iam-policy"*)
    if [ "\${FIXTURE}" = "existing" ]; then
      echo '{"bindings":[{"role":"roles/run.invoker","members":["serviceAccount:${SCHED_SA}"]}]}'
    else echo '{}'; fi; exit 0 ;;
esac
exit 0
`;

describe("spec-676 t-4: provisioning the scheduled prune job", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "s676-prov-"));
    writeFileSync(join(dir, "gcloud"), FAKE_GCLOUD);
    chmodSync(join(dir, "gcloud"), 0o755);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function provision(fixture: "fresh" | "existing" | "bare", env: Record<string, string> = {}, args = ["int"]) {
    const log = join(dir, "calls.log");
    rmSync(log, { force: true });
    const res = spawnSync("bash", [PROVISION, ...args], {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, FAKE_DIR: dir, FIXTURE: fixture, DB_AUTH: "password", ...env },
      encoding: "utf-8",
    });
    const calls = existsSync(log)
      ? readFileSync(log, "utf-8").split("\n").filter(Boolean).map((l) => l.split(SEP).join(" "))
      : [];
    const mutating = calls.filter((c) => /\b(create|update|add-iam-policy-binding|delete|submit|execute|deploy)\b/.test(c));
    return { ...res, calls, mutating };
  }

  it("creates the job from the partition job's image, as its service account, with MAINT_TASK set, then the schedule", () => {
    tagAc(AC16);
    const r = provision("fresh");
    expect(r.status, r.stderr).toBe(0);
    const create = r.mutating.find((c) => c.startsWith("run jobs create memex-stale-test-name-prune "));
    expect(create).toBeDefined();
    expect(create).toContain(`--image us-east4-docker.pkg.dev/${PROJECT}/memex/memex-partition-maintenance:latest`);
    expect(create).toContain(`--service-account ${SA}`);
    expect(create).toContain("MAINT_TASK=prune-stale-test-names");
    expect(create).toContain("MAINT_ENV=int");
    expect(create).toContain("--max-retries 2");
    expect(create).toContain("--set-cloudsql-instances memex-ai-int:us-east4:memex-mvp");
    expect(create).toContain("DATABASE_URL=partition-maint-db-url:latest");
    // Never the migration user's credential.
    expect(r.calls.join("\n")).not.toContain("db-password");
    const bind = r.mutating.find((c) => c.startsWith("run jobs add-iam-policy-binding memex-stale-test-name-prune "));
    expect(bind).toContain(`serviceAccount:${SCHED_SA}`);
    expect(bind).toContain("roles/run.invoker");
    const sched = r.mutating.find((c) => c.startsWith("scheduler jobs create http memex-stale-test-name-prune-daily "));
    expect(sched).toContain("--schedule 30 1 * * *");
    expect(sched).toContain("--time-zone Etc/UTC");
    expect(sched).toContain(`jobs/memex-stale-test-name-prune:run`);
    // It builds no image and touches nothing of the partition job's.
    expect(r.mutating.some((c) => c.startsWith("builds submit"))).toBe(false);
    expect(r.mutating.some((c) => /memex-partition-maintenance(?!:latest)\b/.test(c) && !c.includes("--image"))).toBe(false);
    // The DB grant is printed for an operator, never run.
    expect(r.stdout).toContain('GRANT test_name_pruner TO "partition_maint" WITH INHERIT FALSE, SET TRUE;');
  });

  it("DRY_RUN=1 prints every change and makes none", () => {
    tagAc(AC16);
    const r = provision("fresh", { DRY_RUN: "1" });
    expect(r.status, r.stderr).toBe(0);
    expect(r.mutating).toEqual([]);
    expect(r.stdout).toContain("[dry-run] gcloud run jobs create memex-stale-test-name-prune");
    expect(r.stdout).toContain("[dry-run] gcloud scheduler jobs create http memex-stale-test-name-prune-daily");
  });

  it("is idempotent: against a provisioned environment it changes nothing", () => {
    tagAc(AC16);
    const r = provision("existing");
    expect(r.status, r.stderr).toBe(0);
    expect(r.mutating).toEqual([]);
  });

  it("SKIP_SCHEDULER=1 creates the job and no schedule", () => {
    tagAc(AC16);
    const r = provision("fresh", { SKIP_SCHEDULER: "1" });
    expect(r.status, r.stderr).toBe(0);
    expect(r.mutating.some((c) => c.startsWith("run jobs create memex-stale-test-name-prune "))).toBe(true);
    expect(r.mutating.some((c) => c.startsWith("scheduler jobs create"))).toBe(false);
  });

  it("stops before any change when the partition job it builds on is not there", () => {
    tagAc(AC16);
    const r = provision("bare");
    expect(r.status).not.toBe(0);
    expect(r.mutating).toEqual([]);
    expect(r.stderr).toContain("deploy-partition-job.sh");
  });

  it("refuses an environment it does not know", () => {
    tagAc(AC16);
    const r = provision("fresh", {}, ["staging"]);
    expect(r.status).toBe(2);
    expect(r.calls).toEqual([]);
  });
});
