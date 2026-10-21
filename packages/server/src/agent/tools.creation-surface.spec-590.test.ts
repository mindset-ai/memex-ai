// spec-590 (t-12 follow-up): the `milestone` tool is a planning tool — its
// manifest group is 'planning', so the Init Prompt files it under the Planning
// heading — yet the in-app creation agent must not gain it. That agent writes
// one Spec; milestone management is outside that job, and this Spec adds no
// in-app agent surface for milestones (ac-20: no AgentMode, MODE_TOOLS entry or
// chat mode). Every 'planning' tool rides onto the creation surface by default,
// so the exclusion is explicit and pinned here.

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { toolManifest } from "@memex/shared";
import { getCreationToolDefinitions } from "./tools.js";

const AC_NO_IN_APP_MILESTONE_SURFACE =
  "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-20";

describe("creation agent surface — no milestone tool (spec-590 ac-20)", () => {
  it("keeps `milestone` off the creation surface while its manifest group is 'planning'", () => {
    tagAc(AC_NO_IN_APP_MILESTONE_SURFACE);
    const entry = toolManifest.find((e) => e.name === "milestone");
    expect(entry?.group).toBe("planning");
    const names = getCreationToolDefinitions().map((t) => t.name);
    expect(names).not.toContain("milestone");
  });
});
