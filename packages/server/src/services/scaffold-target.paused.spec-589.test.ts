// spec-589 t-2 (dec-5) — `paused` joins GuidanceTarget as a BASE-only dimension.
//
// The spec-580 parser's key map is exhaustive over GuidanceTarget, so adding the
// key forces a classification here. BASE-only is the right one, for the reason
// `grounding` is: whether a Spec is paused is state the platform knows, and an
// Org addition aimed at it would be an Org asserting what a pause teaches. The
// storage has no column for it either, so accepting it would drop it behind a
// 201 — the defect this parser exists to refuse.

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { parseScaffoldTarget } from "./scaffold-target.js";
import { ValidationError } from "../types/errors.js";

const AC_16 = "mindset-prod/memex-building-itself/specs/spec-589/acs/ac-16";

describe("parseScaffoldTarget — paused is reserved to base guidance (spec-589)", () => {
  it("refuses `paused` on a scaffold addition, naming it as base-only rather than unknown", () => {
    tagAc(AC_16);
    let caught: unknown;
    try {
      parseScaffoldTarget({ phase: "build", paused: true });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ValidationError);
    const message = (caught as ValidationError).message;
    expect(message).toContain("`paused`");
    expect(message).toMatch(/reserved to base guidance/);
    expect(message).not.toMatch(/not a target dimension/);
  });
});
