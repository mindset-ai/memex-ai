// spec-578 dec-4 / ac-18 — the new design stays on the fair-code side of the licence
// boundary. The file path IS the licence marker (`.ee.` in a filename or `.ee` as a
// directory name means the Enterprise License), so a file of this Spec moved under an
// `.ee` path would silently paywall how every user reads Memex.
//
// Listed explicitly, like spec-544's and spec-579's guards: a diff-derived list stops
// meaning anything once the branch merges, whereas these paths keep being checked. The
// list is every file the spec-578 commits added or changed.
import { describe, it, expect } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";

const AC18 = "mindset-prod/memex-building-itself/specs/spec-578/acs/ac-18";
const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
const EE_MARKER = /(^|\/)\.ee(\/|$)|\.ee\./;

const SPEC_578_FILES = [
  "packages/server/drizzle/0156_spec578_ac_proposal_index.sql",
  "packages/server/src/__regression__/coverage-summary-honesty.regression.test.ts",
  "packages/server/src/__regression__/spec-578-fair-code-boundary.regression.test.ts",
  "packages/server/src/agent/ac-coverage-counts.spec-566.test.ts",
  "packages/server/src/agent/system-prompt.spec-578.test.ts",
  "packages/server/src/agent/system-prompt.ts",
  "packages/server/src/agent/tools.ts",
  "packages/server/src/db/schema.ts",
  "packages/server/src/mcp/ac-nag-sketch.test.ts",
  "packages/server/src/routes/__test__.ts",
  "packages/server/src/routes/llm.test.ts",
  "packages/server/src/routes/llm.ts",
  "packages/server/src/routes/tasks.test.ts",
  "packages/server/src/services/ac-supersession-body.ts",
  "packages/server/src/services/ac-supersession.ts",
  "packages/server/src/services/acs-proposals-index.spec-578.integration.test.ts",
  "packages/server/src/services/acs-supersession-read.spec-578.integration.test.ts",
  "packages/server/src/services/acs.ts",
  "packages/server/src/services/drift-inbox.ts",
  "packages/server/src/services/tasks-depends-on.spec-578.integration.test.ts",
  "packages/server/src/services/tasks.ts",
  "packages/shared/EVENT-STANDARD.md",
  "packages/shared/src/index.ts",
  "packages/shared/src/scaffold-data.ts",
  "packages/shared/src/usage-events-registry.ts",
  "packages/ui/e2e/helpers/seed.ts",
  "packages/ui/e2e/journey-79-spec-578-design-switch.spec.ts",
  "packages/ui/e2e/journey-80-spec-578-typography.spec.ts",
  "packages/ui/e2e/journey-81-spec-578-spec-page.spec.ts",
  "packages/ui/e2e/journey-83-spec-578-build-map.spec.ts",
  "packages/ui/e2e/journey-84-spec-578-map-actions.spec.ts",
  "packages/ui/e2e/journey-85-spec-578-specify-lens.spec.ts",
  "packages/ui/e2e/journey-86-spec-578-verify-lens.spec.ts",
  "packages/ui/e2e/journey-87-spec-578-done-lens.spec.ts",
  "packages/ui/e2e/journey-88-spec-578-live-updates.spec.ts",
  "packages/ui/e2e/journey-89-spec-578-assistant.spec.ts",
  "packages/ui/e2e/journey-90-spec-578-left-column.spec.ts",
  "packages/ui/e2e/journey-91-spec-578-assistant-navigate.spec.ts",
  "packages/ui/src/App.tsx",
  "packages/ui/src/agent/graph.test.ts",
  "packages/ui/src/agent/graph.ts",
  "packages/ui/src/agent/llm-client.ts",
  "packages/ui/src/agent/useAgentGraph.ts",
  "packages/ui/src/api/acs.ts",
  "packages/ui/src/api/types.ts",
  "packages/ui/src/assets/fonts/OFL-chakra-petch.txt",
  "packages/ui/src/assets/fonts/chakra-petch-600.woff2",
  "packages/ui/src/components/AcPanel.tsx",
  "packages/ui/src/components/ChatContext.scaffold.test.tsx",
  "packages/ui/src/components/ChatContext.tsx",
  "packages/ui/src/components/ChatPanel.test.tsx",
  "packages/ui/src/components/ChatPanel.tsx",
  "packages/ui/src/components/DecisionPanel.tsx",
  "packages/ui/src/components/DocumentShell.spec-578.test.tsx",
  "packages/ui/src/components/DocumentShell.tsx",
  "packages/ui/src/components/DoneSummary.test.tsx",
  "packages/ui/src/components/DoneSummary.tsx",
  "packages/ui/src/components/IssuePanel.tsx",
  "packages/ui/src/components/LeftColumn.tsx",
  "packages/ui/src/components/NewDesignSection.test.tsx",
  "packages/ui/src/components/NewDesignSection.tsx",
  "packages/ui/src/components/PhaseDirective.test.ts",
  "packages/ui/src/components/PhaseDirective.tsx",
  "packages/ui/src/components/SpecTitleBanners.tsx",
  "packages/ui/src/components/TaskPanel.tsx",
  "packages/ui/src/components/progressMeters.ts",
  "packages/ui/src/components/specItemActions.ts",
  "packages/ui/src/coverage-surface-scan.spec-566.test.ts",
  "packages/ui/src/design/newDesign.test.ts",
  "packages/ui/src/design/newDesign.ts",
  "packages/ui/src/hooks/useDocChangeStream.test.tsx",
  "packages/ui/src/hooks/useDocChangeStream.ts",
  "packages/ui/src/index.css",
  "packages/ui/src/main.tsx",
  "packages/ui/src/onAccentToken.spec-167.test.ts",
  "packages/ui/src/pages/DocDocument.tsx",
  "packages/ui/src/pages/SettingsProfile.tsx",
  "packages/ui/src/spec-map/BuildMap.leftColumn.test.tsx",
  "packages/ui/src/spec-map/BuildMap.test.tsx",
  "packages/ui/src/spec-map/BuildMap.tsx",
  "packages/ui/src/spec-map/DoneLens.test.tsx",
  "packages/ui/src/spec-map/DoneLens.tsx",
  "packages/ui/src/spec-map/ItemActions.test.tsx",
  "packages/ui/src/spec-map/ItemActions.tsx",
  "packages/ui/src/spec-map/SpecMapPage.test.tsx",
  "packages/ui/src/spec-map/SpecMapPage.tsx",
  "packages/ui/src/spec-map/SpecifyLens.test.tsx",
  "packages/ui/src/spec-map/SpecifyLens.tsx",
  "packages/ui/src/spec-map/VerifyLens.test.tsx",
  "packages/ui/src/spec-map/VerifyLens.tsx",
  "packages/ui/src/spec-map/buildMapLayout.test.ts",
  "packages/ui/src/spec-map/buildMapLayout.ts",
  "packages/ui/src/spec-map/specViewModel.test.ts",
  "packages/ui/src/spec-map/specViewModel.ts",
];

describe("spec-578 ac-18: the new design is fair-code core", () => {
  it("every listed file still exists (a moved file would escape the check)", () => {
    tagAc(AC18);
    const missing = SPEC_578_FILES.filter((p) => !existsSync(join(REPO_ROOT, p)));
    expect(missing).toEqual([]);
  });

  it("none of them sits under an .ee path or carries .ee. in its name", () => {
    tagAc(AC18);
    expect(SPEC_578_FILES.filter((p) => EE_MARKER.test(p))).toEqual([]);
  });

  it("the marker pattern recognises both shapes (guards a broken regex)", () => {
    expect(EE_MARKER.test("packages/server/src/.ee/slack/oauth.ts")).toBe(true);
    expect(EE_MARKER.test("packages/ui/src/spec-map/BuildMap.ee.tsx")).toBe(true);
    expect(EE_MARKER.test("packages/server/src/services/fee.ts")).toBe(false);
  });
});
