// spec-589 ac-17 — Paused ships as fair-code core [per std-25]. No file this Spec added
// or changed carries the EE marker: no `.ee.` in a filename and no `.ee` directory on
// its path.
//
// In this repo THE FILE PATH IS THE LICENCE MARKER, so moving a pause module under an
// `.ee` path would silently re-license (and paywall) it.
//
// Which files: CI checks out without the base to diff against, and a diff-derived list
// stops meaning anything once the branch merges, so the list is PINNED here instead —
//   1. every path in `git diff --name-only 5fc78c33...<spec-589 head>` at integration
//      time (develop 5fc78c33 was the base). The Spec deleted no files, so every pinned
//      path must still exist: a later Spec that renames or moves one updates its entry
//      here (citing itself on that line), and the existence check is what tells it to;
//   2. a walk of the tree for every file whose path names spec-589 / spec589, so a
//      spec-589 file added later (this guard included) is covered too.
// The predicate is the shared `isEeMarked` (licence-marker.ts), not a fresh regex.

import { describe, it, expect } from "vitest";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";
import { isEeMarked } from "./licence-marker.js";

const AC17 = "mindset-prod/memex-building-itself/specs/spec-589/acs/ac-17";
const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
const ROOTS = ["packages", "scripts", "docs"];
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "coverage", ".turbo", "test-results", "playwright-report"]);
const SPEC_589_PATH = /spec-?589/i;

/** Repo-relative, forward-slashed paths of every file under the given roots. */
function walk(rel: string, out: string[] = []): string[] {
  for (const entry of readdirSync(join(REPO_ROOT, rel), { withFileTypes: true })) {
    const child = `${rel}/${entry.name}`;
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(child, out);
    } else {
      out.push(child);
    }
  }
  return out;
}

