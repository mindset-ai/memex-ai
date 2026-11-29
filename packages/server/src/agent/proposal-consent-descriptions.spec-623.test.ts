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
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";
import { BASE_SCAFFOLD, CRITERION_PROPOSAL_CONSENT_RULE, PROPOSAL_CONSENT_RULE } from "@memex/shared";
import { acsTools } from "./handlers/acs.js";
import { standardsTools } from "./handlers/standards.js";

const AC_7 = "mindset-prod/memex-building-itself/specs/spec-623/acs/ac-7";

const rationale = (name: string): string =>
  (BASE_SCAFFOLD.tools.find((t) => t.name === name) as { rationale: string }).rationale;

// spec-657 dec-3: a criterion rewrite's Inbox row has Accept and Reject, so the
// ac_supersession surfaces carry the criterion variant of the rule; the Standard
// surfaces keep the rule that denies a UI control.
const surfaces: Array<[string, () => string, string]> = [
  ["ac_supersession MCP description", () => acsTools.find((t) => t.name === "ac_supersession")!.description, CRITERION_PROPOSAL_CONSENT_RULE],
  ["standard MCP description", () => standardsTools.find((t) => t.name === "standard")!.description, PROPOSAL_CONSENT_RULE],
  ["ac_supersession Scaffold rationale", () => rationale("ac_supersession"), CRITERION_PROPOSAL_CONSENT_RULE],
  ["standard Scaffold rationale", () => rationale("standard"), PROPOSAL_CONSENT_RULE],
];

describe("the consent rule is stated wherever an agent reads about proposing", () => {
  it.each(surfaces)("%s states it", (_label, read, rule) => {
    tagAc(AC_7);
    expect(read()).toContain(rule);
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

// spec-623 dec-3 (ac-9): fair-code core. Every file this Spec adds or modifies is
// listed here and none carries the EE licence marker (`.ee.` in the name, or a `.ee`
// directory) — adding one would re-license it, which dec-3 decided against.
describe("spec-623 touches no Enterprise-licensed file", () => {
  const SPEC_623_FILES = [
    "packages/shared/src/scaffold-data.ts",
    "packages/shared/src/index.ts",
    "packages/server/src/agent/handlers/acs.ts",
    "packages/server/src/agent/handlers/standards.ts",
    "packages/server/src/mcp/proposal-handoff.spec-623.integration.test.ts",
    "packages/server/src/agent/proposal-consent-descriptions.spec-623.test.ts",
    "packages/ui/src/components/AcProposalMarker.tsx",
    "packages/ui/src/components/AcProposalMarker.spec-623.test.tsx",
    "packages/ui/src/spec-map/ItemActions.tsx",
    "packages/ui/src/coverage-surface-scan.spec-566.test.ts",
    "packages/ui/e2e/journey-75-spec-566-supersession.spec.ts",
  ];

  it.each(SPEC_623_FILES)("%s is a fair-code file", (path) => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-623/acs/ac-9");
    // The list names real files, so a rename shows up here instead of passing vacuously.
    expect(existsSync(join(__dirname, "..", "..", "..", "..", path))).toBe(true);
    expect(path).not.toMatch(/(^|\/)[^/]*\.ee(\.|\/)|(^|\/)\.ee\//);
  });
});
