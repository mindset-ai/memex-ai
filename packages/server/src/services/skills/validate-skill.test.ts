// spec-627 t-2 — characterisation tests for SKILL.md metadata validation.
//
// Written against the `skills-ref@0.1.5` `validateMetadata` implementation
// before it was replaced, then kept unchanged to pin the in-house rules: every
// message text, its order, and the field `SkillValidationError` names for the
// UI's inline highlight must stay exactly what the service returned before.
// Tested through `validateSkill` only (std-51).
//
// AC coverage:
//   ac-4 — validation is Memex's own code, each rule tested, verdicts unchanged
//   ac-7 — each rule accepts a valid input and rejects the invalid one with the
//          same error text as before

import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { validateSkill } from "./validate-skill.js";
import { SkillValidationError } from "./errors.js";

const AC = {
  ownValidation: "mindset-prod/memex-building-itself/specs/spec-627/acs/ac-4",
  sameText: "mindset-prod/memex-building-itself/specs/spec-627/acs/ac-7",
} as const;

const ALLOWED =
  "allowed-tools, compatibility, description, license, metadata, name";

function tag(): void {
  tagAc(AC.ownValidation);
  tagAc(AC.sameText);
}

function valid(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { name: "pdf-extractor", description: "Extracts PDFs.", ...extra };
}

function accepts(frontmatter: Record<string, unknown>): void {
  expect(() => validateSkill({ frontmatter })).not.toThrow();
}

function rejection(frontmatter: Record<string, unknown>): SkillValidationError {
  try {
    validateSkill({ frontmatter });
  } catch (err) {
    expect(err).toBeInstanceOf(SkillValidationError);
    return err as SkillValidationError;
  }
  throw new Error("expected validateSkill to throw");
}

function expectRejected(
  frontmatter: Record<string, unknown>,
  errors: readonly string[],
  field: string | undefined,
): void {
  const err = rejection(frontmatter);
  expect(err.errors).toEqual(errors);
  expect(err.message).toBe(`Invalid SKILL.md: ${errors.join("; ")}`);
  expect(err.field).toBe(field);
}

describe("validateSkill — allowed top-level fields", () => {
  it("accepts every allowed field", () => {
    tag();
    accepts(
      valid({
        license: "MIT",
        "allowed-tools": "Read Grep",
        metadata: { author: "x" },
        compatibility: "Needs network access.",
      }),
    );
  });

  it("rejects unknown fields, sorted, listing the allowed set", () => {
    tag();
    // The allowed-set text contains "description" and "name", so field
    // detection names `name` even though neither field is at fault.
    expectRejected(
      valid({ zeta: 1, alpha: 2 }),
      [
        `Unexpected fields in frontmatter: alpha, zeta. Only ${ALLOWED} are allowed.`,
      ],
      "name",
    );
  });
});

describe("validateSkill — name", () => {
  it("accepts lowercase letters, digits, hyphens, i18n letters and trims", () => {
    tag();
    accepts(valid({ name: "pdf-2-text" }));
    accepts(valid({ name: "  pdf-extractor  " }));
    accepts(valid({ name: "café-привет-中文" }));
    accepts(valid({ name: "a".repeat(64) }));
    // NFKC: the "ﬁ" ligature normalises to "fi".
    accepts(valid({ name: "ﬁle" }));
    // Non-string values are coerced with String() before checking.
    accepts(valid({ name: 123 }));
  });

  it("rejects a missing name", () => {
    tag();
    const { name: _omit, ...rest } = valid();
    expectRejected(rest, ["Missing required field in frontmatter: name"], "name");
  });

  it("rejects a blank name", () => {
    tag();
    expectRejected(
      valid({ name: "   " }),
      ["Field 'name' must be a non-empty string"],
      "name",
    );
  });

  it("rejects a name over 64 characters (after NFKC)", () => {
    tag();
    const long = "a".repeat(65);
    expectRejected(
      valid({ name: long }),
      [`Skill name '${long}' exceeds 64 character limit (65 chars)`],
      "name",
    );
  });

  it("rejects an uppercase name", () => {
    tag();
    expectRejected(
      valid({ name: "Pdf" }),
      ["Skill name 'Pdf' must be lowercase"],
      "name",
    );
  });

  it("rejects a leading or trailing hyphen", () => {
    tag();
    expectRejected(
      valid({ name: "-pdf" }),
      ["Skill name cannot start or end with a hyphen"],
      "name",
    );
    expectRejected(
      valid({ name: "pdf-" }),
      ["Skill name cannot start or end with a hyphen"],
      "name",
    );
  });

  it("rejects consecutive hyphens", () => {
    tag();
    expectRejected(
      valid({ name: "pdf--x" }),
      ["Skill name cannot contain consecutive hyphens"],
      "name",
    );
  });

  it("rejects characters outside letters, digits and hyphens", () => {
    tag();
    expectRejected(
      valid({ name: "pdf_x" }),
      [
        "Skill name 'pdf_x' contains invalid characters. Only letters, digits, and hyphens are allowed.",
      ],
      "name",
    );
    // Only Latin, Latin-1/Extended, Cyrillic and CJK count as letters: Greek
    // is rejected.
    expectRejected(
      valid({ name: "αβγ" }),
      [
        "Skill name 'αβγ' contains invalid characters. Only letters, digits, and hyphens are allowed.",
      ],
      "name",
    );
  });

  it("accepts each letter range at its edges: combining marks, CJK Ext A, Latin Ext-B, Cyrillic", () => {
    tag();
    accepts(valid({ name: "q\u0301" })); // U+0301 combining acute
    accepts(valid({ name: "\u3400" })); // first CJK Extension A
    accepts(valid({ name: "\u0219" })); // ș, Latin Extended-B
    accepts(valid({ name: "\u0451" })); // ё, outside basic Cyrillic а-я
  });

  it("rejects letters just past the Latin Extended and Cyrillic ranges", () => {
    tag();
    expectRejected(
      valid({ name: "\u0250" }), // ɐ, first IPA Extensions code point
      [
        "Skill name '\u0250' contains invalid characters. Only letters, digits, and hyphens are allowed.",
      ],
      "name",
    );
    expectRejected(
      valid({ name: "\u0500" }), // Ԁ, first Cyrillic Supplement code point
      [
        "Skill name '\u0500' must be lowercase",
        "Skill name '\u0500' contains invalid characters. Only letters, digits, and hyphens are allowed.",
      ],
      "name",
    );
  });

  it("trims before NFKC, so a character NFKC turns into a space is kept", () => {
    tag();
    // U+00A8 (diaeresis) normalises to " \u0308": the space comes from NFKC,
    // after the trim, so it stays and is an invalid character.
    expectRejected(
      valid({ name: "\u00A8pdf" }),
      [
        "Skill name ' \u0308pdf' contains invalid characters. Only letters, digits, and hyphens are allowed.",
      ],
      "name",
    );
  });

  it("accepts a null name: String(null) is 'null' (ported quirk)", () => {
    tag();
    accepts(valid({ name: null }));
  });

  it("reports every name violation, in rule order", () => {
    tag();
    const name = `-A_${"b".repeat(62)}--`;
    expectRejected(
      valid({ name }),
      [
        `Skill name '${name}' exceeds 64 character limit (67 chars)`,
        `Skill name '${name}' must be lowercase`,
        "Skill name cannot start or end with a hyphen",
        "Skill name cannot contain consecutive hyphens",
        `Skill name '${name}' contains invalid characters. Only letters, digits, and hyphens are allowed.`,
      ],
      "name",
    );
  });
});

