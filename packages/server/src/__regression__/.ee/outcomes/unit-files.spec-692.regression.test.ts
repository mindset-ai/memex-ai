// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 ac-9 — all of this unit's code sits under the Enterprise Edition marker with its
// licence header, and its new names say Outcome and behaviour.
//
// UNIT_CODE_FILES is the closed list of every code file spec-692 (Unit 1 of Outcomes) added.
// It was taken from `git diff --diff-filter=A 41145937 HEAD` on the integration branch, minus
// spec-693's own files (that PR ships alongside, and is not this unit) and minus the
// migrations, which are SQL. For each file on it:
//   1. its path is inside a `.ee` directory, in fact a `.ee/outcomes/` one;
//   2. its first line is exactly the Enterprise Edition header;
//   3. no identifier it exports says "milestone", except one on ALLOWED_MILESTONE_EXPORTS.
//
// Two checks keep the list honest, because a closed list can go stale:
//   - every code file under a `.ee/outcomes/` directory, and every file named for spec-692,
//     is on the list (so a new file of this unit's kind cannot be left off it);
//   - where git still holds develop 41145937 (a local clone; CI checks out one commit), the
//     list equals what the diff says this unit added.
// What it cannot see: in a shallow clone, a file a LATER change adds outside `.ee` with no
// spec-692 in its name. The licence-marker guards (ee-boundary.spec-672, licence-exception)
// cover `.ee` code wherever it sits; this test covers this unit's set.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { isEeMarked, isOutcomesEePath } from "../../licence-marker.js";

const AC9 = "mindset-prod/memex-building-itself/specs/spec-692/acs/ac-9";

const REPO_ROOT = join(__dirname, "..", "..", "..", "..", "..", "..");
const EE_HEADER = "// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).";
const CODE = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "coverage", ".turbo", "test-results", "playwright-report"]);

/** develop at the point this unit branched; spec-693's tip, whose added files are not this unit's. */
const BASE = "41145937";
const SPEC_693_TIP = "d5422fe0";

const UNIT_CODE_FILES: readonly string[] = [
  "packages/server/scripts/.ee/outcomes/outcome-events-partitions.mjs",
  "packages/server/scripts/.ee/outcomes/replay-usage-events.ts",
  "packages/server/src/__regression__/.ee/outcomes/licence-exception.spec-692.regression.test.ts",
  "packages/server/src/__regression__/.ee/outcomes/unit-files.spec-692.regression.test.ts",
  "packages/server/src/__smoke__/.ee/outcomes/outcome-events.spec-692.smoke.test.ts",
  "packages/server/src/db/.ee/outcomes/migration-chain.spec-692.integration.test.ts",
  "packages/server/src/db/.ee/outcomes/outcome-events-rls.spec-692.rls-restricted.test.ts",
  "packages/server/src/db/.ee/outcomes/outcome-events-schema.spec-692.integration.test.ts",
  "packages/server/src/db/.ee/outcomes/schema.ts",
  "packages/server/src/routes/.ee/outcomes/events.spec-692.integration.test.ts",
  "packages/server/src/routes/.ee/outcomes/events.ts",
  "packages/server/src/routes/.ee/outcomes/index.ts",
  "packages/server/src/routes/.ee/outcomes/page-read.spec-692.integration.test.ts",
  "packages/server/src/routes/.ee/outcomes/page-read.ts",
  "packages/server/src/routes/.ee/outcomes/sending-keys.ts",
  "packages/server/src/services/.ee/outcomes/accept-rules.spec-692.test.ts",
  "packages/server/src/services/.ee/outcomes/accept.ts",
  "packages/server/src/services/.ee/outcomes/admission.ts",
  "packages/server/src/services/.ee/outcomes/counts.ts",
  "packages/server/src/services/.ee/outcomes/drain.ts",
  "packages/server/src/services/.ee/outcomes/forwarder-deploy-wiring.test.ts",
  "packages/server/src/services/.ee/outcomes/forwarder-sink.integration.test.ts",
  "packages/server/src/services/.ee/outcomes/forwarder-sink.ts",
  "packages/server/src/services/.ee/outcomes/index.ts",
  "packages/server/src/services/.ee/outcomes/measure.spec-692.integration.test.ts",
  "packages/server/src/services/.ee/outcomes/measure.ts",
  "packages/server/src/services/.ee/outcomes/outcome-events-paths.spec-692.rls-restricted.test.ts",
  "packages/server/src/services/.ee/outcomes/outcome-view.spec-692.integration.test.ts",
  "packages/server/src/services/.ee/outcomes/outcome-view.ts",
  "packages/server/src/services/.ee/outcomes/page-allowlist.spec-692.test.ts",
  "packages/server/src/services/.ee/outcomes/page-allowlist.ts",
  "packages/server/src/services/.ee/outcomes/rate-limit.ts",
  "packages/server/src/services/.ee/outcomes/refusals.ts",
  "packages/server/src/services/.ee/outcomes/retention.spec-692.integration.test.ts",
  "packages/server/src/services/.ee/outcomes/sending-keys.ts",
  "packages/server/src/services/.ee/outcomes/subject-hash.ts",
  "packages/shared/src/.ee/outcomes/forwarded-events.spec-692.test.ts",
  "packages/shared/src/.ee/outcomes/index.ts",
  "packages/shared/src/.ee/outcomes/set-measure-prompt.spec-692.test.ts",
  "packages/ui/e2e/.ee/outcomes/journey-139-spec-692-outcome-page.spec.ts",
  "packages/ui/src/api/.ee/outcomes/outcomePage.spec-692.test.ts",
  "packages/ui/src/api/.ee/outcomes/outcomePage.ts",
  "packages/ui/src/components/.ee/outcomes/OutcomeDailyLine.tsx",
  "packages/ui/src/components/.ee/outcomes/OutcomePage.spec-692.test.tsx",
  "packages/ui/src/components/.ee/outcomes/OutcomePage.tsx",
  "packages/ui/src/components/.ee/outcomes/OutcomePage.unlisted.spec-692.test.ts",
  "packages/ui/src/components/.ee/outcomes/index.ts",
];

