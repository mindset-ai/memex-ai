// spec-589 t-10 / ac-21 — the copy spec-409 left behind must not come back.
//
// spec-409 removed the old pause (documents.paused_at, a "Show paused" board toggle that
// hid paused cards) but left comments and agent-facing strings saying search excludes
// "archived/paused" content. spec-589 brings pause back with a different meaning: a
// paused Spec stays readable, searchable and on the board; only agent WORK stops and asks
// (dec-1, dec-2). Search excludes archived content only. Any of the phrasings below now
// describes behaviour that does not exist, so an agent reading it would hide paused Specs
// from itself.
//
// Scope: production source in server/shared/ui plus the server's guidance JSON. Test files
// are skipped — they legitimately quote these phrasings (this one does), and renaming an
// older Spec's test titles would orphan that Spec's AC test identifiers. Migrations under
// packages/server/drizzle are history and are not under src/, so they are never scanned.

import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";

const AC21 = "mindset-prod/memex-building-itself/specs/spec-589/acs/ac-21";
const PACKAGES = join(__dirname, "..", "..", "..");
const ROOTS = ["server/src", "shared/src", "ui/src"].map((r) => join(PACKAGES, r));

// Each pattern names one way the removed pause was described. Keep them specific: the
// word "paused" alone is fine (ConsoleDemo, Pulse and the presence heartbeat use it for
// unrelated things, and the new pause is described with it too).
const STALE_PHRASINGS: ReadonlyArray<{ label: string; re: RegExp }> = [
  { label: "the removed board toggle", re: /show[- ]paused/i },
  { label: "search excluding paused content", re: /paused content is excluded/i },
  { label: "search excluding paused content", re: /exclud\w*\s+archived\s*(?:\/|\+|and)\s*paused/i },
  { label: "search excluding paused content", re: /archived\s*(?:\/|\+|and)\s*paused\s+(?:content\s+)?(?:is\s+|are\s+)?excluded/i },
  { label: "search excluding paused content", re: /drops\s+archived\s*(?:\/|\+|and)\s*paused/i },
  // "archived/paused" and "archived + paused" were always the old pairing: one hidden
  // bucket the search and assignee lanes dropped together.
  { label: "the old archived/paused bucket", re: /archived\s*[/+]\s*paused/i },
  { label: "the removed UI-only flag", re: /\*\*paused\*\*\s*—\s*work is suspended/i },
];

const SOURCE_EXT = /\.(ts|tsx|mts|cts|js|mjs|json|md)$/;
const TEST_FILE = /\.(test|spec)\.(ts|tsx|mts|js|mjs)$/;
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "coverage", ".logs"]);

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (SKIP_DIRS.has(name)) return [];
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return walk(full);
    return SOURCE_EXT.test(name) && !TEST_FILE.test(name) ? [full] : [];
  });
}

function findStaleMentions(): string[] {
  return ROOTS.flatMap(walk).flatMap((file) => {
    const lines = readFileSync(file, "utf8").split(/\r?\n/);
    const rel = relative(PACKAGES, file).split(sep).join("/");
    return lines.flatMap((line, i) =>
      STALE_PHRASINGS.filter(({ re }) => re.test(line)).map(
        ({ label }) => `${rel}:${i + 1} (${label}): ${line.trim().slice(0, 160)}`,
      ),
    );
  });
}

describe("spec-589 ac-21 — no copy describes the pause spec-409 removed", () => {
  it("scans a real source tree (the guard is not vacuous)", () => {
    tagAc(AC21);
    const files = ROOTS.flatMap(walk);
    expect(files.length).toBeGreaterThan(500);
    expect(files.some((f) => f.endsWith(join("guidance", "phases.json")))).toBe(true);
    expect(files.some((f) => f.endsWith("scaffold-data.ts"))).toBe(true);
  });

  it("every pattern still catches the phrasing it names", () => {
    tagAc(AC21);
    const samples = [
      "SpecList's show-paused toggle",
      "Show paused",
      "Archived and paused content is excluded by default.",
      "Excludes archived/paused content by default.",
      "searchMemex already excludes archived + paused content",
      "archived AND paused excluded",
      "searchMemex drops archived/paused already",
      "Include archived / paused content. Default false.",
      "Include Issues on archived/paused Specs. Default false.",
      "- **paused** — work is suspended. Visible in lists, but not active.",
    ];
    for (const s of samples) {
      expect(STALE_PHRASINGS.some(({ re }) => re.test(s)), s).toBe(true);
    }
    // The new meaning, and unrelated uses of the word, must not trip it.
    const fine = [
      "Archived content is excluded by default; paused Specs are included.",
      "taking control pauses the carousel",
      "the poll pauses while the tab is hidden",
    ];
    for (const s of fine) {
      expect(STALE_PHRASINGS.some(({ re }) => re.test(s)), s).toBe(false);
    }
  });

  it("no production source in server, shared or ui uses the old phrasings", () => {
    tagAc(AC21);
    expect(findStaleMentions()).toEqual([]);
  });
});