describe("validateSkill — description", () => {
  it("accepts a description up to 1024 characters", () => {
    tag();
    accepts(valid({ description: "d".repeat(1024) }));
  });

  it("measures the untrimmed description length", () => {
    tag();
    expectRejected(
      valid({ description: ` ${"d".repeat(1023)} ` }),
      ["Description exceeds 1024 character limit (1025 chars)"],
      "description",
    );
  });

  it("accepts a null description: String(null) is 'null' (ported quirk)", () => {
    tag();
    accepts(valid({ description: null }));
  });

  it("rejects a missing description", () => {
    tag();
    const { description: _omit, ...rest } = valid();
    expectRejected(
      rest,
      ["Missing required field in frontmatter: description"],
      "description",
    );
  });

  it("rejects a blank description", () => {
    tag();
    expectRejected(
      valid({ description: " \n " }),
      ["Field 'description' must be a non-empty string"],
      "description",
    );
  });

  it("rejects a description over 1024 characters", () => {
    tag();
    expectRejected(
      valid({ description: "d".repeat(1025) }),
      ["Description exceeds 1024 character limit (1025 chars)"],
      "description",
    );
  });
});

describe("validateSkill — compatibility", () => {
  it("accepts a compatibility string up to 500 characters", () => {
    tag();
    accepts(valid({ compatibility: "c".repeat(500) }));
  });

  it("rejects a non-string compatibility", () => {
    tag();
    expectRejected(
      valid({ compatibility: 5 }),
      ["Field 'compatibility' must be a string"],
      undefined,
    );
  });

  it("rejects a compatibility over 500 characters", () => {
    tag();
    expectRejected(
      valid({ compatibility: "c".repeat(501) }),
      ["Compatibility exceeds 500 character limit (501 chars)"],
      undefined,
    );
  });
});

describe("validateSkill — message order across rules", () => {
  it("lists fields, then name, then description, then compatibility", () => {
    tag();
    expectRejected(
      { extra: true, compatibility: 7 },
      [
        `Unexpected fields in frontmatter: extra. Only ${ALLOWED} are allowed.`,
        "Missing required field in frontmatter: name",
        "Missing required field in frontmatter: description",
        "Field 'compatibility' must be a string",
      ],
      "name",
    );
  });

  it("names description when only description messages mention a field", () => {
    tag();
    expectRejected(
      valid({ name: "ok", description: "" }),
      ["Field 'description' must be a non-empty string"],
      "description",
    );
  });
});

describe("skills-ref dependency", () => {
  it("is absent from the server manifest and the workspace lockfile", () => {
    tag();
    const manifest = readFileSync(
      new URL("../../../package.json", import.meta.url),
      "utf8",
    );
    const lockfile = readFileSync(
      new URL("../../../../../pnpm-lock.yaml", import.meta.url),
      "utf8",
    );
    expect(JSON.parse(manifest).name).toBe("@memex/server");
    expect(lockfile).toContain("  packages/server:");
    expect(manifest).not.toContain("skills-ref");
    expect(lockfile).not.toContain("skills-ref");
  });
});
