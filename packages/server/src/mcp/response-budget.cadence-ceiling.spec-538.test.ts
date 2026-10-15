// spec-538 t-16, ac-36 — why the seat's fit-or-defer gate is load-bearing.
//
// Once the estimator reserves what the cadence PREDICTS the seat will emit
// (dec-11), a wrong prediction (peek said "pointer", the seat granted the full
// blocks) puts back on the wire what the reservation left out: the full phase
// projection, less the pointer it replaced. dec-11 condition 1 expected the
// declared ceiling to absorb that. This test was written to assert it, went red
// (71,616 > 70,000), and that red is what dec-12 was raised and resolved on: the
// ceiling is held by the seat's gate instead (see
// `agent/cadence-reserve.spec-538.integration.test.ts`).
//
// It is kept, inverted, as a record of the arithmetic. If it ever goes red, the
// worst case fits under the ceiling unaided and the gate has stopped being
// load-bearing; revisit dec-12 before removing either.
//
// Computed from the live projection (`toNudgeBlocks` over BASE_SCAFFOLD, every
// phase x grounding state), never from a literal: dec-11 quoted 13,174 for
// specify, and the projection has since moved on.

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  BASE_SCAFFOLD,
  cadencePointer,
  toNudgeBlocks,
  type GroundingState,
  type SpecPhase,
} from "@memex/shared";
import {
  RESPONSE_BUDGET_CHARS,
  DECLARED_CLIENT_RESULT_CEILING_CHARS,
  SEAT_CEILING_MARGIN_CHARS,
} from "./response-budget.js";

const AC = (n: number) =>
  `mindset-prod/memex-building-itself/specs/spec-538/acs/ac-${n}`;

// Same model as ac-33's delivery guard, and the seat's own margin: what the client compares is
// the JSON-serialised content array, and a response that only clears the
// ceiling by noise has not cleared it.
const REQUIRED_CEILING_MARGIN = SEAT_CEILING_MARGIN_CHARS;
function serialisedLengthAsClientWeighsIt(text: string): number {
  return JSON.stringify([{ type: "text", text }], null, 2).length;
}

const PHASES: readonly SpecPhase[] = ["draft", "specify", "build", "verify", "done"];
const GROUNDINGS: readonly (GroundingState | undefined)[] = [
  undefined,
  "not_grounded",
  "grounded",
  "grounded_stale",
];

/** The largest overshoot a mis-prediction can cause: full blocks emitted where
 *  only the pointer was reserved. */
function worstMispredictionOvershoot(): { phase: SpecPhase; text: string } {
  let worst = { phase: "draft" as SpecPhase, text: "" };
  for (const phase of PHASES) {
    for (const grounding of GROUNDINGS) {
      const full = toNudgeBlocks({ dataset: BASE_SCAFFOLD, phase, grounding })
        .map((b) => b.text)
        .join("\n\n");
      const overshoot = full.length - cadencePointer(phase).length;
      if (overshoot > worst.text.length - cadencePointer(worst.phase).length) {
        worst = { phase, text: full };
      }
    }
  }
  return worst;
}

describe("a mis-predicted cadence response would NOT fit unaided, so the seat gate holds the ceiling (ac-36)", () => {
  it("a full budget plus the largest unreserved projection, serialised, exceeds the ceiling less margin", () => {
    tagAc(AC(36));
    const { phase, text } = worstMispredictionOvershoot();
    // The budget is spent in full on a body that assumed the pointer; the seat
    // then emits the full projection instead.
    const response = "P".repeat(RESPONSE_BUDGET_CHARS - cadencePointer(phase).length) + text;
    const onTheWire = serialisedLengthAsClientWeighsIt(response);

    expect(
      onTheWire,
      `worst mis-prediction (${phase}, projection ${text.length}) serialises to ` +
        `${onTheWire} against the declared ${DECLARED_CLIENT_RESULT_CEILING_CHARS} ` +
        `less a ${REQUIRED_CEILING_MARGIN} margin`,
    ).toBeGreaterThan(
      DECLARED_CLIENT_RESULT_CEILING_CHARS - REQUIRED_CEILING_MARGIN,
    );
  });
});
