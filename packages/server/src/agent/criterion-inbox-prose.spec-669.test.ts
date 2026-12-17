// spec-669 dec-8 (ac-23) — what an agent tells a person matches what the web app offers.
// The Inbox has no Accept, Reject or Resolve control on any drift item, a criterion change
// included (this reverses spec-657 dec-3). A person decides through the agent they are
// talking to, or hands the item to their coding agent from the row's copy button (spec-697: "Ask your agent to resolve this").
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

const AC23 = "mindset-prod/memex-building-itself/specs/spec-669/acs/ac-23";
const HERE = dirname(fileURLToPath(import.meta.url));
const DRIFT_PROMPT = readFileSync(resolve(HERE, "..", "mindset", "agents", "memex-drift.md"), "utf8");

// Any claim that a row or the Inbox carries the deciding buttons.
const PROMISES_BUTTONS = /(has|have|carries|offers) Accept and Reject|Accept and Reject on (the|this) row/i;
const NO_ACCEPT_CONTROL = /no Accept (button|control)|no Accept or Reject/i;
// spec-697: the row's copy button is labelled by its Scaffold node ("Ask your agent to resolve this"),
// never "Copy prompt".
const ROW_COPY_BUTTON = /Ask your agent to resolve this/;
const COPY_PROMPT = /Copy prompt/;

const rationale = (name: string): string =>
  (BASE_SCAFFOLD.tools.find((t) => t.name === name) as { rationale: string }).rationale;

describe("spec-669 dec-8 — no agent text promises Accept or Reject in the web app (ac-23)", () => {
  for (const subject of ["criterion", "standard"] as const) {
    it(`the ${subject} handoff says there is no Accept control and names the row's copy button`, () => {
      tagAc(AC23);
      const out = renderProposalDecisionHandoff({ proposalRef: "ns/mx/specs/spec-1/comments/c-1", subject });
      expect(out).not.toMatch(PROMISES_BUTTONS);
      expect(out).toMatch(NO_ACCEPT_CONTROL);
      expect(out).toMatch(ROW_COPY_BUTTON);
      expect(out).not.toMatch(COPY_PROMPT);
      // Still the agent's to ask first, on an explicit answer.
      expect(out).toMatch(/ask the user/i);
      expect(out).toMatch(/explicit answer/i);
    });
  }

  it("both consent rules deny the buttons", () => {
    tagAc(AC23);
    for (const rule of [CRITERION_PROPOSAL_CONSENT_RULE, PROPOSAL_CONSENT_RULE]) {
      expect(rule).not.toMatch(PROMISES_BUTTONS);
      expect(rule).toMatch(NO_ACCEPT_CONTROL);
      expect(rule).toMatch(/explicit answer/i);
    }
  });

  for (const [label, read] of [
    ["ac_supersession MCP description", () => acsTools.find((t) => t.name === "ac_supersession")!.description],
    ["ac_supersession Scaffold rationale", () => rationale("ac_supersession")],
  ] as const) {
    it(`${label} carries the criterion rule and promises no buttons`, () => {
      tagAc(AC23);
      const text = read();
      expect(text).toContain(CRITERION_PROPOSAL_CONSENT_RULE);
      expect(text).not.toMatch(PROMISES_BUTTONS);
    });
  }

  it("the drift agent knows no item has Accept or Reject, a criterion change included", () => {
    tagAc(AC23);
    expect(DRIFT_PROMPT).not.toMatch(PROMISES_BUTTONS);
    expect(DRIFT_PROMPT).toMatch(/no Accept, Reject or Resolve control on any item/);
    // spec-697: the row's copy button names an action; the prompt names it by the
    // Scaffold's own label, never "Copy prompt".
    const driftLabel = BASE_SCAFFOLD.promptButtons.find((b) => b.id === "drift-item")?.label;
    expect(driftLabel).toBeTruthy();
    expect(DRIFT_PROMPT).toContain(`"${driftLabel}"`);
    expect(DRIFT_PROMPT).not.toMatch(COPY_PROMPT);
  });
});
