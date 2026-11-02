// spec-616 ac-8: the e2e job is pinned to ubuntu-24.04, not ubuntu-latest.
//
// ubuntu-latest moved to ubuntu-26.04 (image 20261021), and Playwright 1.60 refuses
// to install chromium there ("Playwright does not support chromium on
// ubuntu26.04-x64"). The browser cache key is the lockfile hash, so e2e stayed green
// only while the cache hit: the first PR that touched pnpm-lock.yaml went red on
// every shard (PR #925). ubuntu-24.04 is the same standard 2-vCPU class at the same
// price, so the pin changes no runner cost (ac-8). Lift it with a Playwright release
// that supports 26.04, together with this guard.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";

const AC = "mindset-prod/memex-building-itself/specs/spec-616/acs/ac-8";
const TEST_YML = readFileSync(
  join(__dirname, "..", "..", "..", "..", ".github", "workflows", "test.yml"),
  "utf-8",
);

function jobBlock(name: string): string {
  const start = TEST_YML.search(new RegExp(`^  ${name}:\\s*$`, "m"));
  expect(start, `job "${name}" exists in test.yml`).toBeGreaterThan(-1);
  const rest = TEST_YML.slice(start + 1);
  const next = rest.search(/^  [A-Za-z0-9_-]+:\s*$/m);
  return next === -1 ? TEST_YML.slice(start) : TEST_YML.slice(start, start + 1 + next);
}

describe("spec-616 — e2e runs on an image Playwright supports", () => {
  it("ac-8: the e2e job is pinned to ubuntu-24.04, a standard runner", () => {
    tagAc(AC);
    expect(jobBlock("e2e")).toMatch(/^    runs-on:\s*ubuntu-24\.04\s*$/m);
  });
});
