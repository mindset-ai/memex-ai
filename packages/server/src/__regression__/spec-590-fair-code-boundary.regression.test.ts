// spec-590 dec-8 / ac-21 — Milestones ship as fair-code core [per std-25]. No file this
// Spec adds or changes carries the EE marker, and no Enterprise gate is built.
//
// In this repo THE FILE PATH IS THE LICENCE MARKER (`.ee.` in a filename, or `.ee` as a
// directory), so moving a milestone module under an `.ee` path would silently paywall it.
//
// Which files: a diff-derived list stops meaning anything once the branch merges (and CI
// checks out without the base to diff against), so this guard checks what keeps being
// true instead —
//   1. every file in the repo whose path names milestones or spec-590 (the milestone
//      module, routes, handlers, shared types, UI, migrations, journeys and tests),
//      found by walking the tree, so a milestone file added later is covered too;
//   2. the shared files this Spec changed without naming milestones in their path,
//      listed explicitly like spec-579's guard, each checked to exist so the list
//      cannot quietly go stale;
//   3. "no Enterprise gate": no EE-marked file anywhere mentions milestones. One exception,
//      spec-692 dec-8 (owner, 11 Dec 2026): files under `.ee/outcomes/`, which measure
//      Outcomes and so read the milestone tables. licence-marker.ts states its exact width.
// The predicate is the shared `isEeMarked` (licence-marker.ts), not a fresh regex.
//
// spec-591 ac-12 (t-15) extends this guard to milestone sign-off and Done, fair-code core
// too [per std-25]. The walk's path pattern also names spec-591, so every new file is
// covered by where it lives, not by a list: the milestone module's new files
// (services/milestones/), the UI's page/signoff, page/done, page/acceptance, page/guide
// and page/stage folders (all under components/milestones/), migrations 0171 / 0172, and
// every `*.spec-591.*` test wherever it sits. A file a later task adds there is covered
// with no edit here. Shared files spec-591 changed outside those paths are listed below,
// as spec-590's are.

import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";
import { eeFilesNamingMilestones, isEeMarked } from "./licence-marker.js";

const AC21 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-21";
const AC12_591 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-12";
const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
const ROOTS = ["packages", "scripts"];
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "coverage", ".turbo", "test-results", "playwright-report"]);
// spec-591 t-15: `spec-?591` added, so its tests and migrations outside a milestone path
// are walked too (e.g. issues-convert-guard.spec-591…, 0172_spec591_issue_resolution_reason).
const MILESTONE_PATH = /milestone|spec-?59[01]/i;
// The spec-582 onboarding-journey files carry the word for a different concept (the
// journey's own steps); they are not delivery milestones, and not this Spec's.
const NOT_THIS_SPEC = /journey-milestone|spec-582|verified-milestone|spec-453/i;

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

/** Whether the walk counts a path as milestone code (spec-590 or spec-591). */
const isMilestonePath = (p: string) => MILESTONE_PATH.test(p) && !NOT_THIS_SPEC.test(p);

const ALL_FILES = ROOTS.flatMap((r) => walk(r));
const MILESTONE_FILES = ALL_FILES.filter(isMilestonePath);

// Anchors: the walk must find these, or it is not looking where the milestone code lives.
const ANCHORS = [
  "packages/server/src/services/milestones/index.ts",
  "packages/server/src/routes/milestones.ts",
  "packages/server/src/agent/handlers/milestones.ts",
  "packages/server/src/agent/handlers/milestone-reads.ts",
  "packages/server/drizzle/0166_spec590_milestones.sql",
  "packages/server/drizzle/0167_spec590_memex_milestone_settings.sql",
  "packages/shared/src/milestones.ts",
  "packages/ui/src/api/milestones.ts",
];

