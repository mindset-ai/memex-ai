// spec-657 dec-2 — TEXT only. An agent creating a decision knows from the tool text,
// before its first call, which ballot shapes pass (ac-2): none:true with an empty
// verdict alone, or, once any facet is true, a verdict on every facet. The refusal
// says the same. Which ballots pass does not change — pinned below so a wording fix
// can never smuggle in a validation change (ac-10).

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { validateBallot } from "./facet-ballot.js";
import type { VocabFacet } from "./facet-vocab.js";
import { decisionsTools } from "../agent/handlers/decisions.js";
import { tasksTools } from "../agent/handlers/tasks.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-657/acs/ac-${n}`;

const VOCAB: VocabFacet[] = [
  { id: "1", key: "security", description: "s" },
  { id: "2", key: "db-migrations", description: "d" },
  { id: "3", key: "api-design", description: "a" },
];

function ballotDescription(tools: Array<{ name: string; schema: Record<string, unknown> }>, name: string): string {
  const field = tools.find((t) => t.name === name)!.schema.facetBallot as { description?: string };
  return field.description ?? "";
}

/** The two rules, as an agent reads them. */
function statesBothRules(text: string) {
  expect(text).toMatch(/\{\s*none:\s*true,\s*verdict:\s*\{\}\s*\}/);
  expect(text).toMatch(/on its own/);
  expect(text).toMatch(/any facet (is )?(marked )?true[^.]*every facet/i);
}

describe("spec-657 dec-2 — the ballot text says which shapes pass (ac-10, ac-2)", () => {
  it("the decision tool's facetBallot description states both rules", () => {
    tagAc(AC(10));
    tagAc(AC(2));
    statesBothRules(ballotDescription(decisionsTools as never, "decision"));
  });

  it("the task tool's facetBallot description states both rules", () => {
    tagAc(AC(10));
    statesBothRules(ballotDescription(tasksTools as never, "task"));
  });

  it("the 'Incomplete ballot' refusal states both rules", () => {
    tagAc(AC(10));
    tagAc(AC(2));
    const r = validateBallot({ verdict: { security: true }, none: false }, VOCAB);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.reason).toBe("incomplete");
    expect(r.message).toMatch(/^Incomplete ballot/);
    statesBothRules(r.message);
  });
});

describe("spec-657 dec-2 — validation is unchanged (ac-10)", () => {
  const cases: Array<[string, { verdict: Record<string, boolean>; none: boolean }, boolean]> = [
    ["none:true with an empty verdict", { verdict: {}, none: true }, true],
    ["none:true with every facet false", { verdict: { security: false, "db-migrations": false, "api-design": false }, none: true }, true],
    ["a complete ballot with a true facet", { verdict: { security: true, "db-migrations": false, "api-design": false }, none: false }, true],
    ["a true-only list", { verdict: { security: true }, none: false }, false],
    ["an empty ballot", { verdict: {}, none: false }, false],
    ["all false without none", { verdict: { security: false, "db-migrations": false, "api-design": false }, none: false }, false],
    ["none with a true facet", { verdict: { security: true }, none: true }, false],
    ["an unknown key", { verdict: { nope: true }, none: false }, false],
  ];
  it.each(cases)("%s", (_label, ballot, ok) => {
    tagAc(AC(10));
    expect(validateBallot(ballot, VOCAB).ok).toBe(ok);
  });
});
