// "milestone" means a delivery Milestone; the onboarding journey says journeyMilestone (spec-582).
//
//   node scripts/ci/check-journey-milestone-vocab.mjs    # offline lane (`make check`)
//
// Why this exists: the onboarding journey called its step-completion signals
// "milestones" before Memex had Milestones. spec-582 renamed the journey sense to
// journeyMilestone / journeyMilestones so delivery milestones own the plain word.
// We have paid this tax before (briefs → Specs, spec-105): a bare word shared by
// two features makes every grep, review and agent session work out which is meant.
//
// It is the SECOND line of defence. The internal journey-state types carry no
// `milestones` field, so a typed read of the old name already fails `tsc`. This
// covers what types miss: untyped test mocks, comments, and new identifiers.
//
// Rules (spec-582 ac-4):
// 1. Repo-wide, the journey-specific forms: `milestones` then `.`, `?.`, `!.` or
//    `['…']` and one of the eight journey keys (whitespace and newlines allowed
//    between the parts); a `milestones` key whose value nests a journey key or is
//    typed `Record<string, boolean>` (the mock forms); and the identifiers getUserMilestones,
//    collectUserMilestones, milestoneStepIds and `*_MILESTONE_STEP_IDS`. Delivery
//    milestones use none of the journey keys, so this never fires on their code.
// 2. Under the journey, onboarding and Home paths (JOURNEY_PATHS), any bare
//    `milestone` / `milestones`, case-insensitive — destructuring, object keys
//    and comments included.
//
// It reads TEXT, not the syntax tree, on purpose: comments are in scope, and so
// are `.md` and `.sql` files. A match inside a string literal is still the word.
//
// Named exceptions are by PATH and PATTERN, never by line number (EXCLUDED_PATHS,
// EXEMPT_SPANS). An exempt span is blanked before the rules run, so it can never
// hide anything outside its own characters.
//
// TWIN-GUARD [per std-2]: `scan` is the whole check, exported so the
// `@memex/shared` vitest suite (offline, a required CI job) asserts it too.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The eight step-completion signals of the onboarding journey (spec-305). */
export const JOURNEY_KEYS = [
  "identityConfirmed",
  "mcpConnected",
  "mcpToolCalled",
  "hasSpec",
  "hasResolvedDecision",
  "hasAc",
  "acVerified",
  "planGrounded",
];

/** Rule 2's scope: the paths that own the journey, where any bare word is the journey sense. */
export const JOURNEY_PATHS = [
  /^packages\/ui\/src\/(journeys|onboarding|components\/home|hooks)\//,
  /^packages\/ui\/src\/pages\/HomeCanvas[^/]*$/,
  /^packages\/server\/src\/journeys\//,
  /^packages\/server\/src\/services\/journey-state[^/]*$/,
  /^packages\/server\/src\/routes\/journey[^/]*$/,
];

/** Files never scanned. Each names the exception it carries. */
export const EXCLUDED_PATHS = [
  // Migrations are history, comments included (ac-3).
  /^packages\/server\/drizzle\//,
  // The spec-453 "See it verified" email family keeps its name whole.
  /^packages\/server\/src\/services\/email\//,
  // Usage-event descriptions: the spec.landing_shown text literally says
  // `milestones.mcpToolCalled`, and event descriptions are external contract.
  /^packages\/shared\/src\/usage-events-registry\.ts$/,
  /^packages\/shared\/EVENT-STANDARD\.md$/,
  // The guard and its own fixture test spell every banned form on purpose.
  /^scripts\/ci\/check-journey-milestone-vocab\.(mjs|d\.mts)$/,
  /^packages\/shared\/src\/journey-milestone-vocab\.spec-582\.test\.ts$/,
];

/** A boundary comment: a comment line citing the decision that keeps the wire name. */
const BOUNDARY_COMMENT = /^[ \t]*(\/\/|\/\*|\*).*\bspec-582\b.*\bdec-1\b.*$/gm;

/** Spans blanked before the rules run: `{ path?, pattern, why }`. A pattern with
 *  no path applies everywhere. Patterns must be global. */