// Production files spec-590 changed whose paths do not name milestones. A later Spec
// that renames, moves or deletes one of these updates the entry here and cites itself on
// that line (a trailing `// moved by spec-NNN` comment on the new path); the
// existence check below is what tells it to.
const SHARED_FILES = [
  "packages/server/src/agent/handlers/docs.ts",
  "packages/server/src/agent/handlers/index.ts",
  "packages/server/src/agent/handlers/lifecycle.ts",
  "packages/server/src/agent/handlers/reads.ts",
  "packages/server/src/agent/handlers/tags.ts",
  "packages/server/src/agent/handlers/tool-contract.ts",
  "packages/server/src/agent/tool-specs.ts",
  "packages/server/src/agent/tools.ts",
  "packages/server/src/app.ts",
  "packages/server/src/db/portability-scan.ts",
  "packages/server/src/db/rls-tables.ts",
  "packages/server/src/db/schema.ts",
  "packages/server/src/formatting/formatters.ts",
  "packages/server/src/mcp/refs.ts",
  "packages/server/src/mcp/tools.ts",
  "packages/server/src/routes/documents.ts",
  "packages/server/src/routes/memexes.ts",
  "packages/server/src/routes/search.ts",
  "packages/server/src/routes/test-events.ts",
  "packages/server/src/services/board-placement.ts",
  "packages/server/src/services/bus.ts",
  "packages/server/src/services/comment-mentions.ts",
  "packages/server/src/services/decisions.ts",
  "packages/server/src/services/doc-move.ts",
  "packages/server/src/services/documents.ts",
  "packages/server/src/services/emission-keys.ts",
  "packages/server/src/services/memex-search.ts",
  "packages/server/src/services/memex-search/formatting.ts",
  "packages/server/src/services/memex-search/ranking.ts",
  "packages/server/src/services/memex-search/refs.ts",
  "packages/server/src/services/memex-search/retrieval.ts",
  "packages/server/src/services/memex-search/types.ts",
  "packages/server/src/services/memexes.ts",
  "packages/server/src/services/refs.ts",
  "packages/server/src/services/resolver.ts",
  "packages/server/src/services/tags.ts",
  "packages/server/src/services/usage-backend-sink.ts",
  "packages/server/src/types/roles.ts",
  "packages/shared/EVENT-STANDARD.md",
  "packages/shared/src/doc-type-path.ts",
  "packages/shared/src/index.ts",
  "packages/shared/src/scaffold-data.ts",
  "packages/shared/src/tool-manifest.ts",
  "packages/shared/src/usage-events-registry.ts",
  "packages/ui/src/agent/graph.ts",
  "packages/ui/src/api/search.ts",
  "packages/ui/src/components/SearchPalette.tsx",
  "packages/ui/src/components/chat/refLinkifier.ts",
  "packages/ui/src/pages/DocumentList.tsx",
  // spec-697 deleted packages/ui/src/utils/specInitPrompt.ts (deleted) (the Spec Coding Agent
  // prompt); a copy-prompt button now copies one line from the Scaffold.
];

// spec-591: the module files and folders the walk must find (sign-off, Done, the guide
// and the stage dialogs). Folders, not files, where later tasks are still filling them,
// so a renamed component inside one does not stale this list. page/acceptance is not an
// anchor: t-12 creates it, and the pattern covers it the moment it exists.
const SPEC_591_ANCHORS = [
  "packages/server/src/services/milestones/stage.ts",
  "packages/server/src/services/milestones/acceptance.ts",
  "packages/server/src/services/milestones/evidence.ts",
  "packages/server/src/services/milestones/leftovers.ts",
  "packages/server/src/services/milestones/settle-issue.ts",
  "packages/server/src/services/milestones/done-record.ts",
  "packages/server/src/services/milestones/archive-history.ts",
  "packages/server/drizzle/0171_spec591_milestone_signoff.sql",
  "packages/server/drizzle/0172_spec591_issue_resolution_reason.sql",
  "packages/server/drizzle/reverts/0171_spec591_milestone_signoff.revert.sql",
  "packages/server/drizzle/reverts/0172_spec591_issue_resolution_reason.revert.sql",
  "packages/server/src/services/issues-convert-guard.spec-591.integration.test.ts",
];
const SPEC_591_UI_FOLDERS = ["signoff", "done", "guide", "stage"].map(
  (f) => `packages/ui/src/components/milestones/page/${f}/`,
);

// Production files spec-591 changed whose paths name neither milestones nor spec-591.
// Same contract as SHARED_FILES: a later Spec that moves one updates its entry here.
const SPEC_591_SHARED_FILES = [
  "packages/server/src/agent/handlers/docs.ts",
  "packages/server/src/agent/handlers/issues.ts",
  "packages/server/src/agent/handlers/reads.ts",
  "packages/server/src/db/rls-tables.ts",
  "packages/server/src/db/schema.ts",
  "packages/server/src/db/seed-smoke.ts",
  "packages/server/src/mcp/tools.ts",
  "packages/server/src/routes/__test__.ts",
  "packages/server/src/routes/doc-events.ts",
  "packages/server/src/routes/issues.ts",
  "packages/server/src/services/analytics.ts",
  "packages/server/src/services/archived-docs.ts",
  "packages/server/src/services/bus.ts",
  "packages/server/src/services/documents.ts",
  "packages/server/src/services/issues.ts",
  "packages/server/src/services/spec-reopen.ts",
  "packages/server/src/services/usage-backend-sink.ts",
  "packages/shared/EVENT-STANDARD.md",
  "packages/shared/src/index.ts",
  "packages/shared/src/scaffold-data.ts",
  "packages/shared/src/tool-manifest.ts",
  "packages/shared/src/usage-events-registry.ts",
  "packages/ui/src/components/ArchiveSpecDialog.tsx",
  "packages/ui/src/components/ui/Button.tsx",
];

