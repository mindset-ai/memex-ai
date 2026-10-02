// spec-578 t-10c (ac-30) — the Spec agent can navigate the new Spec page to an item.
//
// The new page (behind the new-design switch) can bring any of the Spec's items forward
// and highlight it; the tabbed page cannot. So the navigation guidance is appended only
// when the request says the surface can do it (`specMapNavigation`), and only for the
// primary Spec agent — telling the agent to navigate a surface that ignores it would
// make it claim a highlight that never happens. The prose is one scaffold node (std-15).
import { describe, it, expect } from "vitest";
import { BASE_SPEC_MAP_NAVIGATION } from "@memex/shared";
import { tagAc } from "@memex-ai-ac/vitest";
import { buildSystemBlocks } from "./system-prompt.js";
import { getToolDefinitions } from "./tools.js";

const AC = "mindset-prod/memex-building-itself/specs/spec-578/acs/ac-30";
const CTX = "## Document Context\nsome doc";

// (documentContext, phase, readOnly, reviewer, driftMode, integrationState, scaffoldMode,
//  scopedMode, openingPosture, specMapNavigation)
const prompt = (specMapNavigation: boolean, opts: { drift?: boolean; scoped?: "issues" } = {}) =>
  buildSystemBlocks(CTX, "build", false, false, opts.drift ?? false, undefined, false, opts.scoped, undefined, specMapNavigation)[0]!.text;

describe("spec-578 ac-30: navigation guidance for the new Spec page", () => {
  it("is appended, verbatim from the scaffold, only when the surface can navigate", () => {
    tagAc(AC);
    expect(prompt(true)).toContain(BASE_SPEC_MAP_NAVIGATION.text);
    expect(prompt(false)).not.toContain(BASE_SPEC_MAP_NAVIGATION.text);
  });

  it("is never given to a scoped or drift agent, which do not drive the Spec page", () => {
    tagAc(AC);
    expect(prompt(true, { drift: true })).not.toContain(BASE_SPEC_MAP_NAVIGATION.text);
    expect(prompt(true, { scoped: "issues" })).not.toContain(BASE_SPEC_MAP_NAVIGATION.text);
  });

  it("tells the agent the tool, the surface and the handles it can name", () => {
    tagAc(AC);
    const t = BASE_SPEC_MAP_NAVIGATION.text;
    expect(t).toContain("render_navigate");
    expect(t).toMatch(/surface 'spec'/);
    for (const h of ["dec-N", "ac-N", "t-N", "issue-N", "s-N"]) expect(t).toContain(h);
    // std-22: portable prose — no file paths or framework names.
    expect(t).not.toMatch(/\.tsx?\b|packages\/|React/);
  });

  it("the tool contract names item handles for the spec surface", () => {
    tagAc(AC);
    const nav = getToolDefinitions().find((d) => d.name === "render_navigate")!;
    const refDoc = (nav.input_schema.properties as Record<string, { description: string }>).ref.description;
    for (const h of ["dec-N", "ac-N", "t-N", "issue-N", "s-N"]) expect(`${nav.description} ${refDoc}`).toContain(h);
  });
});
