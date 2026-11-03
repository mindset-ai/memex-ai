// spec-616 t-14 (dec-4 C, ac-12): the `ui` CI job runs the UI suite with two vitest
// workers. Its runner has 2 vCPU, and vitest's default (available parallelism - 1)
// gave it ONE worker, so the slowest required job ran the whole suite on half the
// machine. The flag lives on the workflow invocation, not in the ui vitest config, so
// local runs keep vitest's default for the machine they are on.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";

const AC = "mindset-prod/memex-building-itself/specs/spec-616/acs/ac-12";
const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
const TEST_YML = readFileSync(join(REPO_ROOT, ".github", "workflows", "test.yml"), "utf-8");
const UI_CONFIG = readFileSync(join(REPO_ROOT, "packages", "ui", "vitest.config.ts"), "utf-8");

// Mirrors the helper in spec-616-draft-gate / spec-172-e2e-pipeline-gate.
function jobBlock(name: string): string {
  const start = TEST_YML.search(new RegExp(`^  ${name}:\\s*$`, "m"));
  expect(start, `job "${name}" exists in test.yml`).toBeGreaterThan(-1);
  const rest = TEST_YML.slice(start + 1);
  const next = rest.search(/^  [A-Za-z0-9_-]+:\s*$/m);
  return next === -1 ? TEST_YML.slice(start) : TEST_YML.slice(start, start + 1 + next);
}

describe("spec-616 t-14: the ui CI job uses both vCPUs", () => {
  it("runs the UI suite with --maxWorkers=2", () => {
    tagAc(AC);
    const runs = [...jobBlock("ui").matchAll(/^\s+run:\s*(.+)$/gm)].map((m) => m[1]);
    const suite = runs.find((r) => r.includes("@memex/ui test:coverage"));
    expect(suite, "the ui job runs the UI suite with coverage").toBeDefined();
    expect(suite).toMatch(/\s--maxWorkers=2(\s|$)/);
  });

  it("leaves the worker count out of the ui vitest config, so local runs keep the default", () => {
    tagAc(AC);
    expect(UI_CONFIG).not.toMatch(/\b(maxWorkers|minWorkers)\s*:/);
  });
});