describe("spec-590 ac-21: Milestones carry no .ee. marker and build no Enterprise gate", () => {
  it("the walk finds the milestone code where it lives (guards an empty or misdirected walk)", () => {
    tagAc(AC21);
    expect(MILESTONE_FILES.length).toBeGreaterThan(40);
    expect(ANCHORS.filter((a) => !MILESTONE_FILES.includes(a))).toEqual([]);
  });

  it("no file whose path names milestones or spec-590 sits under an .ee path or carries .ee. in its name", () => {
    tagAc(AC21);
    expect(MILESTONE_FILES.filter(isEeMarked)).toEqual([]);
  });

  it("the shared files this Spec changed exist and are fair-code paths", () => {
    tagAc(AC21);
    expect(SHARED_FILES.filter((p) => !existsSync(join(REPO_ROOT, p)))).toEqual([]);
    expect(SHARED_FILES.filter(isEeMarked)).toEqual([]);
  });

  it("no EE-marked file mentions milestones, so no Enterprise gate was built for them", () => {
    tagAc(AC21);
    const eeFiles = ALL_FILES.filter(isEeMarked);
    // The Slack and Discord integrations are EE today; if that ever changes this list
    // shrinks, which is fine, but an empty walk would make the next assertion vacuous.
    expect(eeFiles.length).toBeGreaterThan(0);
    // spec-692 dec-8: files under `.ee/outcomes/` may name the milestone tables and types
    // they read (Outcomes measure them); every other EE file is still held to this.
    const gated = eeFilesNamingMilestones(eeFiles, (p) => readFileSync(join(REPO_ROOT, p), "utf8"));
    expect(gated).toEqual([]);
  });

  it("the predicate recognises both marker shapes and nothing else", () => {
    expect(isEeMarked("packages/server/src/.ee/milestones/index.ts")).toBe(true);
    expect(isEeMarked("packages/server/src/services/milestones.ee.ts")).toBe(true);
    expect(isEeMarked("packages/server/src/services/milestones/fee.ts")).toBe(false);
  });
});

/** The guard's finding: the milestone-code paths among `paths` that carry the EE marker. */
const eeMarkedMilestoneFiles = (paths: readonly string[]) => paths.filter(isMilestonePath).filter(isEeMarked);

describe("spec-591 ac-12: milestone sign-off and Done carry no .ee. marker", () => {
  it("the walk finds spec-591's module files, migrations, tests and UI folders", () => {
    tagAc(AC12_591);
    expect(SPEC_591_ANCHORS.filter((a) => !MILESTONE_FILES.includes(a))).toEqual([]);
    expect(SPEC_591_UI_FOLDERS.filter((dir) => !MILESTONE_FILES.some((p) => p.startsWith(dir)))).toEqual([]);
    // Every spec-591 test, wherever it sits, is walked (dozens across server and ui).
    expect(MILESTONE_FILES.filter((p) => /\.spec-591\./.test(p)).length).toBeGreaterThan(30);
  });

  it("no milestone or spec-591 file sits under an .ee path or carries .ee. in its name", () => {
    tagAc(AC12_591);
    expect(eeMarkedMilestoneFiles(ALL_FILES)).toEqual([]);
  });

  it("the shared files spec-591 changed exist and are fair-code paths", () => {
    tagAc(AC12_591);
    expect(SPEC_591_SHARED_FILES.filter((p) => !existsSync(join(REPO_ROOT, p)))).toEqual([]);
    expect(SPEC_591_SHARED_FILES.filter(isEeMarked)).toEqual([]);
  });

  // The positive control: the same pipeline the guard runs reports an EE-marked file in
  // each place a spec-591 task adds files, including folders that do not exist yet. If
  // the pattern stopped matching a place, its line here would go missing and this fails.
  it("would catch an EE-marked file in any place spec-591 adds files", () => {
    tagAc(AC12_591);
    const planted = [
      "packages/server/src/services/milestones/.ee/stage.ts",
      "packages/server/src/services/milestones/settle-issue.ee.ts",
      "packages/ui/src/components/milestones/page/signoff/MarkDoneDialog.ee.tsx",
      "packages/ui/src/components/milestones/page/done/.ee/MilestoneDoneView.tsx",
      "packages/ui/src/components/milestones/page/acceptance/AcceptDialog.ee.tsx",
      "packages/ui/src/components/milestones/page/guide/MilestoneGuideDialog.ee.tsx",
      "packages/ui/src/components/milestones/page/stage/StageReasonDialog.ee.tsx",
      "packages/server/drizzle/0173_spec591_followup.ee.sql",
      "packages/server/src/services/issues-convert-guard.spec-591.ee.integration.test.ts",
      "packages/server/src/__smoke__/.ee/milestones.spec-591.smoke.test.ts",
    ];
    expect(eeMarkedMilestoneFiles([...ALL_FILES, ...planted])).toEqual(planted);
    // And a fair-code twin of each is not reported.
    expect(eeMarkedMilestoneFiles(planted.map((p) => p.replace("/.ee/", "/").replace(".ee.", ".")))).toEqual([]);
  });
});
