// spec-300 t-3 — validate parsed SKILL.md metadata against the Agent Skills
// standard [dec-11]. Runs on every write path (upload, in-app create/edit, MCP
// skill); this module is the single validation core they all share.
//
// The rules are ported from skills-ref@0.1.5 (`validateMetadata`), quirks kept
// for verdict stability (spec-627 dec-1). That npm package is an unofficial JS
// port with no upstream; we dropped it and own its behaviour here, with
// identical message text and ordering, pinned by validate-skill.test.ts. Only
// these top-level fields are allowed; `name` + `description` are required;
// `name` is ≤64 chars after trim then NFKC, lowercase letters/digits/hyphens,
// no leading/trailing or doubled hyphen; `description` ≤1024 chars, measured
// untrimmed; `compatibility`, when present, a string ≤500 chars.
//
// Quirks kept ON PURPOSE: they deviate from the agentskills.io spec, but
// "fixing" them would change the verdict on Skills already stored. Do not
// align them with the spec without a Spec that accepts that change:
//   - `name` and `description` go through String() first, so `name: null`
//     passes as the name "null" (likewise a null description).
//   - The "letter" set is a fixed list of code-point ranges (ASCII, Latin-1 +
//     Latin Extended-A/B, combining marks, Cyrillic, CJK + Extension A), not
//     Unicode categories: Greek, IPA, Cyrillic Supplement etc. are rejected.
//   - The unexpected-fields message lists the allowed fields, which include
//     "name" and "description", so field detection names `name` even when
//     neither is at fault.
//
// The rules produce human-readable messages (empty = valid). We turn a
// non-empty list into a field-specific SkillValidationError so callers can
// attach the message to the offending input inline [dec-11].
//
// The SKILL.md `allowed-tools` field is intentionally NOT required and drives no
// validation or behaviour — it names Claude-Code-specific tools, is marked
// Experimental, and is non-portable, so Memex ignores it [dec-4].

import { SkillValidationError } from "./errors.js";
import type { ParsedSkill } from "./types.js";

const MAX_NAME_LENGTH = 64;
const MAX_DESCRIPTION_LENGTH = 1024;
const MAX_COMPATIBILITY_LENGTH = 500;

/** Top-level frontmatter fields the Agent Skills standard allows. */
const ALLOWED_FIELDS = [
  "name",
  "description",
  "license",
  "allowed-tools",
  "metadata",
  "compatibility",
] as const;

/** Code-point ranges counted as letters in a skill name: ASCII letters and
 *  digits, Latin-1/Latin Extended, combining diacritics, Cyrillic, CJK. Kept
 *  identical to the former skills-ref rule so no stored name changes verdict. */
const NAME_LETTER_RANGES: readonly (readonly [number, number])[] = [
  [0x30, 0x39],
  [0x41, 0x5a],
  [0x61, 0x7a],
  [0x00c0, 0x024f],
  [0x0300, 0x036f],
  [0x0400, 0x04ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
];

function isNameChar(char: string): boolean {
  if (char === "-") return true;
  const code = char.codePointAt(0) ?? -1;
  return NAME_LETTER_RANGES.some(([lo, hi]) => code >= lo && code <= hi);
}

function isBlank(value: string): boolean {
  return value.trim() === "";
}

function unexpectedFieldErrors(frontmatter: Readonly<Record<string, unknown>>): string[] {
  const allowed: readonly string[] = ALLOWED_FIELDS;
  const extra = Object.keys(frontmatter).filter((key) => !allowed.includes(key));
  if (extra.length === 0) return [];
  return [
    `Unexpected fields in frontmatter: ${[...extra].sort().join(", ")}. Only ${[...ALLOWED_FIELDS].sort().join(", ")} are allowed.`,
  ];
}

function nameErrors(rawName: string): string[] {
  if (isBlank(rawName)) return ["Field 'name' must be a non-empty string"];
  const name = rawName.trim().normalize("NFKC");
  const checks: readonly (readonly [boolean, string])[] = [
    [
      name.length > MAX_NAME_LENGTH,
      `Skill name '${name}' exceeds ${MAX_NAME_LENGTH} character limit (${name.length} chars)`,
    ],
    [name !== name.toLowerCase(), `Skill name '${name}' must be lowercase`],
    [
      name.startsWith("-") || name.endsWith("-"),
      "Skill name cannot start or end with a hyphen",
    ],
    [name.includes("--"), "Skill name cannot contain consecutive hyphens"],
    [
      !Array.from(name).every(isNameChar),
      `Skill name '${name}' contains invalid characters. Only letters, digits, and hyphens are allowed.`,
    ],
  ];
  return checks.filter(([failed]) => failed).map(([, message]) => message);
}

function descriptionErrors(description: string): string[] {
  if (isBlank(description)) {
    return ["Field 'description' must be a non-empty string"];
  }
  if (description.length > MAX_DESCRIPTION_LENGTH) {
    return [
      `Description exceeds ${MAX_DESCRIPTION_LENGTH} character limit (${description.length} chars)`,
    ];
  }
  return [];
}

function compatibilityErrors(compatibility: unknown): string[] {
  if (typeof compatibility !== "string") {
    return ["Field 'compatibility' must be a string"];
  }
  if (compatibility.length > MAX_COMPATIBILITY_LENGTH) {
    return [
      `Compatibility exceeds ${MAX_COMPATIBILITY_LENGTH} character limit (${compatibility.length} chars)`,
    ];
  }
  return [];
}

/** Every rule violation, in the order the rules run: unexpected fields, name,
 *  description, compatibility. Non-string `name` / `description` values are
 *  coerced with String() first, as the former validator did. */
function metadataErrors(frontmatter: Readonly<Record<string, unknown>>): string[] {
  return [
    ...unexpectedFieldErrors(frontmatter),
    ...("name" in frontmatter
      ? nameErrors(String(frontmatter.name))
      : ["Missing required field in frontmatter: name"]),
    ...("description" in frontmatter
      ? descriptionErrors(String(frontmatter.description))
      : ["Missing required field in frontmatter: description"]),
    ...("compatibility" in frontmatter
      ? compatibilityErrors(frontmatter.compatibility)
      : []),
  ];
}

/** Required frontmatter fields, in the order we prefer to surface them. */
const REQUIRED_FIELDS = ["name", "description"] as const;

/** Identify the first required field named by any validation message, so the UI
 *  can highlight it. Falls back to `undefined` when no required field matches
 *  (e.g. a format-only violation on an otherwise-present field). */
function firstNamedField(messages: readonly string[]): string | undefined {
  const haystack = messages.join(" ").toLowerCase();
  return REQUIRED_FIELDS.find((field) => haystack.includes(field));
}

/** Validate the frontmatter of a parsed SKILL.md.
 *
 * @throws {SkillValidationError} when the metadata is not spec-valid — most
 *   importantly when `name` or `description` is missing or blank. The thrown
 *   error names the offending field and carries the full message list. */
export function validateSkill(parsed: Pick<ParsedSkill, "frontmatter">): void {
  // Validate an own-properties copy so `in` checks never see a caller's
  // prototype chain (the former validator also received a spread copy).
  const messages = metadataErrors({ ...parsed.frontmatter });
  if (messages.length === 0) {
    return;
  }

  const field = firstNamedField(messages);
  throw new SkillValidationError(
    `Invalid SKILL.md: ${messages.join("; ")}`,
    messages,
    field,
  );
}