/**
 * Exported names in this unit's files that may say "milestone". Closed: an entry is allowed
 * only where it names an EXISTING milestone table or type (an Outcome is
 * `milestones.document_id`, a behaviour is `milestone_acs.id`), never for a new concept.
 * Today no exported name needs it: the unit reads `milestoneAcs` and friends by import, and
 * an import is not a new name. Add an entry with its reason, or rename the export.
 */
const ALLOWED_MILESTONE_EXPORTS: ReadonlyMap<string, string> = new Map<string, string>([]);

/**
 * Every identifier a source exports: declarations (`export function|const|let|var|class|
 * interface|type|enum|namespace X`, `export default function X`) and named lists
 * (`export { a, b as c }`, `export type { … }`, re-exports included), taking the exported
 * name, not the local one.
 */
function exportedIdentifiers(source: string): string[] {
  const names: string[] = [];
  const declaration =
    /^\s*export\s+(?:declare\s+)?(?:default\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|const|let|var|class|interface|type|enum|namespace)\s+([A-Za-z_$][\w$]*)/gm;
  for (const m of source.matchAll(declaration)) names.push(m[1]!);
  const list = /^\s*export\s+(?:type\s+)?\{([^}]*)\}/gm;
  for (const m of source.matchAll(list)) {
    for (const part of m[1]!.split(",")) {
      const spec = part.replace(/^\s*type\s+/, "").trim();
      if (!spec) continue;
      const alias = spec.split(/\s+as\s+/);
      names.push((alias[1] ?? alias[0]!).trim());
    }
  }
  return names;
}

/** The exported names in `files` that say "milestone" and are not allowed, as `file: name`. */
function milestoneNamedExports(
  files: readonly string[],
  read: (path: string) => string,
  allowed: ReadonlyMap<string, string> = ALLOWED_MILESTONE_EXPORTS,
): string[] {
  const out: string[] = [];
  for (const file of files) {
    if (!CODE.test(file)) continue;
    for (const name of exportedIdentifiers(read(file))) {
      if (/milestone/i.test(name) && !allowed.has(name)) out.push(`${file}: ${name}`);
    }
  }
  return out;
}

/** The files among `files` that are not inside a `.ee/outcomes/` directory, or lack the header. */
function outsideTheMarker(files: readonly string[], read: (path: string) => string): string[] {
  return files.filter(
    (file) => !isEeMarked(file) || !isOutcomesEePath(file) || read(file).split("\n", 1)[0] !== EE_HEADER,
  );
}

const read = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf8");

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

