// spec-538 t-16, ac-35 / ac-37 — the estimator reserves what the seat will
// actually emit.
//
// Through the RENDERED OUTPUT, like ac-34: a source read cannot tell a computed
// reserve from a hardcoded one. Same document twice, in build, with ~50
// decisions so the response is budget-bound at tier 2 and the freed space shows
// up as excerpt length. Once with no cadence prediction (today's full
// reservation), once with every phase block predicted suppressed.
import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { BASE_SCAFFOLD, toNudgeBlocks } from "@memex/shared";
import { RESPONSE_BUDGET_CHARS } from "./response-budget.js";
import { formatFullDocState, type NudgeContext } from "../formatting/formatters.js";
import type { Doc, DocSection } from "../db/schema.js";

const AC = (n: number) =>
  `mindset-prod/memex-building-itself/specs/spec-538/acs/ac-${n}`;

const baseDate = new Date("2026-03-25T12:00:00Z");

function render(nudge?: NudgeContext): string {
  const doc = {
    id: "d1",
    memexId: "m1",
    handle: "spec-1",
    title: "Fifty decisions",
    docType: "spec",
    status: "build",
    groundedInCode: false,
    createdAt: baseDate,
    statusChangedAt: baseDate,
    version: 1,
    sensitive: false,
    sensitiveByName: null,
    checkedOutBy: null,
    checkedOutAt: null,
    sections: [
      {
        id: "s1",
        docId: "d1",
        sectionType: "overview",
        title: "Overview",
        content: "P".repeat(8_000),
        seq: 1,
        position: 1,
        status: "active",
        createdAt: baseDate,
        updatedAt: baseDate,
      } as unknown as DocSection,
    ],
  } as unknown as Doc & { sections: DocSection[] };
  const decisions = Array.from({ length: 50 }, (_, i) => ({
    id: `dec${i}`,
    docId: "d1",
    seq: i + 1,
    handle: `dec-${i + 1}`,
    title: `Decision ${i + 1}`,
    status: "resolved",
    resolution: "R".repeat(5_000),
    context: null,
    createdAt: baseDate,
    updatedAt: baseDate,
  })) as unknown as Parameters<typeof formatFullDocState>[1];
  return formatFullDocState(doc, decisions, [], undefined, undefined, undefined, nudge);
}

/** The excerpt text the decisions kept, summed across all fifty. */
function excerptChars(out: string): number {
  return (out.match(/R/g) ?? []).length;
}

const BUILD_BLOCK_IDS = new Set(
  toNudgeBlocks({ dataset: BASE_SCAFFOLD, phase: "build", grounding: "not_grounded" }).map((b) => b.id),
);

describe("the reserve follows the cadence prediction (ac-35)", () => {
  it("a session holding every block fresh frees the reservation for decision excerpts", () => {
    tagAc(AC(35));
    const full = render();
    const suppressed = render({ cadence: { suppressedIds: BUILD_BLOCK_IDS } });

    expect(
      excerptChars(suppressed),
      `excerpts: ${excerptChars(full)} with the full reservation, ` +
        `${excerptChars(suppressed)} with the predicted pointer`,
    ).toBeGreaterThan(excerptChars(full));
    // Strictly more per decision, not just more in total.
    expect(excerptChars(suppressed) / 50).toBeGreaterThan(excerptChars(full) / 50);
    // Still inside the budget: the freed space is spent, not overspent.
    expect(suppressed.length).toBeLessThanOrEqual(RESPONSE_BUDGET_CHARS);
  });
});

describe("no prediction, or a prediction that suppresses nothing, reserves as today (ac-37)", () => {
  it("is byte-identical to the render without a prediction", () => {
    tagAc(AC(37));
    const today = render();
    expect(render({ cadence: { suppressedIds: new Set() } })).toBe(today);
    expect(render({})).toBe(today);
    // A block id the projection never produced changes nothing either.
    expect(render({ cadence: { suppressedIds: new Set(["no-such-block"]) } })).toBe(today);
  });
});
