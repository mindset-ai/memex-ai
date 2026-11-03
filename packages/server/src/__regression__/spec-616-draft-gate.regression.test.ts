// spec-616 (dec-6, ac-15): a DRAFT pull request runs only the light checks; the heavy
// tier runs when the PR is marked ready, and that run is the merge gate.
//
// The trap this pins: GitHub counts a SKIPPED required check as passing. So the heavy
// jobs may only be skipped while the PR is a draft (GitHub refuses to merge a draft),
// and `ready_for_review` must trigger a fresh run, or a PR marked ready would merge on
// its draft-era run whose heavy checks were all skipped.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";

const AC = "mindset-prod/memex-building-itself/specs/spec-616/acs/ac-15";
const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
const TEST_YML = readFileSync(join(REPO_ROOT, ".github", "workflows", "test.yml"), "utf-8");

// Mirrors the helper in spec-172-e2e-pipeline-gate / spec-276-server-shard-gate.
function jobBlock(name: string): string {
  const start = TEST_YML.search(new RegExp(`^  ${name}:\\s*$`, "m"));
  expect(start, `job "${name}" exists in test.yml`).toBeGreaterThan(-1);
  const rest = TEST_YML.slice(start + 1);
  const next = rest.search(/^  [A-Za-z0-9_-]+:\s*$/m);
  return next === -1 ? TEST_YML.slice(start) : TEST_YML.slice(start, start + 1 + next);
}

const DRAFT_SKIP = /^    if:\s*github\.event\.pull_request\.draft\s*!=\s*true\b/m;
const HEAVY = ["server", "server-rls", "ui", "migration-applier", "e2e"];
const AGGREGATORS = ["server-result", "e2e-result"];
const LIGHT = ["lint", "build", "shared", "cli", "ac-emit", "extractor"];

describe("spec-616: drafts run the light checks; ready runs everything", () => {
  it("marking a PR ready triggers a run (ready_for_review is a pull_request type)", () => {
    tagAc(AC);
    const types = /^  pull_request:\n(?:    .*\n)*?    types:\s*\[([^\]]*)\]/m.exec(TEST_YML)?.[1] ?? "";
    for (const t of ["opened", "synchronize", "reopened", "ready_for_review"]) {
      expect(types, `pull_request.types must include ${t}`).toContain(t);
    }
  });

  it("the heavy jobs skip only on a draft", () => {
    tagAc(AC);
    for (const job of HEAVY) expect(jobBlock(job), `${job} gates on draft`).toMatch(DRAFT_SKIP);
  });

  it("the aggregators still run always() outside drafts", () => {
    tagAc(AC);
    for (const job of AGGREGATORS) {
      expect(jobBlock(job)).toMatch(/^    if:\s*always\(\)\s*&&\s*github\.event\.pull_request\.draft\s*!=\s*true\s*$/m);
    }
  });

  // A draft's skipped heavy jobs read as green, so a draft PR looks tested when the
  // suite never ran. One job fails on purpose, only on a draft, to say so. It must not
  // run on push (the deploy gate reads push runs) nor once the PR is ready.
  it("a draft shows one failing check, and only a draft", () => {
    tagAc(AC);
    const block = jobBlock("draft-check");
    expect(block).toMatch(/^    name:\s*"Fails while the PR is a draft"\s*$/m);
    expect(block).toMatch(
      /^    if:\s*github\.event_name\s*==\s*'pull_request'\s*&&\s*github\.event\.pull_request\.draft\s*$/m,
    );
    expect(block).toMatch(/^\s+exit 1\s*$/m);
  });

  it("the light checks run on drafts too", () => {
    tagAc(AC);
    for (const job of LIGHT) expect(jobBlock(job), `${job} must not skip drafts`).not.toMatch(/pull_request\.draft/);
  });
});
