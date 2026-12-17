// spec-103 t-2: tests for the Prompt Button projections (D-7).
//
// spec-697 split them: `toButtonProcedure` composes what the agent reads (base text
// first, enabled Org appends after, compose-then-interpolate, rationale excluded), and
// `toButtonPrompt` renders the one-line clipboard text and never joins an Org append
// (dec-3, ac-8). Also: missing-node/null, safe missing-context, and the parity guard
// that button-targeted Org blocks do NOT leak into the agent nudge channel.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import {
  toButtonPrompt,
  toButtonProcedure,
  toNudge,
  type GuidanceBlock,
  type GuidanceTarget,
  type PromptButtonNode,
  type ScaffoldDataset,
} from './scaffold-model.js';
import { BASE_SCAFFOLD } from './scaffold-data.js';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-103/acs/ac-${n}`;

// ── helpers ──────────────────────────────────────────────────────────────

function makeButton(overrides: Partial<PromptButtonNode> = {}): PromptButtonNode {
  return {
    kind: 'prompt_button',
    id: overrides.id ?? 'create-tasks',
    label: overrides.label ?? 'Create Tasks',
    text: overrides.text ?? 'Create tasks for ${specRef}.',
    ...(overrides.copy !== undefined ? { copy: overrides.copy } : {}),
    surfaces: overrides.surfaces ?? ['spec-header'],
    rationale: overrides.rationale ?? 'Hand a specify-phase Spec to an agent.',
  };
}

function makeOrgButtonBlock(overrides: Partial<GuidanceBlock> = {}): GuidanceBlock {
  return {
    kind: 'guidance_block',
    source: 'org',
    target: overrides.target ?? { button: 'create-tasks' },
    text: overrides.text ?? 'ORG: cite the Jira ticket.',
    enabled: overrides.enabled ?? true,
    order: overrides.order ?? 0,
    rationale: overrides.rationale ?? 'Org append for the create-tasks button.',
    orgId: 'org-1',
    authorId: 'user-1',
    createdAt: '2026-06-01T00:00:00Z',
    updatedAt: '2026-06-01T00:00:00Z',
  };
}

function datasetWith(buttons: PromptButtonNode[]): ScaffoldDataset {
  return {
    phases: [],
    promptBlocks: [],
    tools: [],
    transitions: [],
    baseGuidance: [],
    promptButtons: buttons,
  };
}

// ── ac-10: shared model shape ────────────────────────────────────────────

describe('Prompt Button scaffold shape (ac-10)', () => {
  it('exposes the prompt_button kind, promptButtons dataset array, and target.button', () => {
    tagAc(AC(10));

    expect(Array.isArray(BASE_SCAFFOLD.promptButtons)).toBe(true);

    const node = makeButton();
    expect(node.kind).toBe('prompt_button');

    const target: GuidanceTarget = { button: 'create-tasks' };
    expect(target.button).toBe('create-tasks');
  });
});

// ── ac-11: composition contract ──────────────────────────────────────────

describe('toButtonProcedure composition (ac-11)', () => {
  it('composes base first, then enabled Org appends ordered by `order`', () => {
    tagAc(AC(11));

    const dataset = datasetWith([makeButton({ id: 'b', text: 'BASE' })]);
    const org: GuidanceBlock[] = [
      makeOrgButtonBlock({ target: { button: 'b' }, text: 'ORG-2', order: 2 }),
      makeOrgButtonBlock({ target: { button: 'b' }, text: 'ORG-1', order: 1 }),
    ];

    const out = toButtonProcedure({ dataset, buttonId: 'b', context: {}, orgBlocks: org });
    expect(out).toBe('BASE\n\nORG-1\n\nORG-2');
  });

  it('excludes disabled Org blocks and blocks targeting a different button', () => {
    tagAc(AC(11));

    const dataset = datasetWith([makeButton({ id: 'b', text: 'BASE' })]);
    const org: GuidanceBlock[] = [
      makeOrgButtonBlock({ target: { button: 'b' }, text: 'ENABLED', enabled: true, order: 0 }),
      makeOrgButtonBlock({ target: { button: 'b' }, text: 'DISABLED', enabled: false, order: 1 }),
      makeOrgButtonBlock({ target: { button: 'other' }, text: 'OTHER', order: 2 }),
    ];

    const out = toButtonProcedure({ dataset, buttonId: 'b', context: {}, orgBlocks: org });
    expect(out).toBe('BASE\n\nENABLED');
  });

  it('interpolates AFTER composition so Org appends can use ${context} placeholders', () => {
    tagAc(AC(11));

    const dataset = datasetWith([makeButton({ id: 'b', text: 'Base for ${who}.' })]);
    const org: GuidanceBlock[] = [
      makeOrgButtonBlock({ target: { button: 'b' }, text: 'Org note for ${who}.' }),
    ];

    const out = toButtonProcedure({ dataset, buttonId: 'b', context: { who: 'Mindset' }, orgBlocks: org });
    expect(out).toBe('Base for Mindset.\n\nOrg note for Mindset.');
  });

  it('never includes node or block rationale', () => {
    tagAc(AC(11));

    const dataset = datasetWith([makeButton({ id: 'b', text: 'BODY', rationale: 'SECRET-RATIONALE' })]);
    const org: GuidanceBlock[] = [
      makeOrgButtonBlock({ target: { button: 'b' }, text: 'APPEND', rationale: 'ORG-SECRET' }),
    ];

    const out = toButtonProcedure({ dataset, buttonId: 'b', context: {}, orgBlocks: org }) ?? '';
    expect(out).not.toContain('SECRET-RATIONALE');
    expect(out).not.toContain('ORG-SECRET');
  });

  it('button-targeted Org blocks ride toButtonProcedure, not toNudge (parity guard)', () => {
    tagAc(AC(11));

    const dataset = datasetWith([makeButton({ id: 'b', text: 'BASE' })]);
    const org: GuidanceBlock[] = [makeOrgButtonBlock({ target: { button: 'b' }, text: 'BTN-ONLY' })];

    // Picked up by the button projection...
    expect(toButtonProcedure({ dataset, buttonId: 'b', context: {}, orgBlocks: org })).toContain('BTN-ONLY');

    // ...and NOT leaked into the agent nudge channel (button-only target, phase/tool absent).
    const nudge = toNudge({ dataset, tool: 'task', phase: 'build', orgBlocks: org });
    expect(nudge).not.toContain('BTN-ONLY');
  });
});

// ── single-brace placeholders + the shipped verify-spec button ───────────

describe('placeholder syntax + shipped buttons (ac-11)', () => {
  it('interpolates single-brace {placeholders}, not only ${...}', () => {
    tagAc(AC(11));

    const dataset = datasetWith([makeButton({ id: 'b', text: 'Hi {name}, see {url}.' })]);
    const out = toButtonPrompt({ dataset, buttonId: 'b', context: { name: 'Ada', url: 'https://x' } });
    expect(out).toBe('Hi Ada, see https://x.');
  });

  it('renders the shipped verify-spec button with every placeholder filled', () => {
    tagAc(AC(11));

    const out =
      toButtonProcedure({
        dataset: BASE_SCAFFOLD,
        buttonId: 'verify-spec',
        context: { namespace: 'ns', memex: 'mx', handle: 'spec-9', title: 'T', url: 'https://u' },
      }) ?? '';

    expect(out).toContain('You are working in Memex (ns/mx)');
    expect(out).toContain('Spec spec-9 "T"');
    expect(out).toContain("ref: 'ns/mx/specs/spec-9'");
    // no token left unfilled
    expect(out).not.toMatch(/\{(?:namespace|memex|handle|title|url)\}/);
  });

  // spec-159 ac-17: the new specify-phase handoff node — instructs a coding agent
  // to study the Spec and create Decisions + scope ACs, same `{token}` slots as
  // the build/verify nodes.
  it('renders the shipped plan-handoff button: Decisions + scope ACs, every placeholder filled', () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-159/acs/ac-17');

    const node = BASE_SCAFFOLD.promptButtons.find((b) => b.id === 'plan-handoff');
    expect(node).toBeTruthy();
    expect(node!.surfaces).toContain('spec-header');

    const out =
      toButtonProcedure({
        dataset: BASE_SCAFFOLD,
        buttonId: 'plan-handoff',
        context: { namespace: 'ns', memex: 'mx', handle: 'spec-9', title: 'T', url: 'https://u' },
      }) ?? '';

    expect(out).toContain('You are working in Memex (ns/mx)');
    expect(out).toContain('Spec spec-9 "T"');
    expect(out).toContain('Status: specify');
    expect(out).toContain("ref: 'ns/mx/specs/spec-9'");
    // It directs the agent to surface/resolve Decisions and author scope ACs.
    expect(out).toMatch(/decision\(verb: "create"\)/);
    expect(out).toMatch(/kind: 'scope'/);
    // It must NOT push the agent into building / creating tasks (that's `build`).
    expect(out).toMatch(/do NOT write product code|create tasks/i);
    // no token left unfilled
    expect(out).not.toMatch(/\{(?:namespace|memex|handle|title|url)\}/);
  });

  // spec-159 ac-17: the specify-phase handoff node makes per-decision grounding MANDATORY
  // — before discussing each surfaced Decision the agent must search the Memex's
  // history along BOTH axes (prior decisions AND coding standards), once per
  // decision. This is the load-bearing instruction that stops a team from
  // contradicting itself; pin its exact shape so a copy-edit can't quietly drop it.
  it('plan-handoff mandates per-decision grounding against prior decisions AND standards', () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-159/acs/ac-17');

    const out =
      toButtonProcedure({
        dataset: BASE_SCAFFOLD,
        buttonId: 'plan-handoff',
        context: { namespace: 'ns', memex: 'mx', handle: 'spec-9', title: 'T', url: 'https://u' },
      }) ?? '';

    // The grounding is keyed PER DECISION and explicitly once-per-decision /
    // mandatory — not a single Spec-level sweep.
    expect(out).toMatch(/PER DECISION/);
    expect(out).toMatch(/once per decision/i);
    // Both search axes are spelled out as search_memex calls with the two kinds.
    expect(out).toMatch(/search_memex\(\{ query:[^}]*kind: 'decision' \}\)/);
    expect(out).toMatch(/search_memex\(\{ query:[^}]*kind: 'standard' \}\)/);
    // Each search is scoped to the decision's own topic, not a generic query.
    expect(out).toContain("query: '<this decision's topic>'");
  });

  // spec-651 ac-2: the reviewer handoff (spec-159 ac-19) is gone with per-Spec
  // roles — each phase has one handoff prompt, the same for everyone.
  it('ships no review-handoff button: each phase has one prompt', () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-651/acs/ac-2');
    expect(BASE_SCAFFOLD.promptButtons.find((b) => b.id === 'review-handoff')).toBeUndefined();
    expect(
      toButtonPrompt({
        dataset: BASE_SCAFFOLD,
        buttonId: 'review-handoff',
        context: { namespace: 'ns', memex: 'mx', handle: 'spec-9', title: 'T', url: 'https://u' },
      }),
    ).toBeNull();
  });
});

// ── ac-4: Copy emits exactly the composed output ─────────────────────────

describe('toButtonPrompt is the byte-for-byte source of what Copy emits (ac-4)', () => {
  it('renders a base node with context to the exact expected string', () => {
    tagAc(AC(4));

    const dataset = datasetWith([makeButton({ id: 'b', text: 'Hello ${name}, do ${task}.' })]);
    const out = toButtonPrompt({ dataset, buttonId: 'b', context: { name: 'Ada', task: 'planning' } });
    expect(out).toBe('Hello Ada, do planning.');
  });
});

// ── spec-697: the clipboard line never carries an Org append (ac-8) ──────

const AC697 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-697/acs/ac-${n}`;

