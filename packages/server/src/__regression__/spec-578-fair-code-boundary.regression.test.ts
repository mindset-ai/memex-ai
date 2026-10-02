// spec-578 dec-4 / ac-18 — the new design stays on the fair-code side of the licence
// boundary. The file path IS the licence marker (`.ee.` in a filename or `.ee` as a
// directory name means the Enterprise License), so a file of this Spec moved under an
// `.ee` path would silently paywall how every user reads Memex.
//
// Two checks, like spec-544's and spec-579's guards and one step further:
//   - the files this Spec ADDED, listed explicitly (a diff-derived list stops meaning
//     anything once the branch merges; shared files it merely edited are not its
//     licence call, and another Spec renaming them must not red this guard);
//   - every file under the directories this Spec owns (spec-map/, design/), read from
//     the filesystem, so a NEW file added there later under an .ee path is caught too.
import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";

const AC18 = "mindset-prod/memex-building-itself/specs/spec-578/acs/ac-18";
const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
const EE_MARKER = /(^|\/)\.ee(\/|$)|\.ee\./;

const SPEC_578_ADDED = [
  "packages/server/drizzle/0156_spec578_ac_proposal_index.sql",
  "packages/server/src/__regression__/spec-578-fair-code-boundary.regression.test.ts",
  "packages/server/src/agent/system-prompt.spec-578.test.ts",
  "packages/server/src/services/ac-supersession-body.ts",
  "packages/server/src/services/acs-proposals-index.spec-578.integration.test.ts",
  "packages/server/src/services/acs-supersession-read.spec-578.integration.test.ts",
  "packages/server/src/services/tasks-depends-on.spec-578.integration.test.ts",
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
  "packages/ui/e2e/journey-92-spec-578-both-designs.spec.ts",
  "packages/ui/e2e/journey-93-spec-578-desktop.spec.ts",
  "packages/ui/e2e/journey-94-spec-578-comment-link.spec.ts",
  "packages/ui/src/assets/fonts/OFL-chakra-petch.txt",
  "packages/ui/src/assets/fonts/chakra-petch-600.woff2",
  "packages/ui/src/components/DocumentShell.spec-578.test.tsx",
  "packages/ui/src/components/LeftColumn.tsx",
  "packages/ui/src/components/NewDesignSection.test.tsx",
  "packages/ui/src/components/NewDesignSection.tsx",
  "packages/ui/src/components/PhaseDirective.test.ts",
  "packages/ui/src/components/PhaseDirective.tsx",
  "packages/ui/src/components/SpecTitleBanners.tsx",
  "packages/ui/src/components/progressMeters.ts",
  "packages/ui/src/components/specItemActions.ts",
  "packages/ui/src/design/newDesign.test.ts",
  "packages/ui/src/design/newDesign.ts",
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

/** The directories this Spec owns: everything in them is the new design. */
const SPEC_578_DIRS = ["packages/ui/src/spec-map", "packages/ui/src/design"];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? [p, ...walk(p)] : [p];
  });
}

describe("spec-578 ac-18: the new design is fair-code core", () => {
  it("every file this Spec added still exists (a moved file would escape the check)", () => {
    tagAc(AC18);
    expect(SPEC_578_ADDED.filter((p) => !existsSync(join(REPO_ROOT, p)))).toEqual([]);
  });

  it("none of them sits under an .ee path or carries .ee. in its name", () => {
    tagAc(AC18);
    expect(SPEC_578_ADDED.filter((p) => EE_MARKER.test(p))).toEqual([]);
  });

  it("nothing under the directories this Spec owns carries an .ee marker, files added later included", () => {
    tagAc(AC18);
    const paths = SPEC_578_DIRS.flatMap((d) => walk(join(REPO_ROOT, d)).map((p) => relative(REPO_ROOT, p)));
    expect(paths.length).toBeGreaterThan(10);
    expect(paths.filter((p) => EE_MARKER.test(p))).toEqual([]);
  });

  it("the marker pattern recognises both shapes (guards a broken regex)", () => {
    expect(EE_MARKER.test("packages/server/src/.ee/slack/oauth.ts")).toBe(true);
    expect(EE_MARKER.test("packages/ui/src/spec-map/BuildMap.ee.tsx")).toBe(true);
    expect(EE_MARKER.test("packages/server/src/services/fee.ts")).toBe(false);
  });
});