function git(args: string[]): string | null {
  try {
    return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}

const baseReachable =
  git(["cat-file", "-e", `${BASE}^{commit}`]) !== null && git(["cat-file", "-e", `${SPEC_693_TIP}^{commit}`]) !== null;

describe("spec-692 ac-9: this unit's code is Enterprise Edition, and its names say Outcome", () => {
  it("every code file the unit added exists, sits under .ee/outcomes/ and opens with the header", () => {
    tagAc(AC9);
    expect(UNIT_CODE_FILES.filter((f) => !existsSync(join(REPO_ROOT, f)))).toEqual([]);
    expect(outsideTheMarker(UNIT_CODE_FILES, read)).toEqual([]);
  });

  it("no identifier those files export says milestone, outside the closed allow-list", () => {
    tagAc(AC9);
    expect(milestoneNamedExports(UNIT_CODE_FILES, read)).toEqual([]);
    // The scan reads the real files (not an empty set): the unit exports Outcome names.
    const all = UNIT_CODE_FILES.flatMap((f) => exportedIdentifiers(read(f)));
    expect(all).toEqual(expect.arrayContaining(["outcomeEvents", "setBehaviourMeasure", "OutcomePage"]));
  });

  it("positive control: the checks report a planted file outside .ee, a missing header and a milestone export", () => {
    tagAc(AC9);
    const planted: Record<string, string> = {
      "packages/server/src/services/outcome-counts.ts": `${EE_HEADER}\nexport const x = 1;\n`,
      "packages/server/src/services/.ee/other/counts.ts": `${EE_HEADER}\nexport const x = 1;\n`,
      "packages/server/src/services/.ee/outcomes/no-header.ts": "// a comment\nexport const x = 1;\n",
      "packages/server/src/services/.ee/outcomes/ok.ts": `${EE_HEADER}\nexport const x = 1;\n`,
      "packages/server/src/services/.ee/outcomes/named.ts": [
        EE_HEADER,
        "export async function milestoneCount() {}",
        "export interface OutcomeMilestoneView {}",
        "const local = 1;",
        "export { local as milestoneLocal, outcomeOk };",
        "export type { MilestoneAc as Behaviour } from '../../db/schema.js';",
        "export const behaviourCount = 1;",
      ].join("\n"),
    };
    const readPlanted = (p: string) => planted[p]!;
    expect(outsideTheMarker(Object.keys(planted), readPlanted)).toEqual([
      "packages/server/src/services/outcome-counts.ts",
      "packages/server/src/services/.ee/other/counts.ts",
      "packages/server/src/services/.ee/outcomes/no-header.ts",
    ]);
    expect(milestoneNamedExports(Object.keys(planted), readPlanted)).toEqual([
      "packages/server/src/services/.ee/outcomes/named.ts: milestoneCount",
      "packages/server/src/services/.ee/outcomes/named.ts: OutcomeMilestoneView",
      "packages/server/src/services/.ee/outcomes/named.ts: milestoneLocal",
    ]);
    // An allowed name passes, and only that name.
    const allowed = new Map([["milestoneCount", "planted: names an existing milestone type"]]);
    expect(milestoneNamedExports(Object.keys(planted), readPlanted, allowed)).toEqual([
      "packages/server/src/services/.ee/outcomes/named.ts: OutcomeMilestoneView",
      "packages/server/src/services/.ee/outcomes/named.ts: milestoneLocal",
    ]);
  });

  it("the list is complete: every code file under .ee/outcomes/ and every spec-692 file is on it", () => {
    tagAc(AC9);
    const onDisk = ["packages", "scripts"]
      .flatMap((r) => walk(r))
      .filter((f) => CODE.test(f) && (isOutcomesEePath(f) || /spec-?692/.test(f.split("/").pop()!)));
    expect(onDisk.length).toBeGreaterThan(40);
    expect(onDisk.filter((f) => !UNIT_CODE_FILES.includes(f)).sort()).toEqual([]);
  });

  it.skipIf(!baseReachable)("where git holds develop 41145937, the list is exactly what the unit added", () => {
    tagAc(AC9);
    const added = (range: string) =>
      (git(["diff", "--name-only", "--diff-filter=A", range]) ?? "").split("\n").filter(Boolean);
    const spec693 = new Set(added(`${BASE}..${SPEC_693_TIP}`));
    // Committed files, plus any not yet committed on this working copy (a run before commit).
    const untracked = (git(["ls-files", "--others", "--exclude-standard"]) ?? "").split("\n").filter((f) => f.startsWith("packages/") || f.startsWith("scripts/"));
    const unit = [...new Set([...added(`${BASE}`), ...untracked])]
      .filter((f) => !spec693.has(f) && CODE.test(f))
      .filter((f) => existsSync(join(REPO_ROOT, f)))
      .sort();
    expect(unit).toEqual([...UNIT_CODE_FILES].sort());
  });
});
