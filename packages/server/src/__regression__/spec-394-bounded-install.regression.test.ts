// spec-394 issue-3 / ac-7 — an e2e shard must never spend its whole job budget
// inside the Playwright OS-deps install.
//
// The failure (22–23 Oct 2026, four shards): `playwright install-deps chromium`
// shells out to apt, and the Azure Ubuntu mirror trickled 25.9 MB of fonts and
// libs at ~30 KB/s. apt never exits non-zero while it is still downloading, so
// the old retry loop — which only retried on a non-zero exit — never got a
// second attempt. The step ran 7–11 minutes, the journeys started with too
// little budget left, and the job was cancelled at its 15-minute timeout.
//
// Two layers, both runnable offline:
//   1. BEHAVIOURAL — scripts/ci/retry-bounded.mjs, driven through its CLI the
//      way the workflow drives it: an attempt that never finishes is killed at
//      the per-attempt timeout, the next attempt runs, and an attempt that never
//      succeeds fails the step in bounded time instead of hanging it.
//   2. STRUCTURAL — test.yml's e2e job routes both install steps through the
//      script with a per-attempt timeout, bounds each step on its own, and caches
//      the downloaded .debs so a shard does not depend on mirror speed at all.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";

const AC7 = "mindset-prod/memex-building-itself/specs/spec-394/acs/ac-7";
const REPO_ROOT = join(import.meta.dirname, "../../../..");
const SCRIPT = join(REPO_ROOT, "scripts", "ci", "retry-bounded.mjs");
const TEST_YML = readFileSync(join(REPO_ROOT, ".github", "workflows", "test.yml"), "utf8");

// A child that never exits on its own — the stand-in for apt on a trickling mirror.
const HANG = [process.execPath, "-e", "setInterval(() => {}, 1000)"];

let work: string;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "retry-bounded-"));
});
afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

function runScript(args: string[]) {
  const started = Date.now();
  const res = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 30_000,
  });
  return { ...res, output: `${res.stdout}${res.stderr}`, elapsedMs: Date.now() - started };
}

describe("spec-394 ac-7 — retry-bounded.mjs turns a hung attempt into a retry", () => {
  it("kills an attempt that never finishes and fails within the bounded time", () => {
    tagAc(AC7);
    const res = runScript([
      "--attempts", "2",
      "--attempt-timeout", "1",
      "--backoff", "0",
      "--label", "fake install",
      "--", ...HANG,
    ]);
    expect(res.status, res.output).toBe(1);
    expect(res.output).toMatch(/fake install timed out after 1s \(attempt 1\/2\)/);
    expect(res.output).toMatch(/fake install timed out after 1s \(attempt 2\/2\)/);
    expect(res.output).toMatch(/::error::fake install failed after 2 attempts/);
    // Two 1s attempts plus kill grace — nowhere near the 30s the harness allows.
    expect(res.elapsedMs).toBeLessThan(15_000);
  });

  it("reaches a second attempt after a hang, and succeeds when that attempt does", () => {
    tagAc(AC7);
    const marker = join(work, "attempted");
    // First call: leave a marker and hang. Second call: marker present, exit 0.
    const flaky = [
      process.execPath,
      "-e",
      "const fs=require('fs');const m=process.argv[1];" +
        "if(fs.existsSync(m)){process.exit(0)}fs.writeFileSync(m,'');setInterval(()=>{},1000)",
      marker,
    ];
    // 3s, not 1s: a loaded CI worker can take over a second to start node and
    // write the marker, which would shift the success to attempt 3.
    const res = runScript([
      "--attempts", "3",
      "--attempt-timeout", "3",
      "--backoff", "0",
      "--label", "fake install",
      "--", ...flaky,
    ]);
    expect(res.status, res.output).toBe(0);
    expect(res.output).toMatch(/timed out after 3s \(attempt 1\/3\)/);
  });

  it.skipIf(process.platform === "win32")(
    "waits for the attempt's whole process group, not just the direct child",
    () => {
      tagAc(AC7);
      // The direct child exits on SIGTERM; its grandchild (the stand-in for root
      // apt under sudo) ignores SIGTERM and holds a "lock" file until SIGKILL.
      const lock = join(work, "lock");
      const grandchild =
        "const fs=require('fs');fs.writeFileSync(process.argv[1],'');" +
        "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)";
      const parent =
        "const {spawn}=require('child_process');" +
        `spawn(process.execPath,['-e',${JSON.stringify(grandchild)},process.argv[1]],{stdio:'ignore'});` +
        "setInterval(()=>{},1000)";
      const res = runScript([
        "--attempts", "1",
        "--attempt-timeout", "1",
        "--backoff", "0",
        "--kill-grace", "1",
        "--label", "fake install",
        "--", process.execPath, "-e", parent, lock,
      ]);
      expect(res.status, res.output).toBe(1);
      // The script only reported once the grandchild was gone: SIGKILL at the
      // timeout + grace mark (2s), not the moment the direct child died (~1s).
      expect(res.elapsedMs).toBeGreaterThanOrEqual(2_000);
      expect(res.output).not.toMatch(/still alive/);
    },
    15_000,
  );

  it("retries a non-zero exit too, and runs --before-retry between attempts only", () => {
    tagAc(AC7);
    const hook = join(work, "hook-ran");
    const res = runScript([
      "--attempts", "2",
      "--attempt-timeout", "5",
      "--backoff", "0",
      "--label", "fake install",
      "--before-retry", `node -e "require('fs').appendFileSync(process.argv[1], 'x')" ${hook}`,
      "--", process.execPath, "-e", "process.exit(100)",
    ]);
    expect(res.status, res.output).toBe(1);
    expect(res.output).toMatch(/fake install exited 100 \(attempt 1\/2\)/);
    // One gap between two attempts → the hook ran exactly once.
    expect(existsSync(hook)).toBe(true);
    expect(readFileSync(hook, "utf8")).toBe("x");
  });

  it("refuses to run without a command or a per-attempt timeout", () => {
    tagAc(AC7);
    expect(runScript(["--attempts", "2", "--attempt-timeout", "1"]).status).toBe(2);
    expect(runScript(["--attempts", "2", "--", ...HANG]).status).toBe(2);
    expect(runScript(["--attempt-timeout", "1", "--kill-grace", "-1", "--", ...HANG]).status).toBe(2);
  });
});

