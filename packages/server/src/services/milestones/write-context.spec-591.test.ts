// spec-591 t-1 — assertNotDone, the one refusal every write a Done milestone must not take
// shares (dec-9: "Reopen the milestone to change this"). t-2 and t-3 call it under the
// milestone row lock; here it is pinned on its own.

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { MILESTONE_DONE_CODE, MILESTONE_STAGES } from "@memex/shared";
import { ConflictError } from "../../types/errors.js";
import { assertNotDone } from "./write-context.js";

const AC_15 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-15";

describe("spec-591: assertNotDone", () => {
  it("lets every stage but Done through", () => {
    tagAc(AC_15);
    for (const { key } of MILESTONE_STAGES.filter((s) => s.key !== "done")) {
      expect(() => assertNotDone({ handle: "ms-3", stage: key }, "its ACs")).not.toThrow();
    }
  });

  it("refuses a Done milestone with the shared code, naming the milestone and what can't change", () => {
    tagAc(AC_15);
    let caught: unknown = null;
    try {
      assertNotDone({ handle: "ms-3", stage: "done" }, "its ACs");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ConflictError);
    const err = caught as ConflictError;
    expect(err.code).toBe(MILESTONE_DONE_CODE);
    expect(err.message).toBe("ms-3 is Done, so its ACs can't change. Reopen the milestone to change this.");
  });
});
