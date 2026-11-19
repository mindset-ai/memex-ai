// spec-634 issue-5 — the default Standards are three coding standards, not Memex workflow
// guidance, and every clause carries a facet verdict from the default vocabulary.
// Pure: reads the fixtures only. The seeded rows are checked in
// services/default-standards.spec-634.integration.test.ts.

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  DEFAULT_STANDARDS,
  DEFAULT_STANDARDS_COUNT,
  DEFAULT_STANDARD_FACET_KEYS,
  isMemexDefaultStandard,
} from "./default-standards.fixture.js";
import { LEGACY_DEFAULT_STANDARDS } from "./default-standards.legacy.fixture.js";
import { DEFAULT_FACETS } from "./default-facets.fixture.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-634/acs/ac-${n}`;

// Words that make a rule about using Memex rather than about the codebase.
const WORKFLOW_VOCABULARY = /\b(specs?|memex|phases?|draft|specify|verify phase|decisions?|acceptance criteri(on|a)|tasks?)\b/i;

describe("spec-634: the three default Standards", () => {
  it("are exactly testing, security, and errors and logging", () => {
    tagAc(AC(11));
    tagAc(AC(8));
    expect(DEFAULT_STANDARDS_COUNT).toBe(3);
    expect(DEFAULT_STANDARDS.map((s) => s.key)).toEqual(["testing", "security", "errors-and-logging"]);
    expect(DEFAULT_STANDARDS[0].title).toMatch(/^Testing/);
    expect(DEFAULT_STANDARDS[1].title).toMatch(/^Security/);
    expect(DEFAULT_STANDARDS[2].title).toMatch(/^Errors and logging/);
  });

  it("read as rules for a codebase, with no Memex workflow vocabulary", () => {
    tagAc(AC(11));
    tagAc(AC(8));
    for (const std of DEFAULT_STANDARDS) {
      expect(std.title).not.toMatch(WORKFLOW_VOCABULARY);
      for (const section of std.sections) {
        for (const clause of section.clauses) {
          expect(clause, `${std.key}: "${clause}"`).not.toMatch(WORKFLOW_VOCABULARY);
        }
      }
    }
  });

  it("are short enough to read in a minute", () => {
    tagAc(AC(11));
    for (const std of DEFAULT_STANDARDS) {
      const words = std.sections.flatMap((s) => s.clauses).join(" ").split(/\s+/).length;
      expect(words, std.key).toBeLessThanOrEqual(200);
    }
  });

  it("give every clause a non-empty verdict from the default facet vocabulary", () => {
    tagAc(AC(12));
    tagAc(AC(8));
    const vocabulary = new Set(DEFAULT_FACETS.map((f) => f.key));
    for (const std of DEFAULT_STANDARDS) {
      for (const section of std.sections) {
        expect(section.facets, `${std.key}/${section.sectionType}`).toHaveLength(section.clauses.length);
        section.facets.forEach((verdict, i) => {
          expect(verdict.length, `${std.key}/${section.sectionType} clause ${i + 1}`).toBeGreaterThan(0);
          for (const key of verdict) expect(vocabulary.has(key), key).toBe(true);
        });
      }
    }
    expect([...DEFAULT_STANDARD_FACET_KEYS].sort()).toEqual(
      ["ci-pr-process", "observability", "security", "test-coverage"],
    );
  });

  it("tag each Standard's own subject on every rule clause", () => {
    tagAc(AC(12));
    const subject: Record<string, string> = {
      testing: "test-coverage",
      security: "security",
      "errors-and-logging": "observability",
    };
    for (const std of DEFAULT_STANDARDS) {
      for (const section of std.sections) {
        for (const verdict of section.facets) expect(verdict).toContain(subject[std.key]);
      }
    }
  });

  it("share no title with the earlier six, so each copy is recognised for what it is", () => {
    tagAc(AC(15));
    const legacy = new Set(LEGACY_DEFAULT_STANDARDS.map((s) => s.title));
    expect(LEGACY_DEFAULT_STANDARDS).toHaveLength(6);
    for (const std of DEFAULT_STANDARDS) expect(legacy.has(std.title)).toBe(false);
  });
});

describe("spec-634: isMemexDefaultStandard", () => {
  it("recognises current and earlier defaults that no person created", () => {
    tagAc(AC(14));
    for (const std of [...DEFAULT_STANDARDS, ...LEGACY_DEFAULT_STANDARDS]) {
      expect(isMemexDefaultStandard({ docType: "standard", title: std.title, hasCreator: false })).toBe(true);
    }
  });

  it("does not claim a Standard a person created, another title, or another document type", () => {
    tagAc(AC(14));
    const title = DEFAULT_STANDARDS[0].title;
    expect(isMemexDefaultStandard({ docType: "standard", title, hasCreator: true })).toBe(false);
    expect(isMemexDefaultStandard({ docType: "standard", title: "Our own rule", hasCreator: false })).toBe(false);
    expect(isMemexDefaultStandard({ docType: "spec", title, hasCreator: false })).toBe(false);
  });
});