/** Every file spec-589 added or changed, pinned from the integration diff. */
const SPEC_589_FILES = [
  "docs/feature-hiding.md",
  "packages/server/drizzle/0169_spec589_pause.sql",
  "packages/server/drizzle/0170_spec589_pause_validate.sql",
  "packages/server/drizzle/reverts/0169_spec589_pause.revert.sql",
  "packages/server/src/__regression__/ref-emission.regression.test.ts",
  "packages/server/src/__regression__/stale-pause-wording.spec-589.regression.test.ts",
  "packages/server/src/__regression__/tool-annotations.regression.test.ts",
  "packages/server/src/__regression__/uuid-input-rejection.regression.test.ts",
  "packages/server/src/agent/cadence-reserve.spec-538.integration.test.ts",
  "packages/server/src/agent/envelope-allowance-drift.spec-538.integration.test.ts",
  "packages/server/src/agent/handlers/docs.ts",
  "packages/server/src/agent/handlers/guidance-envelope.ts",
  "packages/server/src/agent/handlers/issues.ts",
  "packages/server/src/agent/handlers/lifecycle.ts",
  "packages/server/src/agent/handlers/related-issues.ts",
  "packages/server/src/agent/handlers/scaffold.ts",
  "packages/server/src/agent/handlers/tool-contract.ts",
  "packages/server/src/agent/list-docs-paused.spec-589.integration.test.ts",
  "packages/server/src/agent/operation-gates.spec-511.test.ts",
  "packages/server/src/agent/paused-guidance-fallback.spec-589.integration.test.ts",
  "packages/server/src/agent/paused-guidance.spec-589.integration.test.ts",
  "packages/server/src/agent/status-overview.test.ts",
  "packages/server/src/agent/tool-specs.audit.integration.test.ts",
  "packages/server/src/agent/tools.creation-pause.spec-589.test.ts",
  "packages/server/src/agent/tools.ts",
  "packages/server/src/db/schema.ts",
  "packages/server/src/formatting/formatters.ts",
  "packages/server/src/formatting/phase-assessment-format.ts",
  "packages/server/src/guidance/phases.json",
  "packages/server/src/mcp/ac-nag-sketch.test.ts",
  "packages/server/src/mcp/footer-delimiter.spec-203.test.ts",
  "packages/server/src/mcp/formatters.handoff-essence.spec-203.test.ts",
  "packages/server/src/mcp/formatters.handoff-fulldelivery.spec-203.test.ts",
  "packages/server/src/mcp/formatters.injected-blocks.spec-203.test.ts",
  "packages/server/src/mcp/formatters.test.ts",
  "packages/server/src/mcp/response-budget.ts",
  "packages/server/src/mcp/spec-pause.spec-589.integration.test.ts",
  "packages/server/src/mcp/spec-shape-lens-parity.test.ts",
  "packages/server/src/mcp/spec-tool.spec-511.integration.test.ts",
  "packages/server/src/mcp/tools.test.ts",
  "packages/server/src/routes/documents.pause.spec-589.integration.test.ts",
  "packages/server/src/routes/documents.sensitive.spec-535.integration.test.ts",
  "packages/server/src/routes/documents.test.ts",
  "packages/server/src/routes/documents.ts",
  "packages/server/src/routes/llm.test.ts",
  "packages/server/src/routes/llm.ts",
  "packages/server/src/routes/search.ts",
  "packages/server/src/routes/workable-gate.rest.spec-589.integration.test.ts",
  "packages/server/src/services/actor.ts",
  "packages/server/src/services/auth.ts",
  "packages/server/src/services/demo-cleanup.ts",
  "packages/server/src/services/doc-assignees.ts",
  "packages/server/src/services/documents.ts",
  "packages/server/src/services/issues.ts",
  "packages/server/src/services/lifecycle-journal.ts",
  "packages/server/src/services/memex-search-paused.spec-589.integration.test.ts",
  "packages/server/src/services/memex-search.ts",
  "packages/server/src/services/memex-search/types.ts",
  "packages/server/src/services/phase-assessment.comments-build.spec-259.test.ts",
  "packages/server/src/services/phase-assessment.paused.spec-589.integration.test.ts",
  "packages/server/src/services/phase-assessment.ts",
  "packages/server/src/services/phase-gate.ts",
  "packages/server/src/services/scaffold-target.paused.spec-589.test.ts",
  "packages/server/src/services/scaffold-target.ts",
  "packages/server/src/services/spec-pause.races.spec-589.integration.test.ts",
  "packages/server/src/services/spec-pause.spec-589.integration.test.ts",
  "packages/server/src/services/spec-pause.spec-589.rls-restricted.test.ts",
  "packages/server/src/services/spec-pause.spec-589.test.ts",
  "packages/server/src/services/spec-pause.ts",
  "packages/server/src/services/spec-traffic.ts",
  "packages/server/src/services/standards.ts",
  "packages/server/src/services/workable-gate.spec-589.integration.test.ts",
  "packages/server/src/services/workable-gate.ts",
  "packages/server/src/types/index.ts",
  "packages/shared/src/index.ts",
  "packages/shared/src/scaffold-data.max-chars.test.ts",
  "packages/shared/src/scaffold-data.pause-confirmation.spec-589.test.ts",
  "packages/shared/src/scaffold-data.pause-fact.spec-589.test.ts",
  "packages/shared/src/scaffold-data.paused-proceeding.spec-589.test.ts",
  "packages/shared/src/scaffold-data.paused.spec-589.test.ts",
  "packages/shared/src/scaffold-data.toNudge.test.ts",
  "packages/shared/src/scaffold-data.ts",
  "packages/shared/src/scaffold-grounding.paused.spec-589.test.ts",
  "packages/shared/src/scaffold-grounding.ts",
  "packages/shared/src/scaffold-model.nudge-blocks.spec-510.test.ts",
  "packages/shared/src/scaffold-model.paused-target.spec-589.test.ts",
  "packages/shared/src/scaffold-model.system-prompt-frozen.spec-510.test.ts",
  "packages/shared/src/scaffold-model.ts",
  "packages/shared/src/tool-manifest.spec-455.test.ts",
  "packages/shared/src/tool-manifest.spec-589.test.ts",
  "packages/shared/src/tool-manifest.ts",
  "packages/shared/src/truncate-graphemes.spec-589.test.ts",
  "packages/ui/e2e/journey-104-spec-589-pause.spec.ts",
  "packages/ui/src/api/docs.pause.spec-589.test.ts",
  "packages/ui/src/api/docs.ts",
  "packages/ui/src/api/types.ts",
  "packages/ui/src/components/BylinePause.tsx",
  "packages/ui/src/components/PauseReasonDialog.spec-589.test.tsx",
  "packages/ui/src/components/PauseReasonDialog.tsx",
  "packages/ui/src/components/PausedBanner.spec-589.test.tsx",
  "packages/ui/src/components/PausedBanner.tsx",
  "packages/ui/src/components/SpecTitleBanners.tsx",
  "packages/ui/src/components/SupersessionBanner.tsx",
  "packages/ui/src/components/home/specToken.ts",
  "packages/ui/src/components/pauseHandoff.tsx",
  "packages/ui/src/components/scaffold/composition.ts",
  "packages/ui/src/components/spec-board/KanbanColumn.spec-589.test.tsx",
  "packages/ui/src/components/spec-board/KanbanColumn.tsx",
  "packages/ui/src/pages/DocDocument.paused.spec-589.test.tsx",
  "packages/ui/src/pages/DocDocument.tsx",
  "packages/ui/src/pages/SpecList.pause.spec-589.test.tsx",
  "packages/ui/src/pages/SpecList.tsx",
  "packages/ui/src/spec-map/SpecMapPage.paused.spec-589.test.tsx",
  "packages/ui/src/spec-map/SpecMapPage.tsx",
  "packages/ui/src/spec-map/specViewModel.ts",
  "packages/ui/src/test/setup.ts",
  "packages/ui/src/utils/featureFlags.ts",
  "packages/ui/src/utils/format.ts",
  "packages/ui/src/utils/pause-summary.spec-589.test.ts",
  "packages/ui/src/utils/pause-summary.ts",
  "scripts/deploy-config.sh",
  "scripts/deploy.env.example",
];

