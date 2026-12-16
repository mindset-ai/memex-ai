// spec-693 dec-5 (ac-14, the shared-list half): the four phrases are exported once, in the
// agreed order, and the onboarding guidance renders that export rather than retyping it.
// The page (t-4) and the email (t-5) add their own halves against the same export.
import { describe, expect, it } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import {
  AGENT_PHRASES,
  ONBOARDING_SCAFFOLD_IDS,
  SETUP_COMMAND_PATH,
  agentPhrasesFor,
  renderOnboardingFooter,
  renderOnboardingGuidance,
  setupLine,
  type SetupCommandResponse,
} from './onboarding.js';
import * as shared from './index.js';
import { BASE_SCAFFOLD } from './scaffold-data.js';

const AC_14 = 'mindset-prod/memex-building-itself/specs/spec-693/acs/ac-14';

const node = (id: string) => BASE_SCAFFOLD.promptButtons.find((b) => b.id === id);

/** The phrases a rendered text teaches: every double-quoted string in it. */
function quoted(text: string): string[] {
  return [...text.matchAll(/"([^"\n]+)"/g)].map((m) => m[1]);
}

describe('spec-693 dec-5: the four phrases (ac-14)', () => {
  it('are exactly these four, in this order', () => {
    tagAc(AC_14);
    expect(AGENT_PHRASES).toEqual([
      'Create a spec for …',
      'Carry on with spec-1',
      'Help me resolve the decisions on spec-1',
      'Where are we on spec-1?',
    ]);
  });

  it('are exported once, from the package index, as the same object', () => {
    tagAc(AC_14);
    expect(shared.AGENT_PHRASES).toBe(AGENT_PHRASES);
    expect(shared.agentPhrasesFor).toBe(agentPhrasesFor);
  });

  it('take a real Spec handle in place of spec-1, and keep spec-1 without one', () => {
    tagAc(AC_14);
    expect(agentPhrasesFor('spec-42')).toEqual([
      'Create a spec for …',
      'Carry on with spec-42',
      'Help me resolve the decisions on spec-42',
      'Where are we on spec-42?',
    ]);
    expect(agentPhrasesFor()).toEqual([...AGENT_PHRASES]);
    expect(agentPhrasesFor(null)).toEqual([...AGENT_PHRASES]);
  });

  it('refuse a handle that is not a Spec handle rather than placing it in a phrase', () => {
    tagAc(AC_14);
    for (const bad of ['', 'spec-', 'doc-3', 'spec-1; rm', 'SPEC-1', 'spec-1"']) {
      expect(() => agentPhrasesFor(bad), bad).toThrow();
    }
  });
});

describe('spec-693: the onboarding Scaffold text (ac-14)', () => {
  it('lives in four Scaffold prompt nodes', () => {
    tagAc(AC_14);
    for (const id of Object.values(ONBOARDING_SCAFFOLD_IDS)) {
      const n = node(id);
      expect(n, id).toBeDefined();
      expect(n!.rationale.length, id).toBeGreaterThan(0);
    }
    expect(setupLine()).toBe('Set me up in Memex');
  });

  it('never retypes a phrase or the setup line: the nodes carry tokens, the render fills them', () => {
    tagAc(AC_14);
    for (const id of [ONBOARDING_SCAFFOLD_IDS.full, ONBOARDING_SCAFFOLD_IDS.invited, ONBOARDING_SCAFFOLD_IDS.footer]) {
      const text = node(id)!.text;
      for (const phrase of [...AGENT_PHRASES, 'Set me up in Memex']) {
        expect(text, `${id} retypes "${phrase}"`).not.toContain(phrase);
      }
    }
  });

  it.each(['full', 'invited'] as const)('the %s guidance teaches the four phrases, in order, and no others', (variant) => {
    tagAc(AC_14);
    const text = renderOnboardingGuidance({ variant, memexRef: 'acme/app', specHandle: 'spec-7' });
    const phrases = agentPhrasesFor('spec-7');
    let from = 0;
    for (const phrase of phrases) {
      const at = text.indexOf(`"${phrase}"`, from);
      expect(at, phrase).toBeGreaterThanOrEqual(from);
      from = at;
    }
    const strays = quoted(text).filter((q) => !phrases.includes(q) && q !== setupLine());
    expect(strays).toEqual([]);
  });

  it('the footer block names the four phrases and no others', () => {
    tagAc(AC_14);
    const text = renderOnboardingFooter({});
    for (const phrase of AGENT_PHRASES) expect(text).toContain(`"${phrase}"`);
    expect(quoted(text).filter((q) => !(AGENT_PHRASES as readonly string[]).includes(q))).toEqual([]);
    expect(text.split('\n').length).toBeLessThanOrEqual(2);
  });

  it('the stray check catches a phrase that is not in the list', () => {
    tagAc(AC_14);
    const text = `${renderOnboardingFooter({})} Or say "Build spec-1".`;
    expect(quoted(text).filter((q) => !(AGENT_PHRASES as readonly string[]).includes(q))).toEqual(['Build spec-1']);
  });

  it('names the Memex when it is known, and says to ask when it is not', () => {
    tagAc(AC_14);
    const known = renderOnboardingGuidance({ variant: 'full', memexRef: 'acme/app' });
    expect(known).toContain('acme/app');
    const unknown = renderOnboardingGuidance({ variant: 'full', memexRef: null });
    expect(unknown).toMatch(/ask/i);
    expect(unknown).toMatch(/never guess/i);
  });

  it('covers what the agent must do: what Memex is, ask first, create nothing yet, their request first', () => {
    tagAc(AC_14);
    const text = renderOnboardingGuidance({ variant: 'full', memexRef: 'acme/app' });
    expect(text).toMatch(/Spec/);
    expect(text).toMatch(/acceptance criteria/);
    expect(text).toMatch(/Create nothing/i);
    expect(text).toMatch(/no project|no codebase/i);
    expect(text).toMatch(/already a request/i);
  });

  it('the invited variant points at the team\'s existing Specs', () => {
    tagAc(AC_14);
    const text = renderOnboardingGuidance({ variant: 'invited', memexRef: 'acme/app', specHandle: 'spec-9' });
    expect(text).toMatch(/team/);
    expect(text).toContain('"Where are we on spec-9?"');
    expect(text.length).toBeLessThan(renderOnboardingGuidance({ variant: 'full', memexRef: 'acme/app' }).length);
  });

  it('leaves no token unfilled and assumes no language, framework or file layout (std-22)', () => {
    tagAc(AC_14);
    const texts = [
      renderOnboardingGuidance({ variant: 'full', memexRef: 'acme/app' }),
      renderOnboardingGuidance({ variant: 'full', memexRef: null }),
      renderOnboardingGuidance({ variant: 'invited', memexRef: 'acme/app' }),
      renderOnboardingFooter({ specHandle: 'spec-3' }),
    ];
    for (const text of texts) {
      expect(text).not.toMatch(/\{\w+\}/);
      expect(text).not.toMatch(/\b(npm|pnpm|yarn|git|package\.json|src\/|typescript|python|react)\b/i);
    }
  });
});

describe('spec-693 dec-1: the setup-token mint contract', () => {
  it('is a POST to one path, answering the token, the built command and when it expires', () => {
    expect(SETUP_COMMAND_PATH).toBe('/api/getting-started/setup-command');
    const sample: SetupCommandResponse = { token: 'mxt_x', command: 'claude …', expiresAt: '2026-12-12T00:00:00.000Z' };
    expect(Object.keys(sample).sort()).toEqual(['command', 'expiresAt', 'token']);
  });
});
