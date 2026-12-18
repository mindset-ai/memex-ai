// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-4 (issue-1; std-34 cl-3, std-23, std-22) — the hidden Outcome page's
// no-measures state hands the step to an agent with the `set-outcome-measure` Prompt Button.
// The prose is a `prompt_button` node in the Scaffold, never in the page. spec-697 made it
// one line in the person's voice ("Help me set the measures for ms-4"), naming the Outcome
// through the `{ms}` token. The rules the long prompt carried (propose and wait, the event
// key is permanent, the window is 1 to 90 days) are served by the MCP server. The page
// half (the page renders the copy button by this id) is asserted beside the page, in
// packages/ui/src/components/.ee/outcomes/OutcomePage.spec-692.test.tsx.

import { describe, it, expect } from 'vitest';
import { toButtonPrompt } from '../../scaffold-model.js';
import { BASE_SCAFFOLD } from '../../scaffold-data.js';

const ID = 'set-outcome-measure';
const node = () => BASE_SCAFFOLD.promptButtons.find((b) => b.id === ID);

describe('spec-692 — the set-a-measure Prompt Button (issue-1)', () => {
  it('is a prompt_button node with the label the page shows', () => {
    const b = node();
    expect(b, `the Scaffold must carry the '${ID}' Prompt Button`).toBeTruthy();
    expect(b!.kind).toBe('prompt_button');
    expect(b!.label).toBe('Set a measure');
    expect(b!.surfaces).toEqual(['outcome-page']);
    expect(b!.rationale.length).toBeGreaterThan(0);
  });

  it('copies one line naming the Outcome, with no placeholder left', () => {
    const prompt = toButtonPrompt({ dataset: BASE_SCAFFOLD, buttonId: ID, context: { ms: 'ms-4' } });
    expect(prompt).toBe('Help me set the measures for ms-4');
  });

  it('is portable: no file path, language, framework or tool call (std-22)', () => {
    const { text } = node()!;
    expect(text).not.toMatch(/\.(ts|js|py|rb|go|json)\b/);
    expect(text).not.toMatch(/\b(npm|pnpm|pip|yarn|React|Node)\b/);
    expect(text).not.toMatch(/\w\(/);
  });
});
