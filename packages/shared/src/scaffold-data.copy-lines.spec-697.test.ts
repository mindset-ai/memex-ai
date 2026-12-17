// spec-697 — every copy-prompt button copies one short line in the person's own voice.
//
// The guard over the whole Scaffold: every node a person copies renders, through
// `toButtonPrompt` (the only producer of clipboard text, std-23), to ONE line of at most
// 100 characters (the sign-off at most 120), names the thing it acts on by handle, and
// names that thing's URL after the handle when the person belongs to more than one Memex
// (dec-1). The limit is counted on the line as a single-Memex person sees it: the URL a
// multi-Memex person gets is the object's own address, not prompt prose.
//
// Also pinned here: the phase buttons' labels, that no label is "Copy prompt", that the
// nodes with no live surface are gone, and `promptObject`, the one helper every surface
// fills object tokens with.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { BASE_SCAFFOLD, HANDOFF_BUTTON_BY_PHASE, promptObject, toButtonPrompt } from './index.js';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-697/acs/ac-${n}`;

/** Surfaces whose node text reaches an agent directly and is never copied by a person. */
const AGENT_ONLY_SURFACES = new Set(['mcp-instructions', 'mcp-onboarding', 'opening-turn']);

const isCopyNode = (surfaces: readonly string[]) => surfaces.some((s) => !AGENT_ONLY_SURFACES.has(s));
const COPY_NODES = BASE_SCAFFOLD.promptButtons.filter((b) => isCopyNode(b.surfaces));

/** Every live copy-prompt button. Adding or removing one is deliberate: update this list. */
const LIVE_COPY_IDS = [
  'plan-handoff',
  'opening-build-handoff',
  'verify-spec',
  'spec-find-decisions',
  'spec-settle-open',
  'spec-check-criteria',
  'spec-ready-for-build',
  'spec-fix-criterion',
  'spec-fix-issues',
  'spec-update-text',
  'spec-write-qa-report',
  'spec-mark-done',
  'spec-reopen',
  'review-candidates',
  'bootstrap-standards',
  'evolve-standard',
  'attribute-standard',
  'drift-item',
  'drift-work-through-all',
  'plan-milestone-specs',
  'reorder-boards-after-rerank',
  'set-outcome-measure',
  'explore-memex',
  'getting-started-setup-line',
] as const;

const SIGN_OFF = 'spec-mark-done';
const limitOf = (id: string) => (id === SIGN_OFF ? 120 : 100);

const MEMEX = 'acme-industries/customer-portal';
const BASE_URL = `https://memex.ai/${MEMEX}`;
const OBJECTS = {
  spec: { handle: 'spec-1234', url: `${BASE_URL}/specs/spec-1234` },
  std: { handle: 'std-123', url: `${BASE_URL}/standards/std-123` },
  ms: { handle: 'ms-123', url: `${BASE_URL}/milestones/ms-123` },
};

/** The context a surface passes, for a person in one Memex or in several. */
function contextFor(multiMemex: boolean): Record<string, string> {
  const obj = (k: keyof typeof OBJECTS) => promptObject({ ...OBJECTS[k], multiMemex });
  return {
    spec: obj('spec'),
    std: obj('std'),
    ms: obj('ms'),
    ac: 'ac-123',
    inMemex: multiMemex ? ` in ${MEMEX}` : '',
    on: obj('std'),
    comment: 'c-1234',
    memexRef: MEMEX,
    onDoc: ' on std-123',
  };
}

/** What each line must name. A node absent here names no object by design. */
const NAMES: Partial<Record<(typeof LIVE_COPY_IDS)[number], (keyof typeof OBJECTS)[]>> = {
  'plan-handoff': ['spec'],
  'opening-build-handoff': ['spec'],
  'verify-spec': ['spec'],
  'spec-find-decisions': ['spec'],
  'spec-settle-open': ['spec'],
  'spec-check-criteria': ['spec'],
  'spec-ready-for-build': ['spec'],
  'spec-fix-criterion': ['spec'],
  'spec-fix-issues': ['spec'],
  'spec-update-text': ['spec'],
  'spec-write-qa-report': ['spec'],
  'spec-mark-done': ['spec'],
  'spec-reopen': ['spec'],
  'review-candidates': ['spec'],
  'evolve-standard': ['std'],
  'attribute-standard': ['std'],
  'drift-item': ['std'],
  'plan-milestone-specs': ['ms'],
  'set-outcome-measure': ['ms'],
};

