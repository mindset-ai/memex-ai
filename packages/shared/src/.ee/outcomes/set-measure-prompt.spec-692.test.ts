// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-4 (issue-1; std-34 cl-3, std-23, std-22) — the hidden Outcome page's
// no-measures state hands the step to an agent with the `set-outcome-measure` Prompt Button.
// The prose is a `prompt_button` node in the Scaffold, never in the page; it carries the
// Memex and Outcome refs as placeholders; it asks the agent to propose and wait before it
// sets anything; it names only Memex calls that exist (the `measure` verb on `milestone`,
// the `measures` view on `get`); and it is portable: no path, language or framework.
// The page half (the page renders <PromptButton> by this id) is asserted beside the page,
// in packages/ui/src/components/.ee/outcomes/OutcomePage.spec-692.test.tsx.

import { describe, it, expect } from 'vitest';
import { toButtonPrompt } from '../../scaffold-model.js';
import { BASE_SCAFFOLD } from '../../scaffold-data.js';
import { toolManifest } from '../../tool-manifest.js';

const ID = 'set-outcome-measure';
const node = () => BASE_SCAFFOLD.promptButtons.find((b) => b.id === ID);
const CONTEXT = { memexRef: 'acme/launchpad', outcomeRef: 'acme/launchpad/milestones/ms-4' };

describe('spec-692 — the set-a-measure Prompt Button (issue-1)', () => {
  it('is a prompt_button node with the label the page shows', () => {
    const b = node();
    expect(b, `the Scaffold must carry the '${ID}' Prompt Button`).toBeTruthy();
    expect(b!.kind).toBe('prompt_button');
    expect(b!.label).toBe('Copy prompt: set a measure');
    expect(b!.openName!.startsWith(b!.label)).toBe(true);
    expect(b!.surfaces).toEqual(['outcome-page']);
    expect(b!.rationale.length).toBeGreaterThan(0);
  });

  it('composes with the Memex and Outcome refs and leaves no placeholder unresolved', () => {
    const prompt = toButtonPrompt({ dataset: BASE_SCAFFOLD, buttonId: ID, context: CONTEXT, orgBlocks: [] })!;
    expect(prompt).toContain('acme/launchpad');
    expect(prompt).toContain("get({ ref: 'acme/launchpad/milestones/ms-4' })");
    expect(prompt).not.toMatch(/\{(memexRef|outcomeRef)\}/);
  });

  it('proposes and waits before setting anything, and confirms the event key first', () => {
    const { text } = node()!;
    expect(text).toContain('wait for my go-ahead');
    expect(text).toContain('Change nothing before it');
    expect(text).toContain('An event key cannot change once set');
  });

  it('names only calls that exist: milestone verb measure and get view measures', () => {
    const { text } = node()!;
    expect(text).toContain("milestone({ verb: 'measure'");
    expect(text).toContain("view: 'measures'");
    const milestone = toolManifest.find((t) => t.name === 'milestone')!;
    const get = toolManifest.find((t) => t.name === 'get')!;
    expect(Object.keys(milestone.verbs)).toContain('measure');
    expect(milestone.args).toContain('measure?');
    expect(Object.keys(get.verbs)).toContain('measures');
  });

  it('is portable: no file path, language, framework or bare handle (std-22)', () => {
    const { text } = node()!;
    expect(text).not.toMatch(/\.(ts|js|py|rb|go|json)\b/);
    expect(text).not.toMatch(/\b(npm|pnpm|pip|yarn|React|Node)\b/);
    expect(text).not.toMatch(/\b(spec|ms)-\d+\b/);
  });
});
