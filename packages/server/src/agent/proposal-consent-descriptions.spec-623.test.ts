// spec-623 t-1 (ac-7) — every description an agent reads BEFORE proposing states the
// consent rule: after proposing, ask the user in the conversation, decide on their
// explicit answer, never send them to accept it through the UI.
//
// Three surfaces describe the propose verbs to an agent:
//   • the MCP tool description on tools/list (handlers/acs.ts, handlers/standards.ts);
//   • the Scaffold rationale the in-app agent and the Scaffold surface render.
// (The @memex/shared manifest summary is a one-liner and says only that a proposal
// changes nothing until decided — it carries no handoff to get wrong.)
//
// Asserted on the runtime values, as spec-583-supersession-prose.test.ts does, so a
// description assembled from parts is checked as the agent receives it.

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { BASE_SCAFFOLD, PROPOSAL_CONSENT_RULE } from "@memex/shared";
import { acsTools } from "./handlers/acs.js";
import { standardsTools } from "./handlers/standards.js";

const AC_7 = "mindset-prod/memex-building-itself/specs/spec-623/acs/ac-7";

const rationale = (name: string): string =>
  (BASE_SCAFFOLD.tools.find((t) => t.name === name) as { rationale: string }).rationale;

const surfaces: Array<[string, () => string]> = [
  ["ac_supersession MCP description", () => acsTools.find((t) => t.name === "ac_supersession")!.description],
  ["standard MCP description", () => standardsTools.find((t) => t.name === "standard")!.description],
  ["ac_supersession Scaffold rationale", () => rationale("ac_supersession")],
  ["standard Scaffold rationale", () => rationale("standard")],
];

describe("the consent rule is stated wherever an agent reads about proposing", () => {
  it.each(surfaces)("%s states it", (_label, read) => {
    tagAc(AC_7);
    expect(read()).toContain(PROPOSAL_CONSENT_RULE);
  });

  it.each(surfaces)("%s never says a human accepts it in the Drift Inbox", (_label, read) => {
    tagAc(AC_7);
    // The phrase that reads as "there is a button there for the user".
    expect(read()).not.toMatch(/until a human accepts it in the Drift Inbox/i);
  });

  it("the rule itself asks for an explicit answer and denies a UI control", () => {
    tagAc(AC_7);
    expect(PROPOSAL_CONSENT_RULE).toMatch(/ask the user/i);
    expect(PROPOSAL_CONSENT_RULE).toMatch(/explicit/i);
    expect(PROPOSAL_CONSENT_RULE).toMatch(/no Accept (button|control)/i);
  });
});
