// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 dec-8 (ac-19) — the three milestone licence guards make one exception, for
// `.ee/outcomes/`, and it is no wider than that. The guards call three functions in
// licence-marker.ts; this file drives those functions with planted paths and sources, the
// way spec-591's guard plants files, so each side of the line is shown to hold:
//   allowed        a file under `.ee/outcomes/` naming a milestone table
//                  a core milestone file importing from `.ee/outcomes/`
//   still refused  an Enterprise file anywhere else that says "milestone"
//                  an `.ee` path inside the milestone folders, `.ee/outcomes/` included
//                  a milestone file importing any other `.ee` module
//
// ac-10 — and every source file under a `.ee/outcomes/` directory opens with the
// Enterprise Edition header, as does every `*.spec-692.*` file, wherever it sits.

import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  eeFilesNamingMilestones,
  eeImportsOutsideOutcomes,
  isEeMarked,
  isOutcomesEePath,
} from "../../licence-marker.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-692/acs/ac-${n}`;

const REPO_ROOT = join(__dirname, "..", "..", "..", "..", "..", "..");
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "coverage", ".turbo", "test-results", "playwright-report"]);
const SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
const EE_HEADER = "// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).";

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

const read = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf8");
const ALL_FILES = ["packages", "scripts"].flatMap((r) => walk(r));

// The same path rule the spec-592 and spec-593 guards apply to every file in the
// milestone folders. It is unchanged by spec-692, and restated here to show it still bites.
const EE_PATH = /(^|[/.])ee([/.]|$)/;

const NAMES_A_MILESTONE_TABLE = 'import { milestoneAcs } from "../../schema.js";\n';

describe("spec-692 ac-19: what the exception allows", () => {
  it("a file under .ee/outcomes/ that names a milestone table is not reported", () => {
    tagAc(AC(19));
    const planted = [
      "packages/server/src/services/.ee/outcomes/counts.ts",
      "packages/server/src/routes/.ee/outcomes/page-read.ts",
      "packages/ui/src/components/.ee/outcomes/OutcomePage.tsx",
      "packages/server/src/services/.ee/outcomes/deeper/still-inside.ts",
    ];
    expect(planted.every(isEeMarked)).toBe(true);
    expect(eeFilesNamingMilestones(planted, () => NAMES_A_MILESTONE_TABLE)).toEqual([]);
  });

  it("the real file that does so exists, so the allowance is exercised and not only planted", () => {
    tagAc(AC(19));
    const schema = "packages/server/src/db/.ee/outcomes/schema.ts";
    expect(read(schema)).toMatch(/milestoneAcs/);
    expect(isOutcomesEePath(schema)).toBe(true);
    expect(eeFilesNamingMilestones(ALL_FILES, read)).toEqual([]);
  });

  it("a core milestone file importing from .ee/outcomes/ is not reported", () => {
    tagAc(AC(19));
    const handler = [
      'import { setBehaviourMeasure } from "../../services/.ee/outcomes/measure.js";',
      "import { readOutcomeView } from '../.ee/outcomes/outcome-view.js';",
      'import { OutcomeSteps } from "../../.ee/outcomes/OutcomeSteps";',
    ].join("\n");
    expect(eeImportsOutsideOutcomes(handler)).toEqual([]);
  });
});

