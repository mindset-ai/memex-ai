// spec-627 t-1 — parseSkillMd owns the frontmatter split.
//
// The regression: `skills-ref`'s parseFrontmatter did `content.split("---", 3)`,
// and JS `split` with a limit DISCARDS the remainder, so the body ended at the
// next `---` anywhere in the file (a table separator, a rule, `a---b`). Every
// case below asserts the body comes back whole.
//
// AC coverage (spec-627):
//   ac-1 — a body containing `---` anywhere is kept byte-for-byte (after trim)
//   ac-2 — only the leading block is delimited; `---` in a value cuts nothing
//   ac-6 — opening `---` line, first following exact `---` line closes (CRLF
//          tolerated), js-yaml block, everything after is the body

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { parseSkillMd } from "./parse-skill-md.js";
import { SkillParseError } from "./errors.js";

const AC = {
  storedWhole: "mindset-prod/memex-building-itself/specs/spec-627/acs/ac-1",
  leadingBlockOnly: "mindset-prod/memex-building-itself/specs/spec-627/acs/ac-2",
  ownSplit: "mindset-prod/memex-building-itself/specs/spec-627/acs/ac-6",
} as const;

const FRONTMATTER = ["---", "name: dash-skill", "description: Has dashes.", "---", ""];

function skillMd(bodyLines: string[]): string {
  return [...FRONTMATTER, ...bodyLines, ""].join("\n");
}

describe("parseSkillMd keeps a body that contains `---` (spec-627)", () => {
  const cases: Array<{ label: string; body: string[] }> = [
    {
      label: "a Markdown table separator",
      body: ["Intro", "", "| A | B |", "|---|---|", "| 1 | 2 |", "", "After the table."],
    },
    {
      label: "a `---` horizontal rule",
      body: ["# Part one", "", "Text.", "", "---", "", "# Part two", "", "More text."],
    },
    {
      label: "`a---b` in prose",
      body: ["Use the a---b form when needed, then keep going."],
    },
    {
      label: "a fenced code block holding a full frontmatter example",
      body: [
        "Example SKILL.md:",
        "",
        "```yaml",
        "---",
        "name: example",
        "description: An example.",
        "---",
        "```",
        "",
        "Text after the fence.",
      ],
    },
  ];

  for (const { label, body } of cases) {
    it(`returns the whole body with ${label}`, () => {
      tagAc(AC.storedWhole);
      tagAc(AC.ownSplit);

      const parsed = parseSkillMd(skillMd(body));

      expect(parsed.name).toBe("dash-skill");
      expect(parsed.description).toBe("Has dashes.");
      expect(parsed.body).toBe(body.join("\n").trim());
    });
  }

  it("does not cut at a `---` inside a quoted frontmatter value", () => {
    tagAc(AC.leadingBlockOnly);
    tagAc(AC.ownSplit);

    const body = "Intro\n\n| A | B |\n|---|---|\n| 1 | 2 |";
    const raw = [
      "---",
      "name: dash-desc",
      'description: "Before --- after, and a---b too."',
      "---",
      "",
      body,
      "",
    ].join("\n");

    const parsed = parseSkillMd(raw);

    expect(parsed.name).toBe("dash-desc");
    expect(parsed.description).toBe("Before --- after, and a---b too.");
    expect(parsed.body).toBe(body);
  });

  it("tolerates CRLF line endings around the delimiters", () => {
    tagAc(AC.ownSplit);
    tagAc(AC.storedWhole);

    const raw = [
      "---",
      "name: crlf-skill",
      "description: Windows line endings.",
      "---",
      "",
      "Intro",
      "",
      "| A | B |",
      "|---|---|",
      "| 1 | 2 |",
      "",
    ].join("\r\n");

    const parsed = parseSkillMd(raw);

    expect(parsed.name).toBe("crlf-skill");
    expect(parsed.description).toBe("Windows line endings.");
    expect(parsed.body).toBe("Intro\r\n\r\n| A | B |\r\n|---|---|\r\n| 1 | 2 |");
  });

  it("tolerates trailing spaces on the delimiter lines", () => {
    tagAc(AC.ownSplit);

    const raw = "---  \nname: spaced\ndescription: Spaced delimiters.\n--- \n\nBody\n\n---\n\nTail";

    const parsed = parseSkillMd(raw);

    expect(parsed.name).toBe("spaced");
    expect(parsed.body).toBe("Body\n\n---\n\nTail");
  });

  it("coerces a `metadata` map's values to strings, as before", () => {
    tagAc(AC.ownSplit);

    const raw = [
      "---",
      "name: meta",
      "description: Has metadata.",
      "metadata:",
      "  version: 2",
      "  beta: true",
      "---",
      "",
      "Body",
    ].join("\n");

    const parsed = parseSkillMd(raw);

    expect(parsed.frontmatter.metadata).toEqual({ version: "2", beta: "true" });
  });
});

describe("parseSkillMd still refuses a malformed frontmatter block (spec-627)", () => {
  const rejects: Array<{ label: string; raw: string }> = [
    { label: "no opening `---`", raw: "# Just markdown\n\nno frontmatter" },
    { label: "an unclosed block", raw: "---\nname: open\ndescription: never closed\n\nBody" },
    { label: "a YAML list", raw: "---\n- a\n- b\n---\n\nBody" },
    { label: "a YAML scalar", raw: "---\njust a string\n---\n\nBody" },
    { label: "invalid YAML", raw: "---\nname: [unclosed\ndescription: x\n---\n\nBody" },
  ];

  for (const { label, raw } of rejects) {
    it(`throws SkillParseError for ${label}`, () => {
      tagAc(AC.ownSplit);
      expect(() => parseSkillMd(raw)).toThrow(SkillParseError);
    });
  }

  it("throws SkillParseError for a non-string input", () => {
    tagAc(AC.ownSplit);
    expect(() => parseSkillMd(42 as unknown as string)).toThrow(SkillParseError);
  });
});