// One top-level job block, `  <name>:` to the next 2-space key (spec-172's helper).
function jobBlock(name: string): string {
  const start = TEST_YML.search(new RegExp(`^  ${name}:\\s*$`, "m"));
  expect(start, `job "${name}" exists in test.yml`).toBeGreaterThan(-1);
  const rest = TEST_YML.slice(start + 1);
  const next = rest.search(/^  [A-Za-z0-9_-]+:\s*$/m);
  return next === -1 ? TEST_YML.slice(start) : TEST_YML.slice(start, start + 1 + next);
}

// One step of a job, `      - name: <name>` to the next step at the same indent.
function stepBlock(job: string, name: string): string {
  const start = job.indexOf(`      - name: ${name}`);
  expect(start, `step "${name}" exists`).toBeGreaterThan(-1);
  const rest = job.slice(start + 1);
  const next = rest.search(/^      - /m);
  return next === -1 ? job.slice(start) : job.slice(start, start + 1 + next);
}

describe("spec-394 ac-7 — the e2e job bounds its Playwright install steps", () => {
  const e2e = jobBlock("e2e");

  for (const step of ["Install Playwright Chromium", "Install Playwright OS deps (cached browser)"]) {
    it(`"${step}" runs through retry-bounded.mjs with a per-attempt timeout and its own step timeout`, () => {
      tagAc(AC7);
      const block = stepBlock(e2e, step);
      expect(block).toMatch(/node scripts\/ci\/retry-bounded\.mjs/);
      expect(block).toMatch(/--attempt-timeout \d+/);
      // A step-level cap, so an install stall can never eat the journeys' budget.
      expect(block).toMatch(/^        timeout-minutes: \d+$/m);
      // A killed apt run can leave dpkg half-configured; the retry repairs it first.
      expect(block).toMatch(/--before-retry "sudo dpkg --configure -a"/);
    });
  }

  it("caches the downloaded .debs so a shard does not wait on the apt mirror", () => {
    tagAc(AC7);
    expect(e2e).toMatch(/- name: Restore cached Playwright OS-dep packages/);
    expect(e2e).toMatch(/- name: Keep the downloaded OS-dep packages for the next run/);
    expect(e2e).toMatch(/\/var\/cache\/apt\/archives/);
  });

  it("seeds only cached .debs whose SHA256 matches the signed apt index", () => {
    tagAc(AC7);
    // apt checks a cached .deb's size, not its hash; dpkg then runs it as root.
    const seed = stepBlock(e2e, "Seed apt's package archive from the cache");
    expect(seed).toMatch(/sha256sum "\$deb"/);
    expect(seed).toMatch(/apt-cache show "\$pkg=\$ver"/);
    expect(seed).not.toMatch(/cp ~\/apt-debs\/\*\.deb/);
  });
});