const NAMED_FILES = ROOTS.flatMap((r) => walk(r)).filter((p) => SPEC_589_PATH.test(p));

describe("spec-589 ac-17: no file this Spec added or changed carries the EE marker", () => {
  it("every pinned file still exists, so the list cannot quietly rot", () => {
    tagAc(AC17);
    expect(SPEC_589_FILES.filter((p) => !existsSync(join(REPO_ROOT, p)))).toEqual([]);
  });

  it("no pinned file has `.ee.` in its name or an `.ee` directory on its path", () => {
    tagAc(AC17);
    expect(SPEC_589_FILES.filter(isEeMarked)).toEqual([]);
  });

  it("the walk finds the spec-589-named files (guards an empty or misdirected walk)", () => {
    tagAc(AC17);
    const pinnedNamed = SPEC_589_FILES.filter((p) => SPEC_589_PATH.test(p));
    expect(pinnedNamed.length).toBeGreaterThan(30);
    expect(pinnedNamed.filter((p) => !NAMED_FILES.includes(p))).toEqual([]);
  });

  it("no file whose path names spec-589 sits under an `.ee` path or carries `.ee.` in its name", () => {
    tagAc(AC17);
    expect(NAMED_FILES.filter(isEeMarked)).toEqual([]);
  });

  it("the predicate recognises both marker shapes and nothing else", () => {
    expect(isEeMarked("packages/server/src/services/.ee/spec-pause.ts")).toBe(true);
    expect(isEeMarked("packages/server/src/services/spec-pause.ee.ts")).toBe(true);
    expect(isEeMarked("packages/server/src/services/spec-pause/fee.ts")).toBe(false);
  });
});
