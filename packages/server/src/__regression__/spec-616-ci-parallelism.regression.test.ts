// spec-616 t-12 (dec-2 free levers, ac-2): the server and e2e chains of the CI gate.
//
// Measured over 12 green develop runs: each server shard ~750 s, each e2e shard
// 600-780 s. A server shard ran ONE vitest worker on its 2-vCPU runner, so it sets
// MEMEX_TEST_MAX_WORKERS=2 (the same lever as the ui job, #949) instead of paying a
// 4th shard's ~70 s setup. e2e journeys run serially by design (shared DB, one
// Playwright worker), so e2e is split four ways. The aggregators (server-result,
// e2e-result) stay the required checks, so the leg names may change.
//
// Not tagged to ac-2: that AC is a median of >=10 develop runs, which no read of
// the workflow can prove.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
const TEST_YML = readFileSync(join(REPO_ROOT, ".github", "workflows", "test.yml"), "utf-8");

// Mirrors the helper in spec-616-draft-gate / spec-172-e2e-pipeline-gate.
function jobBlock(name: string): string {
  const start = TEST_YML.search(new RegExp(`^  ${name}:\\s*$`, "m"));
  expect(start, `job "${name}" exists in test.yml`).toBeGreaterThan(-1);
  const rest = TEST_YML.slice(start + 1);
  const next = rest.search(/^  [A-Za-z0-9_-]+:\s*$/m);
  return next === -1 ? TEST_YML.slice(start) : TEST_YML.slice(start, start + 1 + next);
}

describe("spec-616 t-12: CI parallelism of the server and e2e chains", () => {
  it("each server shard runs two vitest workers", () => {
    expect(jobBlock("server")).toMatch(/^      MEMEX_TEST_MAX_WORKERS:\s*"2"\s*$/m);
  });

  it("e2e runs four shards, and every leg runs exactly its quarter", () => {
    const e2e = jobBlock("e2e");
    expect(e2e).toMatch(/^        shard:\s*\[\s*1\s*,\s*2\s*,\s*3\s*,\s*4\s*\]\s*$/m);
    const totals = [...e2e.matchAll(/--shard=\$\{\{\s*matrix\.shard\s*\}\}\/(\d+)/g)].map((m) => m[1]);
    expect(totals).toEqual(["4"]);
  });

  it("e2e-result fails closed on any shard result other than success, whatever the count", () => {
    expect(jobBlock("e2e-result")).toMatch(/needs\.e2e\.result\s*}}"\s*!=\s*"success"/);
  });
});
