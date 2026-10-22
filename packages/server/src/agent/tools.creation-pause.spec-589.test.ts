// spec-589 t-3 (review MEDIUM-1, decided by the orchestrator): the in-app CREATION
// agent — the one with no bound document, authoring one new Spec — is neither offered
// nor allowed `spec(verb: "pause" | "unpause" | "proceed")`. Pausing, unpausing and
// carrying on past a pause act on an EXISTING Spec someone else may be working; that
// is outside the creation job. The bound in-app Spec agent and MCP keep all three.
//
// The definitions half is pinned here; the execution half (/llm/tools/execute with no
// bound document and no mode) is pinned in routes/llm.test.ts.

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { getCreationToolDefinitions, getToolDefinitions, isOperationAllowedInCreation } from "./tools.js";

const AC_19 = "mindset-prod/memex-building-itself/specs/spec-589/acs/ac-19";
const PAUSE_VERBS = ["pause", "unpause", "proceed"] as const;

function verbEnumOf(tools: ReturnType<typeof getToolDefinitions>, name: string): string[] {
  const tool = tools.find((t) => t.name === name);
  expect(tool, `${name} is on the surface`).toBeDefined();
  const props = tool!.input_schema.properties as Record<string, { enum?: string[] }>;
  return props.verb?.enum ?? [];
}

describe("the creation agent is not offered the pause verbs (spec-589 t-3)", () => {
  it("the creation surface's spec tool lists the other verbs and not pause / unpause / proceed", () => {
    tagAc(AC_19);
    const verbs = verbEnumOf(getCreationToolDefinitions(), "spec");
    for (const verb of PAUSE_VERBS) expect(verbs).not.toContain(verb);
    expect([...verbs].sort()).toEqual(["override", "place", "supersede", "update"]);
  });

  it("the bound in-app Spec agent keeps all three", () => {
    tagAc(AC_19);
    const verbs = verbEnumOf(getToolDefinitions(), "spec");
    for (const verb of PAUSE_VERBS) expect(verbs).toContain(verb);
  });

  it("narrowing the creation enum leaves the shared definition untouched", () => {
    tagAc(AC_19);
    getCreationToolDefinitions();
    const verbs = verbEnumOf(getToolDefinitions(), "spec");
    for (const verb of PAUSE_VERBS) expect(verbs).toContain(verb);
  });
});

describe("isOperationAllowedInCreation — the execution predicate (spec-589 t-3)", () => {
  it.each(PAUSE_VERBS)("refuses spec(verb: %s)", (verb) => {
    tagAc(AC_19);
    expect(isOperationAllowedInCreation("spec", { verb })).toBe(false);
  });

  it("allows every other spec verb and other tools' calls", () => {
    tagAc(AC_19);
    for (const verb of ["update", "supersede", "override", "place"]) {
      expect(isOperationAllowedInCreation("spec", { verb }), verb).toBe(true);
    }
    expect(isOperationAllowedInCreation("section", { verb: "add" })).toBe(true);
    expect(isOperationAllowedInCreation("create_doc", {})).toBe(true);
  });
});
