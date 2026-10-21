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
//   3. "no Enterprise gate": no EE-marked file anywhere mentions milestones.
// The predicate is the shared `isEeMarked` (licence-marker.ts), not a fresh regex.

import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";
import { isEeMarked } from "./licence-marker.js";

const AC21 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-21";
const REPO_ROOT = join(__dirname, "..", "..", "..", "..");
const ROOTS = ["packages", "scripts"];
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "coverage", ".turbo", "test-results", "playwright-report"]);
const MILESTONE_PATH = /milestone|spec-?590/i;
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

const ALL_FILES = ROOTS.flatMap((r) => walk(r));
const MILESTONE_FILES = ALL_FILES.filter((p) => MILESTONE_PATH.test(p) && !NOT_THIS_SPEC.test(p));

// Anchors: the walk must find these, or it is not looking where the milestone code lives.
const ANCHORS = [
  "packages/server/src/services/milestones/index.ts",
  "packages/server/src/routes/milestones.ts",
  "packages/server/src/agent/handlers/milestones.ts",
  "packages/server/src/agent/handlers/milestone-reads.ts",
  "packages/server/drizzle/0165_spec590_milestones.sql",
  "packages/server/drizzle/0166_spec590_memex_milestone_settings.sql",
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
  "packages/ui/src/components/pulse/ActivityRow.tsx",
  "packages/ui/src/pages/DocumentList.tsx",
  "packages/ui/src/utils/specInitPrompt.ts",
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
    const gated = eeFiles.filter((p) => /milestone/i.test(readFileSync(join(REPO_ROOT, p), "utf8")));
    expect(gated).toEqual([]);
  });

  it("the predicate recognises both marker shapes and nothing else", () => {
    expect(isEeMarked("packages/server/src/.ee/milestones/index.ts")).toBe(true);
    expect(isEeMarked("packages/server/src/services/milestones.ee.ts")).toBe(true);
    expect(isEeMarked("packages/server/src/services/milestones/fee.ts")).toBe(false);
  });
});
