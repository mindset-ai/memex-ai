// spec-511 dec-10 (ac-25): a malformed ref is refused, never normalised — one ref
// grammar (std-10) — but where the canonical ref can be derived from the input
// without a guess, the refusal names it, so the agent recovers in one call. Bare
// handles stay a plain refusal: without a Memex they are ambiguous (std-5).
// Measured on prod (s-2 §6 Q5): malformed refs were 120 of get_doc's 341 errors.

import { tagAc } from "@memex-ai-ac/vitest";
import { describe, expect, it } from "vitest";
import { parseRef } from "./refs.js";

const AC_HINT = "mindset-prod/memex-building-itself/specs/spec-511/acs/ac-25";

function reasonOf(input: string): string {
  const parsed = parseRef(input);
  if (parsed.ok) throw new Error(`${input} unexpectedly parsed`);
  return parsed.reason;
}

describe("a malformed ref's refusal names the canonical ref when one is derivable (dec-10)", () => {
  it.each([
    ["mx-ns/main/docs/doc-74/s-3", "mx-ns/main/docs/doc-74/sections/s-3"],
    ["mx-ns/main/specs/spec-9/dec-2", "mx-ns/main/specs/spec-9/decisions/dec-2"],
    ["mx-ns/main/specs/spec-9/t-4", "mx-ns/main/specs/spec-9/tasks/t-4"],
    ["mx-ns/main/specs/spec-9/ac-7", "mx-ns/main/specs/spec-9/acs/ac-7"],
    ["mx-ns/main/specs/spec-9/issue-2", "mx-ns/main/specs/spec-9/issues/issue-2"],
    ["mx-ns/main/specs/spec-9#dec-2", "mx-ns/main/specs/spec-9/decisions/dec-2"],
    ["mx-ns/main/specs/spec-9#s-1", "mx-ns/main/specs/spec-9/sections/s-1"],
    ["mx-ns/main/specs/spec-9/decisions/d-2", "mx-ns/main/specs/spec-9/decisions/dec-2"],
    ["mx-ns/main/spec/9", "mx-ns/main/specs/spec-9"],
    ["mx-ns/main/spec-9", "mx-ns/main/specs/spec-9"],
    ["mx-ns/main/std-5", "mx-ns/main/standards/std-5"],
  ])("%s → names %s", (input, canonical) => {
    tagAc(AC_HINT);
    const reason = reasonOf(input);
    expect(reason).toContain(`did you mean "${canonical}"?`);
    // The named ref is itself canonical — the hint never points at another malformed ref.
    expect(parseRef(canonical).ok).toBe(true);
  });

  it.each([
    "spec-9",
    "std-5",
    "doc-3",
    // doc-N is a docs OR an execution-plans handle: deriving one would be a guess.
    "mx-ns/main/doc-3",
    "mx-ns/main/specs/spec-9/x-2",
  ])("%s → refused with no ref guessed", (input) => {
    tagAc(AC_HINT);
    expect(reasonOf(input)).not.toContain("did you mean");
  });

  it("a canonical ref still parses, untouched", () => {
    tagAc(AC_HINT);
    expect(parseRef("mx-ns/main/specs/spec-9/decisions/dec-2")).toEqual({
      ok: true,
      ref: {
        namespace: "mx-ns",
        memex: "main",
        docType: "specs",
        docHandle: "spec-9",
        child: { type: "decisions", handle: "dec-2" },
      },
    });
  });
});