const render = (id: string, multiMemex: boolean) =>
  toButtonPrompt({ dataset: BASE_SCAFFOLD, buttonId: id, context: contextFor(multiMemex) });

describe('spec-697 — every copy prompt is one short line (ac-1, ac-6)', () => {
  it('the live copy-prompt buttons are exactly the expected set', () => {
    tagAc(AC(1));
    tagAc(AC(6));
    expect(COPY_NODES.map((b) => b.id).sort()).toEqual([...LIVE_COPY_IDS].sort());
  });

  it.each(LIVE_COPY_IDS)('%s renders to one line within its limit, every token filled', (id) => {
    tagAc(AC(1));
    tagAc(AC(6));
    const line = render(id, false);
    expect(line, `${id} has no node`).not.toBeNull();
    expect(line, `${id} is not one line`).not.toMatch(/[\r\n]/);
    expect(line!.trim(), `${id} has stray whitespace`).toBe(line);
    expect(line!.length, `${id}: "${line}" is ${line!.length} characters`).toBeLessThanOrEqual(limitOf(id));
    expect(line, `${id} has an unfilled token`).not.toMatch(/\{\w+\}/);
  });

  it.each(LIVE_COPY_IDS)('%s names its object by handle alone for a person in one Memex', (id) => {
    tagAc(AC(1));
    tagAc(AC(6));
    const line = render(id, false)!;
    for (const k of NAMES[id] ?? []) {
      expect(line).toMatch(new RegExp(`\\b${OBJECTS[k].handle}\\b`));
    }
    expect(line, `${id} carries a Memex URL for a one-Memex person`).not.toContain(BASE_URL);
  });

  it.each(LIVE_COPY_IDS)('%s follows the handle with its URL for a person in several Memexes', (id) => {
    tagAc(AC(1));
    tagAc(AC(6));
    const line = render(id, true)!;
    expect(line).not.toMatch(/[\r\n]/);
    for (const k of NAMES[id] ?? []) {
      expect(line).toContain(`${OBJECTS[k].handle} ${OBJECTS[k].url}`);
    }
    // The limit holds on the prose: the object's address is not prompt text.
    const prose = Object.values(OBJECTS).reduce((l, o) => l.replace(` ${o.url}`, ''), line);
    expect(prose.length, `${id}: "${prose}"`).toBeLessThanOrEqual(limitOf(id));
  });

  it('says which Memex when a line has no object to carry a URL', () => {
    tagAc(AC(6));
    expect(render('bootstrap-standards', false)).toBe('Bootstrap our Memex standards from this codebase');
    expect(render('bootstrap-standards', true)).toBe(`Bootstrap our Memex standards from this codebase in ${MEMEX}`);
    expect(render('drift-work-through-all', false)).toBe(`Walk me through the open drift in ${MEMEX} on std-123`);
  });

  it('only the sign-off carries the person’s permission as an extra sentence (dec-5)', () => {
    tagAc(AC(1));
    expect(render(SIGN_OFF, false)).toBe("I've read the QA report. Mark spec-1234 done");
    for (const id of LIVE_COPY_IDS.filter((i) => i !== SIGN_OFF)) {
      // One sentence: no full stop followed by another sentence.
      expect(render(id, false), id).not.toMatch(/[.!?] +[A-Z]/);
    }
  });

  it('names no MCP call, path, language or tool in a copied line (std-22, std-34)', () => {
    tagAc(AC(1));
    for (const id of LIVE_COPY_IDS) {
      const line = render(id, false)!;
      expect(line, id).not.toMatch(/\w\(|get_information|search_memex/);
      expect(line, id).not.toMatch(/\b(npm|pnpm|yarn|pytest|vitest|jest|cargo|git)\b/i);
      expect(line, id).not.toMatch(/\.(ts|tsx|js|py|rb|go|java)\b/);
    }
  });
});

describe('spec-697 — the approved wording', () => {
  const lines: Record<string, string> = {
    'plan-handoff': 'Help me plan spec-1234',
    'opening-build-handoff': 'Build spec-1234',
    'verify-spec': 'Verify spec-1234',
    'spec-find-decisions': 'Find the open decisions in spec-1234',
    'spec-settle-open': 'Help me resolve the decisions and comments on spec-1234',
    'spec-check-criteria': 'Check the acceptance criteria on spec-1234',
    'spec-ready-for-build': 'Move spec-1234 into build',
    'spec-fix-criterion': "Fix ac-123 on spec-1234, it's failing",
    'spec-fix-issues': 'Fix the open issues on spec-1234',
    'spec-update-text': "Bring spec-1234's text up to date with its decisions",
    'spec-write-qa-report': 'Write the QA report for spec-1234',
    'spec-reopen': 'Reopen spec-1234',
    'review-candidates': 'Help me review the candidate decisions on spec-1234',
    'evolve-standard': 'I want to change std-123',
    'attribute-standard': 'Set which repos std-123 applies to',
    'drift-item': 'Help me resolve the drift flagged on std-123 (c-1234)',
    'plan-milestone-specs': 'Plan the Specs for ms-123',
    'reorder-boards-after-rerank': 'Reorder the board to match the milestone order',
    'set-outcome-measure': 'Help me set the measures for ms-123',
    'explore-memex': 'Read https://www.memex.ai/docs and tell me what Memex is and how to connect it here',
    'getting-started-setup-line': 'Set me up in Memex',
  };
  it.each(Object.keys(lines))('%s', (id) => {
    expect(render(id, false)).toBe(lines[id]);
  });
});

describe('spec-697 — labels name an action and come from the node', () => {
  it('the phase buttons are labelled by what they do', () => {
    const label = (phase: 'specify' | 'build' | 'verify') =>
      BASE_SCAFFOLD.promptButtons.find((b) => b.id === HANDOFF_BUTTON_BY_PHASE[phase])?.label;
    expect(label('specify')).toBe('Work through this Spec');
    expect(label('build')).toBe('Build this Spec');
    expect(label('verify')).toBe('Verify this Spec');
  });

  it.each(LIVE_COPY_IDS)('%s has an action label that is not "Copy prompt"', (id) => {
    const node = COPY_NODES.find((b) => b.id === id)!;
    expect(node.label.trim().length).toBeGreaterThan(0);
    expect(node.label).not.toMatch(/copy prompt/i);
    expect(node.label).not.toMatch(/handoff/i);
  });
});

describe('spec-697 — prompts with no live surface are gone (dec-2)', () => {
  it.each([
    'opening-create-decisions',
    'opening-resolve-decisions',
    'opening-resolve-comments',
    'opening-refresh-narrative',
    'opening-resolve-issues',
    'opening-review-comment',
    'opening-review-issue',
    'wire-ac-tests',
    'spec-attach-asset',
  ])('%s', (id) => {
    expect(BASE_SCAFFOLD.promptButtons.find((b) => b.id === id)).toBeUndefined();
  });

  it('the in-app review actions stay: they are seeded into the agent, not copied', () => {
    for (const id of ['opening-review-summarise', 'opening-review-security', 'opening-review-design', 'opening-review-architecture']) {
      expect(BASE_SCAFFOLD.promptButtons.find((b) => b.id === id)?.surfaces).toEqual(['opening-turn']);
    }
  });
});

describe('spec-697 dec-1 — promptObject', () => {
  it('is the handle alone for a person in one Memex', () => {
    tagAc(AC(6));
    expect(promptObject({ handle: 'spec-12', url: 'https://memex.ai/a/b/specs/spec-12', multiMemex: false })).toBe('spec-12');
  });

  it('is the handle then the URL for a person in several Memexes', () => {
    tagAc(AC(6));
    expect(promptObject({ handle: 'spec-12', url: 'https://memex.ai/a/b/specs/spec-12', multiMemex: true })).toBe(
      'spec-12 https://memex.ai/a/b/specs/spec-12',
    );
  });

  it('falls back to the handle when there is no URL', () => {
    expect(promptObject({ handle: 'std-4', multiMemex: true })).toBe('std-4');
    expect(promptObject({ handle: 'std-4', url: null, multiMemex: true })).toBe('std-4');
    expect(promptObject({ handle: 'std-4', url: '', multiMemex: true })).toBe('std-4');
  });
});
