// spec-657 dec-3 (ac-13, ac-5) — what an agent tells a person matches what the web app
// offers. The Drift Inbox now has Accept and Reject on a criterion-rewrite row, and
// only there: a Standard's proposal is still decided by talking it through.
//
// Read from the real values an agent receives (the shared handoff, the live tool
// description, the Scaffold rationale, the drift agent's prompt file), never a copy.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  BASE_SCAFFOLD,
  CRITERION_PROPOSAL_CONSENT_RULE,
  PROPOSAL_CONSENT_RULE,
  renderProposalDecisionHandoff,
} from "@memex/shared";
import { acsTools } from "./handlers/acs.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-657/acs/ac-${n}`;
const HERE = dirname(fileURLToPath(import.meta.url));
const DRIFT_PROMPT = readFileSync(resolve(HERE, "..", "mindset", "agents", "memex-drift.md"), "utf8");

const INBOX_HAS_BUTTONS = /Drift Inbox[^.]*Accept and Reject/;
const NO_ACCEPT_CONTROL = /no Accept (button|control)/i;

const rationale = (name: string): string =>
  (BASE_SCAFFOLD.tools.find((t) => t.name === name) as { rationale: string }).rationale;

describe("spec-657 dec-3 — the criterion handoff names the Inbox's Accept and Reject (ac-13)", () => {
  it("renderProposalDecisionHandoff for a criterion", () => {
    tagAc(AC(13));
    tagAc(AC(5));
    const out = renderProposalDecisionHandoff({ proposalRef: "ns/mx/specs/spec-1/comments/c-1", subject: "criterion" });
    expect(out).toMatch(INBOX_HAS_BUTTONS);
    expect(out).not.toMatch(NO_ACCEPT_CONTROL);
    // Still the agent's to ask first, on an explicit answer.
    expect(out).toMatch(/ask the user/i);
    expect(out).toMatch(/explicit answer/i);
  });

  it("the Standard handoff still says there is no Accept control (spec-143 dec-3 holds for Standards)", () => {
    tagAc(AC(13));
    const out = renderProposalDecisionHandoff({ proposalRef: "ns/mx/standards/std-1/comments/c-1", subject: "standard" });
    expect(out).toMatch(NO_ACCEPT_CONTROL);
    expect(out).not.toMatch(INBOX_HAS_BUTTONS);
  });

  it("the criterion consent rule names the buttons; the shared one still denies them", () => {
    tagAc(AC(13));
    expect(CRITERION_PROPOSAL_CONSENT_RULE).toMatch(INBOX_HAS_BUTTONS);
    expect(CRITERION_PROPOSAL_CONSENT_RULE).toMatch(/explicit answer/i);
    expect(CRITERION_PROPOSAL_CONSENT_RULE).not.toMatch(NO_ACCEPT_CONTROL);
    expect(PROPOSAL_CONSENT_RULE).toMatch(NO_ACCEPT_CONTROL);
  });

  for (const [label, read] of [
    ["ac_supersession MCP description", () => acsTools.find((t) => t.name === "ac_supersession")!.description],
    ["ac_supersession Scaffold rationale", () => rationale("ac_supersession")],
  ] as const) {
    it(`${label} carries the criterion rule and never denies the buttons`, () => {
      tagAc(AC(13));
      tagAc(AC(5));
      const text = read();
      expect(text).toContain(CRITERION_PROPOSAL_CONSENT_RULE);
      expect(text).not.toMatch(NO_ACCEPT_CONTROL);
    });
  }

  it("the drift agent knows criterion rows have Accept and Reject, and Standard rows do not", () => {
    tagAc(AC(13));
    tagAc(AC(5));
    expect(DRIFT_PROMPT).not.toMatch(/The Drift Inbox has no action buttons — none/);
    expect(DRIFT_PROMPT).toMatch(/criterion[^.]*Accept and Reject/i);
    expect(DRIFT_PROMPT).toMatch(/Standard[^.]*no (action )?(buttons|controls?)|no (action )?(buttons|controls?)[^.]*Standard/i);
  });
});
