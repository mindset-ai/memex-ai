// spec-603 t-1 (spec-590 issue-12): no in-app agent surface for milestones
// (spec-590 dec-7 / ac-20). spec-590 kept `milestone` off the CREATION surface
// only; the bound Spec agent was still offered it and /llm/tools/execute still ran
// it. The definitions half and the predicate are pinned here; the execution half
// (/llm/tools/execute refusing it on every path) is pinned in routes/llm.test.ts.

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { getCreationToolDefinitions, getToolDefinitions, isToolAvailableInApp, type AgentMode } from "./tools.js";

const AC_1 = "mindset-prod/memex-building-itself/specs/spec-603/acs/ac-1";
const MODES: readonly (AgentMode | undefined)[] = [undefined, "spec", "drift", "scaffold", "standards", "issues", "skills"];

describe("the in-app agent is never offered `milestone` (spec-603 t-1)", () => {
  it.each(MODES.map((m) => [m ?? "(no mode: the bound Spec agent)", m] as const))(
    "getToolDefinitions — %s",
    (_label, mode) => {
      tagAc(AC_1);
      const names = getToolDefinitions(mode ? { mode } : undefined).map((t) => t.name);
      expect(names).not.toContain("milestone");
    },
  );

  it("nor for a reviewer, nor on the creation surface", () => {
    tagAc(AC_1);
    expect(getToolDefinitions({ reviewer: true }).map((t) => t.name)).not.toContain("milestone");
    expect(getCreationToolDefinitions().map((t) => t.name)).not.toContain("milestone");
  });

  it("the bound Spec agent keeps its other write tools", () => {
    tagAc(AC_1);
    const names = getToolDefinitions().map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["spec", "section", "decision", "task"]));
  });
});

describe("isToolAvailableInApp — the execution predicate (spec-603 t-1)", () => {
  it("refuses `milestone`", () => {
    tagAc(AC_1);
    expect(isToolAvailableInApp("milestone")).toBe(false);
  });

  it("allows the other server tools", () => {
    tagAc(AC_1);
    for (const name of ["spec", "section", "decision", "search_memex", "get_doc"]) {
      expect(isToolAvailableInApp(name), name).toBe(true);
    }
  });
});
