// @vitest-environment node
// spec-616 t-11 (ac-5): a CI test job that runs on fewer vitest workers than it declares
// fails, naming both numbers; one that runs past its time budget warns on the PR.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tagAc } from "@memex-ai-ac/vitest";
import { describe, expect, it } from "vitest";
import { budgetVerdict } from "../../../scripts/ci/time-budget.mjs";
import { effectiveWorkers, workerFloorPlugin } from "../../../scripts/ci/worker-floor.mjs";

const AC = "mindset-prod/memex-building-itself/specs/spec-616/acs/ac-5";
const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "scripts", "ci", "time-budget.mjs");

/** Runs the plugin's hook against a resolved config, as vitest does at startup. */
function check(env: Record<string, string>, config: { maxWorkers?: number; watch?: boolean }, cpus = 2): void {
  const plugin = workerFloorPlugin("ui", env, cpus);
  plugin.configureVitest({ vitest: { config: { watch: false, ...config } } });
}

describe("the vitest worker floor", () => {
  it("reads the workers vitest will use: maxWorkers when set, else CPUs - 1", () => {
    tagAc(AC);
    expect(effectiveWorkers({ maxWorkers: 2, watch: false }, 2)).toBe(2);
    expect(effectiveWorkers({ watch: false }, 2)).toBe(1);
    expect(effectiveWorkers({ watch: false }, 8)).toBe(7);
  });

  it("fails a run below the declared floor, naming the expected and actual counts", () => {
    tagAc(AC);
    expect(() => check({ MEMEX_TEST_MIN_WORKERS: "2" }, { maxWorkers: 1 })).toThrow(
      /ui runs 1 vitest worker\(s\), below the declared minimum of 2/,
    );
    // The 2026-10-01 runner downgrade: no explicit count, so 2 vCPU derive one worker.
    expect(() => check({ MEMEX_TEST_MIN_WORKERS: "2" }, {})).toThrow(/runs 1 vitest worker/);
  });

  it("passes at or above the floor, and checks nothing when no floor is declared", () => {
    tagAc(AC);
    expect(() => check({ MEMEX_TEST_MIN_WORKERS: "2" }, { maxWorkers: 2 })).not.toThrow();
    expect(() => check({}, { maxWorkers: 1 })).not.toThrow();
  });

  it("refuses a floor that is not a positive integer", () => {
    tagAc(AC);
    for (const bad of ["0", "two", "1.5", "-1"]) {
      expect(() => check({ MEMEX_TEST_MIN_WORKERS: bad }, { maxWorkers: 2 })).toThrow(/MEMEX_TEST_MIN_WORKERS/);
    }
  });
});

describe("the job time budget", () => {
  it("warns when the job ran past its budget, and only notes it otherwise", () => {
    tagAc(AC);
    const over = budgetVerdict({ label: "ui", budgetS: 1000, elapsedS: 1130 });
    expect(over.line).toMatch(/^::warning title=ui over its time budget::/);
    expect(over.line).toContain("1130 s against a budget of 1000 s (+13 %)");
    expect(budgetVerdict({ label: "ui", budgetS: 1000, elapsedS: 812 }).line).toMatch(/^::notice title=ui within its time budget::812 s of 1000 s/);
  });

  it("never fails the job: a breach exits 0 and prints the annotation", () => {
    tagAc(AC);
    const since = Math.floor(Date.now() / 1000) - 120;
    const run = spawnSync(process.execPath, [SCRIPT, "--label=server shard", "--budget=60", `--since=${since}`], {
      encoding: "utf8",
      env: { ...process.env, GITHUB_STEP_SUMMARY: "" },
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(/::warning title=server shard over its time budget::/);
  });

  it("refuses a missing or non-numeric budget instead of silently passing", () => {
    tagAc(AC);
    const run = spawnSync(process.execPath, [SCRIPT, "--label=ui", "--budget=abc", "--since=1"], { encoding: "utf8" });
    expect(run.status).toBe(2);
    expect(run.stderr).toMatch(/--budget/);
  });
});

describe("test.yml declares a budget for every test job, and a worker floor where workers are tuned", () => {
  const yml = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", ".github", "workflows", "test.yml"), "utf8");
  // Mirrors the helper in the server's spec-616 workflow guards.
  const jobBlock = (name: string): string => {
    const start = yml.search(new RegExp(`^  ${name}:\\s*$`, "m"));
    expect(start, `job "${name}" exists in test.yml`).toBeGreaterThan(-1);
    const rest = yml.slice(start + 1);
    const next = rest.search(/^  [A-Za-z0-9_-]+:\s*$/m);
    return next === -1 ? yml.slice(start) : yml.slice(start, start + 1 + next);
  };

  it.each(["server", "server-rls", "ui", "cli", "ac-emit", "shared", "extractor", "e2e"])(
    "%s starts the clock first and checks its budget last, even when a step failed",
    (job) => {
      tagAc(AC);
      const steps = [...jobBlock(job).matchAll(/^      - (?:name|uses): (.+)$/gm)].map((m) => m[1]);
      expect(steps[0]).toBe("Start the time-budget clock");
      expect(steps.at(-1)).toBe("Time budget (warns, never fails)");
      expect(jobBlock(job)).toMatch(/- name: Time budget \(warns, never fails\)\n        if: always\(\)\n        run: node scripts\/ci\/time-budget\.mjs --label="[^"]+" --budget=\d+ --since="\$JOB_T0"/);
    },
  );

  it.each(["server", "ui"])("%s declares a minimum of two vitest workers", (job) => {
    tagAc(AC);
    expect(jobBlock(job)).toMatch(/^      MEMEX_TEST_MIN_WORKERS: "2"$/m);
  });
});
