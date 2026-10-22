// spec-589 t-10 / ac-21 — the copy spec-409 left behind must not come back.
//
// spec-409 removed the old pause (documents.paused_at, a board toggle that hid paused
// cards) but left comments and agent-facing strings saying search excludes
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
//
// A phrase can wrap: a comment continues on the next `//` or ` *` line, a string on the
// next `"…" +` line. Each line is therefore also read joined to its continuation, and a
// line is reported once however many patterns or windows hit it.
//
// The old `spec-pause` HIDDEN_FEATURES slug is retired too: the new pause UI is not gated
// by any slug, so the docs and deploy examples must not offer it for reuse.

import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";

const AC21 = "mindset-prod/memex-building-itself/specs/spec-589/acs/ac-21";
const PACKAGES = join(__dirname, "..", "..", "..");
const REPO_ROOT = join(PACKAGES, "..");
const ROOTS = ["server/src", "shared/src", "ui/src"].map((r) => join(PACKAGES, r));

const PAIR = String.raw`\s*(?:\/|\+|and)\s*`;
const NOT_NEGATED = String.raw`(?<!(?:\bnever|\bnot|n't|\bno longer)\s+)`;

// Each pattern names one way the removed pause was described. Keep them specific: the
// word "paused" alone is fine (ConsoleDemo, Pulse and the presence heartbeat use it for
// unrelated things, and the new pause is described with it too).
const STALE_PHRASINGS: ReadonlyArray<{ label: string; re: RegExp }> = [
  { label: "the removed board toggle", re: /show[- ]paused\s+toggle/i },
  { label: "the removed board toggle", re: /["'`]Show paused["'`]/ },
  { label: "search excluding paused content", re: /paused content is excluded/i },
  { label: "search excluding paused content", re: new RegExp(String.raw`exclud\w*\s+archived${PAIR}paused`, "i") },
  { label: "search excluding paused content", re: new RegExp(String.raw`exclud\w*\s+paused${PAIR}archived`, "i") },
  {
    label: "search excluding paused content",
    re: new RegExp(String.raw`(?:archived${PAIR}paused|paused${PAIR}archived)\s+(?:content\s+)?(?:is\s+|are\s+)?excluded`, "i"),
  },
  { label: "search excluding paused content", re: new RegExp(String.raw`drops\s+archived${PAIR}paused`, "i") },
  {
    label: "search excluding paused content",
    re: new RegExp(String.raw`${NOT_NEGATED}\b(?:excludes?|excluding|hides?|hiding)\s+paused\b`, "i"),
  },
  // "archived/paused" and "archived + paused" were always the old pairing: one hidden
  // bucket the search and assignee lanes dropped together.
  { label: "the old archived/paused bucket", re: /archived\s*[/+]\s*paused|paused\s*[/+]\s*archived/i },
  { label: "the removed UI-only flag", re: /\*\*paused\*\*\s*—\s*work is suspended/i },
  // The `spec` tool description (agent/handlers/lifecycle.ts) — t-3 rewrites it.
  { label: "pause as a status move", re: /moves and pauses are supported/i },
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

// A line continues onto the next when the next is another comment line, or when this one
// ends a string with `+` and the next starts one.
const COMMENT_LEAD = /^\s*(?:\/\/+|\*(?!\/)|#)\s*/;
const STRING_TAIL = /["'`]\s*\+\s*$/;
const STRING_LEAD = /^\s*["'`]/;

function continuation(line: string, next: string | undefined): string | null {
  if (next === undefined) return null;
  if (COMMENT_LEAD.test(line) && COMMENT_LEAD.test(next)) return next.replace(COMMENT_LEAD, "");
  if (STRING_TAIL.test(line) && STRING_LEAD.test(next)) return next.replace(STRING_LEAD, "");
  return null;
}

/** One report per offending line: `rel:line (labels): text`. */
function scanText(text: string, rel: string): string[] {
  const lines = text.split(/\r?\n/);
  return lines.flatMap((line, i) => {
    const next = continuation(line, lines[i + 1]);
    const joined = next === null ? line : `${line.replace(STRING_TAIL, "")} ${next}`;
    const nextAlone = next ?? "";
    const labels = new Set(
      STALE_PHRASINGS.filter(
        ({ re }) => re.test(line) || (re.test(joined) && !re.test(nextAlone)),
      ).map(({ label }) => label),
    );
    return labels.size === 0
      ? []
      : [`${rel}:${i + 1} (${[...labels].join("; ")}): ${line.trim().slice(0, 160)}`];
  });
}

function findStaleMentions(): string[] {
  return ROOTS.flatMap(walk).flatMap((file) =>
    scanText(readFileSync(file, "utf8"), relative(PACKAGES, file).split(sep).join("/")),
  );
}

// Where the HIDDEN_FEATURES slug list is documented or exemplified.
const SLUG_DOCS = [
  "docs/feature-hiding.md",
  "scripts/deploy-config.sh",
  "scripts/deploy.env.example",
  "packages/ui/src/utils/featureFlags.ts",
  "packages/server/src/services/auth.ts",
];
const RETIRED_SLUG = /\bspec-pause\b/;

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
      'a "Show paused" checkbox',
      "Archived and paused content is excluded by default.",
      "Excludes archived/paused content by default.",
      "searchMemex already excludes archived + paused content",
      "excludes paused and archived Specs",
      "archived AND paused excluded",
      "paused/archived are excluded",
      "searchMemex drops archived/paused already",
      "Include archived / paused content. Default false.",
      "Include Issues on archived/paused Specs. Default false.",
      "search hides paused Specs",
      "- **paused** — work is suspended. Visible in lists, but not active.",
      "backward moves and pauses are supported.",
    ];
    for (const s of samples) {
      expect(scanText(s, "sample"), s).toHaveLength(1);
    }
    // The new meaning, its UI copy, and unrelated uses of the word must not trip it.
    const fine = [
      "Archived content is excluded by default; paused Specs are included.",
      "an Issue may be raised against a Spec that is paused, archived or neither",
      "Search never hides paused Specs.",
      "search doesn't hide paused Specs",
      "Show paused Specs in place on the board",
      "Paused by Ada on 3 Oct: waiting on the fix",
      "taking control pauses the carousel",
      "the poll pauses while the tab is hidden",
    ];
    for (const s of fine) {
      expect(scanText(s, "sample"), s).toEqual([]);
    }
  });

  it("catches a phrasing that wraps across comment or string lines, and reports it once", () => {
    tagAc(AC21);
    const wrappedComment = [
      "// (kind:'spec'). searchMemex already excludes archived +",
      "// paused content; we additionally drop `done`",
    ].join("\n");
    expect(scanText(wrappedComment, "c")).toEqual([
      expect.stringMatching(/^c:1 \(search excluding paused content; the old archived\/paused bucket\)/),
    ]);
    const wrappedJsdoc = ["/**", " * Search drops archived and", " * paused content.", " */"].join("\n");
    expect(scanText(wrappedJsdoc, "j")).toHaveLength(1);
    const wrappedString = [
      '  "Issue registered on one Spec is discoverable from another. Excludes archived " +',
      '  "and paused content by default."',
    ].join("\n");
    expect(scanText(wrappedString, "s")).toHaveLength(1);
    // A hit wholly on the second line is reported on that line only.
    const secondOnly = ["// unrelated opening line", "// Excludes archived/paused content."].join("\n");
    expect(scanText(secondOnly, "d")).toEqual([expect.stringMatching(/^d:2 /)]);
  });

  it("no production source in server, shared or ui uses the old phrasings", () => {
    tagAc(AC21);
    expect(findStaleMentions()).toEqual([]);
  });

  it("the retired `spec-pause` HIDDEN_FEATURES slug is not offered in the docs or examples", () => {
    tagAc(AC21);
    const hits = SLUG_DOCS.flatMap((rel) =>
      readFileSync(join(REPO_ROOT, rel), "utf8")
        .split(/\r?\n/)
        .flatMap((line, i) => (RETIRED_SLUG.test(line) ? [`${rel}:${i + 1}: ${line.trim()}`] : [])),
    );
    expect(hits).toEqual([]);
  });
});
