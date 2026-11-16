// @vitest-environment node
// spec-616 t-18: each e2e shard publishes where its time went, per journey file, so the
// shards can be balanced by duration instead of by test count.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { durationsMarkdown, fileDurations } from "../../../scripts/ci/e2e-durations.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SCRIPT = join(ROOT, "scripts", "ci", "e2e-durations.mjs");

const result = (duration: number, retry = 0) => ({ duration, retry, status: "passed" });
const spec = (title: string, ...results: ReturnType<typeof result>[]) => ({ title, tests: [{ results }] });

// The shape Playwright's json reporter writes: file suites, nested describe suites, specs.
const REPORT = {
  suites: [
    {
      file: "journey-101-a.spec.ts",
      specs: [spec("one", result(2000)), spec("two", result(1000))],
      suites: [{ title: "nested", specs: [spec("three", result(4000))], suites: [] }],
    },
    {
      file: "journey-16-reactivity.spec.ts",
      // A retried test costs the time of every attempt.
      specs: [spec("flaky", result(30000), result(9000, 1))],
      suites: [],
    },
  ],
};

describe("per-file e2e durations", () => {
  it("sums every attempt of every test in a file, nested describes included, slowest first", () => {
    expect(fileDurations(REPORT)).toEqual([
      { file: "journey-16-reactivity.spec.ts", tests: 1, attempts: 2, ms: 39000 },
      { file: "journey-101-a.spec.ts", tests: 3, attempts: 3, ms: 7000 },
    ]);
  });

  it("renders a table with the shard total, in seconds", () => {
    const md = durationsMarkdown(fileDurations(REPORT), "e2e shard 1");
    expect(md).toContain("e2e shard 1: 46 s across 2 journey files (4 tests)");
    expect(md).toContain("| `journey-16-reactivity.spec.ts` | 1 | 2 | 39.0 |");
    expect(md.indexOf("journey-16")).toBeLessThan(md.indexOf("journey-101"));
  });

  it("CLI appends the table to the job summary and never fails the job on a missing report", () => {
    const dir = mkdtempSync(join(tmpdir(), "e2e-durations-"));
    const report = join(dir, "report.json");
    const summary = join(dir, "summary.md");
    writeFileSync(report, JSON.stringify(REPORT));
    writeFileSync(summary, "");
    const ok = spawnSync(process.execPath, [SCRIPT, `--report=${report}`, "--label=e2e shard 2"], {
      encoding: "utf8",
      env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
    });
    expect(ok.status).toBe(0);
    expect(readFileSync(summary, "utf8")).toContain("e2e shard 2: 46 s");

    const missing = spawnSync(process.execPath, [SCRIPT, `--report=${join(dir, "nope.json")}`, "--label=x"], {
      encoding: "utf8",
      env: { ...process.env, GITHUB_STEP_SUMMARY: "" },
    });
    expect(missing.status).toBe(0);
    expect(missing.stdout).toMatch(/no Playwright report/);
  });
});

describe("the e2e job publishes its durations", () => {
  const yml = readFileSync(join(ROOT, ".github", "workflows", "test.yml"), "utf8");
  const config = readFileSync(join(ROOT, "packages", "ui", "playwright.config.ts"), "utf8");

  it("Playwright writes a json report in CI", () => {
    expect(config).toMatch(/\["json", \{ outputFile: "e2e-durations\/report\.json" \}\]/);
  });

  it("every shard summarises and uploads its report, pass or fail", () => {
    expect(yml).toMatch(
      /- name: E2E durations per journey file\n        if: always\(\)\n        run: node scripts\/ci\/e2e-durations\.mjs --report=packages\/ui\/e2e-durations\/report\.json --label="e2e shard \$\{\{ matrix\.shard \}\}"/,
    );
    expect(yml).toMatch(
      /- name: Upload e2e durations\n        if: always\(\)\n        uses: actions\/upload-artifact@[0-9a-f]{40} # v7[.0-9]*\n        with:\n          name: e2e-durations-shard-\$\{\{ matrix\.shard \}\}\n          path: packages\/ui\/e2e-durations\/report\.json/,
    );
  });
});