describe('spec-697 — toButtonPrompt is the one-line clipboard text, the procedure is toButtonProcedure (ac-8)', () => {
  it('copies `copy` when the node has one, else `text`; the procedure is always `text`', () => {
    tagAc(AC697(8));
    const dataset = datasetWith([
      makeButton({ id: 'served', text: 'LONG PROCEDURE for {spec}', copy: 'Build {spec}' }),
      makeButton({ id: 'line', text: 'Reopen {spec}' }),
    ]);
    const context = { spec: 'spec-12' };
    expect(toButtonPrompt({ dataset, buttonId: 'served', context })).toBe('Build spec-12');
    expect(toButtonProcedure({ dataset, buttonId: 'served', context })).toBe('LONG PROCEDURE for spec-12');
    expect(toButtonPrompt({ dataset, buttonId: 'line', context })).toBe('Reopen spec-12');
  });

  it('never joins an Org append to the clipboard text; the procedure carries it', () => {
    tagAc(AC697(8));
    const dataset = datasetWith([makeButton({ id: 'served', text: 'PROCEDURE', copy: 'Build {spec}' })]);
    const org = [makeOrgButtonBlock({ target: { button: 'served' }, text: 'ORG-APPEND' })];
    // A caller that still hands over Org blocks (as the pre-spec-697 signature allowed) is
    // ignored at runtime, not only refused by the type.
    const legacyInput = { dataset, buttonId: 'served', context: { spec: 'spec-12' }, orgBlocks: org };
    expect(toButtonPrompt(legacyInput as Parameters<typeof toButtonPrompt>[0])).toBe('Build spec-12');
    expect(toButtonProcedure(legacyInput)).toBe('PROCEDURE\n\nORG-APPEND');
  });

  it('no shipped button copies an Org append, even when every button has one', () => {
    tagAc(AC697(8));
    const org = BASE_SCAFFOLD.promptButtons.map((b, i) =>
      makeOrgButtonBlock({ target: { button: b.id }, text: `ORG-APPEND-FOR-${b.id}`, order: i }),
    );
    for (const b of BASE_SCAFFOLD.promptButtons) {
      const input = { dataset: BASE_SCAFFOLD, buttonId: b.id, context: {}, orgBlocks: org };
      const copied = toButtonPrompt(input as Parameters<typeof toButtonPrompt>[0]) ?? '';
      expect(copied, b.id).not.toContain('ORG-APPEND');
      // ...and the server-side projection still serves it with the procedure.
      expect(toButtonProcedure(input), b.id).toContain(`ORG-APPEND-FOR-${b.id}`);
    }
  });
});

// ── totality: missing node + safe missing-context ────────────────────────

describe('toButtonPrompt totality', () => {
  it('returns null when no PromptButtonNode matches buttonId', () => {
    const dataset = datasetWith([makeButton({ id: 'b' })]);
    expect(toButtonPrompt({ dataset, buttonId: 'nope', context: {} })).toBeNull();
    expect(toButtonProcedure({ dataset, buttonId: 'nope', context: {} })).toBeNull();
  });

  it('leaves unresolved ${placeholders} intact and never throws', () => {
    const dataset = datasetWith([makeButton({ id: 'b', text: 'Hi ${name}, ${missing} here.' })]);
    const out = toButtonPrompt({ dataset, buttonId: 'b', context: { name: 'Ada' } });
    expect(out).toBe('Hi Ada, ${missing} here.');
  });
});
