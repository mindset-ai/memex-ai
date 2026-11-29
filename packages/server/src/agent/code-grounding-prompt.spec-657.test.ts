// spec-657 F-10 — the build move in one pass (ac-15, ac-3).
//
// Nothing on the server enforces a second assess_spec, yet agents made one because
// the grounding prompt told them to ("Call assess_spec again with codeGrounding…")
// and never named ground_spec, which is what records who grounded the Spec and when.
// The prompt now routes a grounded Spec through ground_spec → one assess_spec →
// spec update, and offers codeGrounding only where grounding does not apply.
//
// Read from the two homes std-15 gives this prose (the server markdown and its
// Scaffold mirror) and from the live tool schema, never from a copy in this test.

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { BASE_SCAFFOLD } from "@memex/shared";
import { CODE_GROUNDING_PROMPT } from "../services/phase-assessment.js";
import { lifecycleTools } from "./handlers/lifecycle.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-657/acs/ac-${n}`;

const scaffoldAsk = (): string =>
  (BASE_SCAFFOLD.promptBlocks.find((b) => b.id === "code-grounding") as { text: string }).text;

describe("spec-657 F-10 — the grounding prompt routes to ground_spec (ac-15)", () => {
  for (const [label, read] of [
    ["code-grounding.md prompt", () => CODE_GROUNDING_PROMPT],
    ["Scaffold mirror", scaffoldAsk],
  ] as const) {
    it(`${label}: record the grounding, then one assess_spec, then spec update`, () => {
      tagAc(AC(15));
      tagAc(AC(3));
      const text = read();
      expect(text).toMatch(/assess_spec[\s\S]*spec update/);
      expect(text).toMatch(/who (grounded the Spec )?and when/);
      expect(text).toMatch(/no second assess_spec/i);
      expect(text).not.toMatch(/Call assess_spec again/);
    });

    it(`${label}: codeGrounding only for not_applicable and not_verified`, () => {
      tagAc(AC(15));
      const text = read();
      expect(text).toMatch(/`not_applicable`/);
      expect(text).toMatch(/`not_verified`/);
      // `verified` is what ground_spec records; offering it here duplicates it unrecorded.
      expect(text).not.toMatch(/`verified`/);
    });
  }

  it("the assess_spec prompt names ground_spec; the Scaffold mirror leaves that call to its one seat (std-15 cl-68)", () => {
    tagAc(AC(15));
    tagAc(AC(3));
    expect(CODE_GROUNDING_PROMPT).toMatch(/call ground_spec, which records who grounded the Spec and when/);
    expect(CODE_GROUNDING_PROMPT).toMatch(/ground_spec[\s\S]*assess_spec[\s\S]*spec update/);
    // spec-424 guards that Scaffold-delivered prose never names the grounding tool.
    expect(scaffoldAsk()).not.toMatch(/ground_spec/);
    expect(scaffoldAsk()).toMatch(/record the grounding/);
  });

  it("the assess_spec codeGrounding field no longer asks for a second call", () => {
    tagAc(AC(15));
    tagAc(AC(3));
    const field = lifecycleTools.find((t) => t.name === "assess_spec")!.schema.codeGrounding as {
      description?: string;
    };
    expect(field.description).not.toMatch(/second call/);
    expect(field.description).toMatch(/not_applicable/);
    expect(field.description).toMatch(/ground_spec/);
  });
});
