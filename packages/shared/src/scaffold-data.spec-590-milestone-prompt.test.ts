// spec-590 t-16 — the milestone page's "Copy prompt for a coding agent" Prompt Button.
//
// The Scaffold half of ac-41 / ac-4: the prompt is a `prompt_button` node in the
// Scaffold (std-23), never inline in the page; it carries placeholders for the
// milestone's ref, its tag and the Memex; it sends a coding agent to find the Specs that
// fit the milestone and draft the missing ones, asking before it changes anything; and
// it is portable (std-22): no language, framework, path or tool. spec-697: the button
// copies the node's one-line `copy` ("Plan the Specs for ms-4"); `get(view: 'prompt')`
// on the milestone serves `text`, the procedure, through toButtonProcedure. The page half
// (the existing button, wired by id) is asserted beside the page, in
// packages/ui/src/components/milestones/page/plan/handoff/AgentHandoffBox.spec-590.test.tsx.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { toButtonProcedure, toButtonPrompt } from './scaffold-model.js';
import { BASE_SCAFFOLD } from './scaffold-data.js';

// The page wires the button by this id (std-23: surfaces pass buttonId + context only).
const MILESTONE_PLAN_PROMPT_BUTTON_ID = 'plan-milestone-specs';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

const node = () => BASE_SCAFFOLD.promptButtons.find((b) => b.id === MILESTONE_PLAN_PROMPT_BUTTON_ID);

const CONTEXT = {
  milestoneRef: 'acme/launchpad/milestones/ms-4',
  tag: 'milestone::spring-launch',
  memex: 'acme/launchpad',
};

describe('spec-590 — the milestone coding-agent Prompt Button (ac-41, ac-4)', () => {
  it('is a prompt_button node in the Scaffold, offered on the milestone page (ac-41)', () => {
    tagAc(AC(41));
    const b = node();
    expect(b, `the Scaffold must carry the '${MILESTONE_PLAN_PROMPT_BUTTON_ID}' Prompt Button`).toBeTruthy();
    expect(b!.kind).toBe('prompt_button');
    expect(b!.surfaces).toContain('milestone-plan');
    expect(b!.rationale.length).toBeGreaterThan(0);
  });

  it('carries placeholders for the milestone ref, the tag and the Memex (ac-41)', () => {
    tagAc(AC(41));
    const { text } = node()!;
    expect(text).toContain('{milestoneRef}');
    expect(text).toContain('{tag}');
    expect(text).toContain('{memex}');
  });

  it('composes into a prompt naming the milestone, its tag and the Memex, with nothing left unresolved (ac-41)', () => {
    tagAc(AC(41));
    const composed = toButtonProcedure({ dataset: BASE_SCAFFOLD, buttonId: MILESTONE_PLAN_PROMPT_BUTTON_ID, context: CONTEXT });
    expect(composed).toBeTruthy();
    expect(composed!).toContain(CONTEXT.milestoneRef);
    expect(composed!).toContain(CONTEXT.tag);
    expect(composed!).toContain(CONTEXT.memex);
    expect(composed!).not.toMatch(/\{(milestoneRef|tag|memex)\}/);
  });

  it('copies one line naming the milestone; the procedure stays with the server (spec-697)', () => {
    const line = toButtonPrompt({ dataset: BASE_SCAFFOLD, buttonId: MILESTONE_PLAN_PROMPT_BUTTON_ID, context: { ...CONTEXT, ms: 'ms-4' } });
    expect(line).toBe('Plan the Specs for ms-4');
    expect(node()!.label).toBe('Find and draft the Specs');
  });

  it('sends the agent to find the Specs that fit and draft the missing ones, asking first (ac-4)', () => {
    tagAc(AC(4));
    const { text } = node()!;
    // Read the milestone: the need, its ACs, and the Specs already on it.
    expect(text).toMatch(/need/i);
    expect(text).toMatch(/acceptance/i);
    expect(text).toMatch(/Specs already on it/);
    // Existing Specs that cover part of it.
    expect(text).toMatch(/existing Specs/i);
    // Draft the missing ones, tagged with the milestone's tag.
    expect(text).toMatch(/draft/i);
    expect(text).toMatch(/missing/i);
    expect(text).toMatch(/tagged \{tag\}/);
    // Ask before changing anything.
    expect(text).toMatch(/ask before/i);
  });

  it('names a Spec already in another milestone and leaves moving it to a person, with a reason (ac-4)', () => {
    tagAc(AC(4));
    const { text } = node()!;
    expect(text).toMatch(/already in another milestone/);
    expect(text).toMatch(/moves it out of that milestone/);
    expect(text).toMatch(/milestone page, where the reason for the move is recorded/);
  });

  it('names no language, framework, path or tool, and no bare handle (std-22, ac-41)', () => {
    tagAc(AC(41));
    tagAc(AC(4));
    const { text, label } = node()!;
    for (const token of [
      'packages/',
      'src/',
      'pnpm',
      'npm ',
      'vitest',
      'jest',
      'make ',
      'React',
      'TypeScript',
      'Hono',
      'Claude Code',
      'get_information',
      'search_memex',
      'spec(',
      'milestone(',
      '()',
    ]) {
      expect(text, `the prompt must not name "${token}"`).not.toContain(token);
      expect(label, `the label must not name "${token}"`).not.toContain(token);
    }
    expect(text).not.toMatch(/\b(std|spec|dec|ac|doc|cl|t|ms)-\d+\b/i);
  });
});