describe("spec-692 ac-19: what the exception does not allow", () => {
  it("an Enterprise file anywhere else that says milestone is still reported", () => {
    tagAc(AC(19));
    const elsewhere = [
      "packages/server/src/services/.ee/slack/users.ts",
      "packages/server/src/services/.ee/outcome/counts.ts",
      "packages/server/src/services/.ee/outcomes.ts",
      "packages/server/src/services/.ee/outcomes-extra/counts.ts",
      "packages/server/src/services/outcomes/.ee/counts.ts",
      "packages/server/src/services/outcomes/counts.ee.ts",
      "packages/server/src/services/.eex/outcomes/not-marked.ee.ts",
      "packages/ui/src/components/.ee/OutcomePage.tsx",
    ];
    expect(elsewhere.every(isEeMarked)).toBe(true);
    expect(eeFilesNamingMilestones(elsewhere, () => NAMES_A_MILESTONE_TABLE)).toEqual(elsewhere);
    // And an EE file that does not say the word is not reported: the finding is the word.
    expect(eeFilesNamingMilestones(elsewhere, () => "export const a = 1;\n")).toEqual([]);
  });

  it("a fair-code file is never this guard's finding, whatever it says", () => {
    tagAc(AC(19));
    expect(eeFilesNamingMilestones(["packages/server/src/services/milestones/index.ts"], () => NAMES_A_MILESTONE_TABLE)).toEqual([]);
  });

  it("an .ee path inside the milestone folders still fails the path rule, .ee/outcomes/ included", () => {
    tagAc(AC(19));
    const inside = [
      "packages/server/src/services/milestones/.ee/measure.ts",
      "packages/server/src/services/milestones/.ee/outcomes/measure.ts",
      "packages/server/src/services/milestones/measure.ee.ts",
      "packages/ui/src/components/milestones/.ee/outcomes/OutcomeSteps.tsx",
    ];
    expect(inside.filter((p) => EE_PATH.test(p))).toEqual(inside);
    expect(inside.every(isEeMarked)).toBe(true);
  });

  it("the real milestone folders hold no .ee path", () => {
    tagAc(AC(19));
    const folders = ["packages/server/src/services/milestones/", "packages/ui/src/components/milestones/"];
    const inFolders = ALL_FILES.filter((p) => folders.some((f) => p.startsWith(f)));
    expect(inFolders.length).toBeGreaterThan(40);
    expect(inFolders.filter((p) => EE_PATH.test(p))).toEqual([]);
  });

  it("a milestone file importing any other .ee module is still reported", () => {
    tagAc(AC(19));
    const source = [
      'import { postToSlack } from "../.ee/slack/client.js";',
      'import { notify } from "../.ee/discord/webhook.js";',
      'import { gate } from "./gate.ee.js";',
      'import { counts } from "../.ee/outcome/counts.js";',
      'import { counts2 } from "../.ee/outcomes-extra/counts.js";',
      'import { flat } from "../.ee/outcomes.js";',
      'import { escape } from "../.ee/outcomes/../slack/client.js";',
      "import { single } from '../.ee/slack/users.js';",
      'import { allowed } from "../.ee/outcomes/measure.js";',
      'import { core } from "./stage.js";',
    ].join("\n");
    expect(eeImportsOutsideOutcomes(source)).toEqual([
      "../.ee/slack/client.js",
      "../.ee/discord/webhook.js",
      "./gate.ee.js",
      "../.ee/outcome/counts.js",
      "../.ee/outcomes-extra/counts.js",
      "../.ee/outcomes.js",
      "../.ee/outcomes/../slack/client.js",
      "../.ee/slack/users.js",
    ]);
  });

  it("the real milestone files import no EE module outside .ee/outcomes/", () => {
    tagAc(AC(19));
    const milestoneSources = ALL_FILES.filter(
      (p) =>
        /\.(ts|tsx)$/.test(p) &&
        (p.startsWith("packages/server/src/services/milestones/") ||
          p.startsWith("packages/ui/src/components/milestones/") ||
          /^packages\/server\/src\/(agent\/handlers\/milestone|routes\/milestones)[^/]*$/.test(p)),
    );
    expect(milestoneSources.length).toBeGreaterThan(40);
    expect(milestoneSources.filter((p) => eeImportsOutsideOutcomes(read(p)).length > 0)).toEqual([]);
  });

  it("the path predicate is an exact .ee segment followed by an exact outcomes directory", () => {
    tagAc(AC(19));
    expect(isOutcomesEePath("packages/server/src/services/.ee/outcomes/index.ts")).toBe(true);
    expect(isOutcomesEePath("packages/server/src/services/.ee/outcomes/a/b.ts")).toBe(true);
    expect(isOutcomesEePath("packages/server/src/services/.ee/outcomes")).toBe(false);
    expect(isOutcomesEePath("packages/server/src/services/.ee/outcomes.ts")).toBe(false);
    expect(isOutcomesEePath("packages/server/src/services/.ee/slack/outcomes/x.ts")).toBe(false);
    expect(isOutcomesEePath("packages/server/src/services/ee/outcomes/x.ts")).toBe(false);
    expect(isOutcomesEePath("packages/server/src/services/outcomes/x.ts")).toBe(false);
  });
});

describe("spec-692 ac-10: this unit's files sit under the Enterprise Edition marker", () => {
  const OUTCOMES_SOURCES = ALL_FILES.filter((p) => isOutcomesEePath(p) && SOURCE.test(p));
  const firstLine = (p: string) => read(p).split("\n", 1)[0];

  it("the walk finds the .ee/outcomes/ directories t-1 laid, in server, ui and shared", () => {
    tagAc(AC(10));
    expect(OUTCOMES_SOURCES).toEqual(
      expect.arrayContaining([
        "packages/server/src/db/.ee/outcomes/schema.ts",
        "packages/server/src/services/.ee/outcomes/index.ts",
        "packages/server/src/routes/.ee/outcomes/index.ts",
        "packages/ui/src/components/.ee/outcomes/index.ts",
        "packages/shared/src/.ee/outcomes/index.ts",
      ]),
    );
  });

  it("every source file under .ee/outcomes/ opens with the header", () => {
    tagAc(AC(10));
    expect(OUTCOMES_SOURCES.filter((p) => firstLine(p) !== EE_HEADER)).toEqual([]);
  });

  it("every file named for spec-692 that is TypeScript sits under an .ee path", () => {
    tagAc(AC(10));
    const named = ALL_FILES.filter((p) => /spec-?692/i.test(p) && /\.(ts|tsx)$/.test(p));
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((p) => !isEeMarked(p))).toEqual([]);
  });
});
