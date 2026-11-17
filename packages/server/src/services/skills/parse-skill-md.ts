// spec-300 t-3 — parse a raw SKILL.md string into its constituent fields [dec-4].
//
// This is the PURE transform between raw SKILL.md text and the fields that back a
// Skill document (title/description/section). It touches no DB and no storage.
//
// The frontmatter split is Memex's own (spec-627 dec-1). It used to be delegated
// to the `skills-ref` npm package, an unofficial JS port whose
// `content.split("---", 3)` silently dropped everything after the next `---`
// anywhere in the file (a table separator, a rule, `a---b`). The rule here:
// the input opens with a `---` line, the first FOLLOWING line that is exactly
// `---` (CRLF and trailing spaces tolerated) closes the block, the block is YAML
// loaded with js-yaml's default safe schema, and everything after the closing
// line is the body, trimmed. A malformed *body* with valid frontmatter parses
// fine and is accepted as-is (Memex never executes it) [dec-11].

import yaml from "js-yaml";
import { SkillParseError } from "./errors.js";
import type { ParsedSkill } from "./types.js";

/** A delimiter line: exactly `---`, optionally followed by spaces/tabs and a CR. */
const DELIMITER_LINE = /^---[ \t]*\r?$/;

/** Split `raw` into its frontmatter block and its body.
 *
 * @throws {SkillParseError} when the opening line is not `---` or no later line
 *   closes the block. */
function splitFrontmatter(raw: string): { block: string; body: string } {
  const lines = raw.split("\n");
  if (!DELIMITER_LINE.test(lines[0] ?? "")) {
    throw new SkillParseError(
      "Could not parse SKILL.md frontmatter: SKILL.md must start with YAML frontmatter (---)",
    );
  }
  const closing = lines.findIndex((line, i) => i > 0 && DELIMITER_LINE.test(line));
  if (closing === -1) {
    throw new SkillParseError(
      "Could not parse SKILL.md frontmatter: SKILL.md frontmatter not properly closed with ---",
    );
  }
  return {
    block: lines.slice(1, closing).join("\n"),
    body: lines.slice(closing + 1).join("\n"),
  };
}

/** Load the frontmatter block as a YAML mapping (an empty block is `{}`).
 *
 * @throws {SkillParseError} on invalid YAML or a non-mapping document. */
function loadMapping(block: string): Record<string, unknown> {
  let loaded: unknown;
  try {
    loaded = yaml.load(block);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new SkillParseError(
      `Could not parse SKILL.md frontmatter: Invalid YAML in frontmatter: ${detail}`,
    );
  }
  const value = loaded ?? {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new SkillParseError(
      "Could not parse SKILL.md frontmatter: SKILL.md frontmatter must be a YAML mapping",
    );
  }
  return value as Record<string, unknown>;
}

/** A `metadata` map's values are carried as strings (the agentskills.io shape,
 *  and what the previous parser produced). Returns a new object. */
function withStringMetadata(
  mapping: Record<string, unknown>,
): Record<string, unknown> {
  const meta = mapping.metadata;
  if (typeof meta !== "object" || meta === null) {
    return mapping;
  }
  return {
    ...mapping,
    metadata: Object.fromEntries(
      Object.entries(meta).map(([key, value]) => [String(key), String(value)]),
    ),
  };
}

/** Parse a raw SKILL.md string into `{ name, description, body, frontmatter }`.
 *
 * @throws {SkillParseError} when the input is not a string or the YAML
 *   frontmatter block is missing/malformed. */
export function parseSkillMd(raw: string): ParsedSkill {
  if (typeof raw !== "string") {
    throw new SkillParseError("SKILL.md content must be a string.");
  }

  const { block, body } = splitFrontmatter(raw);
  const metadata = withStringMetadata(loadMapping(block));

  return {
    name: typeof metadata.name === "string" ? metadata.name : undefined,
    description:
      typeof metadata.description === "string"
        ? metadata.description
        : undefined,
    body: body.trim(),
    frontmatter: metadata,
  };
}