export const EXEMPT_SPANS = [
  // spec-582 dec-1: the /api/me/journey-state wire field `milestones` survives at
  // its two server response literals and in the UI's wire type + mapping.
  {
    path: /^packages\/server\/src\/routes\/journey\.ts$/,
    pattern: /^[ \t]*milestones[ \t]*:[ \t]*state\.journeyMilestones\b.*$/gm,
    why: "dec-1 wire field (server response literal)",
  },
  { path: /^packages\/server\/src\/routes\/journey\.ts$/, pattern: BOUNDARY_COMMENT, why: "dec-1 boundary comment" },
  {
    path: /^packages\/ui\/src\/api\/journey\.ts$/,
    pattern: /^[ \t]*(readonly[ \t]+)?milestones\??[ \t]*:[ \t]*JourneyMilestones\b.*$/gm,
    why: "dec-1 wire field (JourneyStateWire)",
  },
  {
    path: /^packages\/ui\/src\/api\/journey\.ts$/,
    pattern: /^.*(\{[ \t]*milestones[ \t]*,[ \t]*\.\.\.\w+[ \t]*\}|\bjourneyMilestones[ \t]*:[ \t]*(\w+\.)?milestones\b).*$/gm,
    why: "dec-1 wire → internal mapping",
  },
  { path: /^packages\/ui\/src\/api\/journey\.ts$/, pattern: BOUNDARY_COMMENT, why: "dec-1 boundary comment" },
  // spec-582 dec-1: the wire contract's own tests read the wire field by its wire
  // name. The server API test: every line that reads `body.milestones` (also
  // `(await state(…)).body.milestones`), the bare word on that line included. Its
  // comments and test titles stay under the bare-word rule.
  {
    path: /^packages\/server\/src\/routes\/journey\.api\.test\.ts$/,
    pattern: /^.*\bbody\s*\??\.\s*milestones\b.*$/gm,
    why: "dec-1 wire contract test (server)",
  },
  // The UI mapping test: only the wire forms — a `milestones:` fixture key and
  // `milestones` named in a (not.)toHaveProperty assertion.
  {
    path: /^packages\/ui\/src\/api\/journey\.spec-582\.test\.ts$/,
    pattern: /(?<![\w$])["']?milestones["']?(?=\s*:)/g,
    why: "dec-1 wire fixture key (UI mapping test)",
  },
  {
    path: /^packages\/ui\/src\/api\/journey\.spec-582\.test\.ts$/,
    pattern: /\btoHaveProperty\(\s*(["'\x60])milestones\1/g,
    why: "dec-1 wire assertion (UI mapping test)",
  },
  // The spec-453 email family, wherever it is mentioned.
  { pattern: /verified[-_ ]?milestones?/gi, why: "spec-453 email family" },
  { pattern: /\w*VerifiedMilestone\w*/g, why: "spec-453 email family" },
  // experiments.outcome_rule is stored JSON read by the verdict sweep (ac-3).
  { pattern: /\b(outcome_rule|outcomeRule)\b[^\n]*?\{[ \t]*["']?milestone["']?[ \t]*:/g, why: "outcome_rule JSON" },
];

const KEYS = JOURNEY_KEYS.join("|");
/** Rule 1, access forms: `.key`, `?.key`, `!.key`, `['key']`, `?.['key']`. The
 *  `\b` before `milestones` keeps `journeyMilestones.hasSpec` clean. */
const ACCESS = [
  new RegExp(String.raw`\bmilestones\s*!?\s*\??\.\s*(${KEYS})\b`, "g"),
  new RegExp(String.raw`\bmilestones\s*!?\s*(?:\?\.\s*)?\[\s*(['"\x60])(${KEYS})\1\s*\]`, "g"),
];
/** Rule 1, mock-key forms: a `milestones` key whose value nests a journey key
 *  (`{ milestones: { hasSpec: true } }`) or is typed `Record<string, boolean>`.
 *  A delivery milestone never nests those keys; `{ milestones: [ms1] }` passes. */
const MOCK_KEYS = [
  new RegExp(String.raw`(?<![\w$])(["']?)milestones\1\s*:\s*\{\s*(["']?)(${KEYS})\2\s*:`, "g"),
  /(?<![\w$])(["']?)milestones\1\s*\??\s*:\s*Record\s*<\s*string\s*,\s*boolean\s*>/g,
];
/** Rule 1, banned identifiers, with the spelling each one became. */
const IDENTIFIERS = [
  { pattern: /\bgetUserMilestones\b/g, suggest: () => "getUserJourneyMilestones" },
  { pattern: /\bcollectUserMilestones\b/g, suggest: () => "collectUserJourneyMilestones" },
  { pattern: /\bmilestoneStepIds\b/g, suggest: () => "journeyMilestoneStepIds" },
  // `*_MILESTONE_STEP_IDS`, except the renamed `*_JOURNEY_MILESTONE_STEP_IDS`.
  {
    pattern: /\b\w*_MILESTONE_STEP_IDS\b/g,
    allowed: (m) => m.endsWith("_JOURNEY_MILESTONE_STEP_IDS"),
    suggest: (m) => m.replace(/_MILESTONE_STEP_IDS$/, "_JOURNEY_MILESTONE_STEP_IDS"),
  },
];
/** Rule 2. `\b` keeps `journeyMilestone` and `ONBOARDING_JOURNEY_MILESTONE` clean. */
const BARE = /\bmilestones?\b/gi;

/** The journey spelling of a bare word, keeping its case. */
function journeySpelling(word) {
  if (word === word.toUpperCase()) return `JOURNEY_${word}`;
  if (word[0] === word[0].toUpperCase()) return `Journey${word}`;
  return `journey${word[0].toUpperCase()}${word.slice(1)}`;
}

/** `text` with every exempt span for `path` replaced by spaces (newlines kept). */
function masked(path, text) {
  let out = text;
  for (const { path: where, pattern } of EXEMPT_SPANS) {
    if (where && !where.test(path)) continue;
    out = out.replace(pattern, (m) => m.replace(/[^\n]/g, " "));
  }
  return out;
}

function lineAt(starts, index) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= index) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

/** Is `path` (repo-relative, forward slashes) one rule 2 governs? */
export function isJourneyPath(path) {
  return JOURNEY_PATHS.some((p) => p.test(path));
}

/** Every violation in `files`, as `{ path, line, found, suggestion, rule }`. Pure:
 *  it reads only what it is given. Paths are repo-relative with forward slashes. */
export function scan(files) {
  const violations = [];
  for (const { path, text } of files) {
    if (EXCLUDED_PATHS.some((p) => p.test(path))) continue;
    const body = masked(path, text);
    const starts = [0];
    for (let i = 0; i < body.length; i++) if (body.charCodeAt(i) === 10) starts.push(i + 1);
    const taken = [];
    const add = (index, found, suggestion, rule) => {
      taken.push([index, index + found.length]);
      violations.push({ path, line: lineAt(starts, index), found: found.replace(/\s+/g, ""), suggestion, rule });
    };

    for (const pattern of ACCESS) {
      for (const m of body.matchAll(pattern)) {
        add(m.index, m[0], m[0].replace(/\s+/g, "").replace(/^milestones/, "journeyMilestones"), "journey-key");
      }
    }
    for (const pattern of MOCK_KEYS) {
      for (const m of body.matchAll(pattern)) {
        add(m.index, m[0], m[0].replace(/\s+/g, " ").replace(/milestones/, "journeyMilestones"), "journey-key");
      }
    }
    for (const { pattern, allowed, suggest } of IDENTIFIERS) {
      for (const m of body.matchAll(pattern)) {
        if (!allowed?.(m[0])) add(m.index, m[0], suggest(m[0]), "identifier");
      }
    }
    if (isJourneyPath(path)) {
      for (const m of body.matchAll(BARE)) {
        if (taken.some(([from, to]) => m.index >= from && m.index < to)) continue;
        add(m.index, m[0], journeySpelling(m[0]), "journey-path");
      }
    }
  }
  return violations.sort((a, b) => (a.path === b.path ? a.line - b.line : a.path < b.path ? -1 : 1));
}

/** The human-readable report for a scan result. */
export function summarize(violations) {
  if (violations.length === 0) {
    return "✓ no journey-sense bare milestone: the onboarding journey says journeyMilestone (spec-582)";
  }
  return [
    `✗ ${violations.length} journey-sense bare milestone(s) (spec-582 ac-4) — "milestone" now means a delivery Milestone:`,
    ...violations.map((v) => `  - ${v.path}:${v.line}: \`${v.found}\` → \`${v.suggestion}\` (${v.rule})`),
    "Rename to the journeyMilestone spelling. A genuine exception is added by path + pattern",
    "in scripts/ci/check-journey-milestone-vocab.mjs, with its reason — never by line number.",
  ].join("\n");
}

/** Text files worth reading; binaries and lockfiles are skipped. */
const SCANNED = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|md|sql|json|ya?ml|sh|css|html)$/;

/**
 * The tracked text files under `packages/` of the checkout at `root`: what the CLI
 * scans, and what the `@memex/shared` twin scans, so the two lanes cannot drift.
 */
export function readRepoFiles(root) {
  return execFileSync("git", ["ls-files", "packages"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter((p) => SCANNED.test(p))
    .map((path) => ({ path, text: readFileSync(join(root, path), "utf8") }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const violations = scan(readRepoFiles(root));
  const report = summarize(violations);
  if (violations.length > 0) {
    console.error(report);
    process.exit(1);
  }
  console.log(report);
}
