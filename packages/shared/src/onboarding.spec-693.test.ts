// spec-693 / spec-695: the onboarding Scaffold text and the setup-token mint contract.
// spec-695 dropped the four phrases (dec-2); what spec-693 set up and still holds is pinned
// here: the text lives in Scaffold nodes, names the Memex or says to ask, and stays portable.
import { describe, expect, it } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import {
  ONBOARDING_SCAFFOLD_IDS,
  SETUP_COMMAND_PATH,
  renderOnboardingFooter,
  renderOnboardingGuidance,
  setupLine,
  type SetupCommandResponse,
} from './onboarding.js';
import * as shared from './index.js';
import { BASE_SCAFFOLD } from './scaffold-data.js';

const AC_14 = 'mindset-prod/memex-building-itself/specs/spec-693/acs/ac-14';

const node = (id: string) => BASE_SCAFFOLD.promptButtons.find((b) => b.id === id);

describe('spec-693: the onboarding Scaffold text (ac-14)', () => {
  it('lives in Scaffold prompt nodes, each with a rationale', () => {
    tagAc(AC_14);
    for (const id of Object.values(ONBOARDING_SCAFFOLD_IDS)) {
      const n = node(id);
      expect(n, id).toBeDefined();
      expect(n!.rationale.length, id).toBeGreaterThan(0);
    }
    expect(setupLine()).toBe('Set me up in Memex');
  });

  it('never retypes the setup line: the scripts carry a token, the render fills it', () => {
    tagAc(AC_14);
    for (const id of [ONBOARDING_SCAFFOLD_IDS.full, ONBOARDING_SCAFFOLD_IDS.invited]) {
      expect(node(id)!.text).not.toContain(setupLine());
      expect(node(id)!.text).toContain('{setupLine}');
      expect(renderOnboardingGuidance({ variant: id.endsWith('invited') ? 'invited' : 'full', memexRef: 'a/b', specOffer: true })).toContain(
        `"${setupLine()}"`,
      );
    }
  });

  it('the phrase helpers are gone from the package', () => {
    expect('AGENT_PHRASES' in shared).toBe(false);
    expect('agentPhrasesFor' in shared).toBe(false);
  });

  it('names the Memex when it is known, and says to ask when it is not', () => {
    tagAc(AC_14);
    const known = renderOnboardingGuidance({ variant: 'full', memexRef: 'acme/app', specOffer: true });
    expect(known).toContain('`acme/app`');
    const unknown = renderOnboardingGuidance({ variant: 'full', memexRef: null, specOffer: true });
    expect(unknown).toMatch(/ask which one/i);
    expect(unknown).toMatch(/never guess/i);
  });

  it('covers what the agent must do: what Memex is, ask first, create nothing yet, their request first', () => {
    tagAc(AC_14);
    const text = renderOnboardingGuidance({ variant: 'full', memexRef: 'acme/app', specOffer: true });
    expect(text).toMatch(/Spec/);
    expect(text).toMatch(/acceptance criteria/);
    // spec-695: it goes on to the first Spec, created only on their yes.
    expect(text).toMatch(/first Spec, and create it once they say yes/);
    expect(text).toMatch(/no project/i);
    expect(text).toMatch(/request of their own/i);
  });

  it("the invited variant points at the team's existing Specs and is shorter", () => {
    tagAc(AC_14);
    const text = renderOnboardingGuidance({ variant: 'invited', memexRef: 'acme/app', specOffer: true });
    expect(text).toMatch(/team's Specs/);
    expect(text.length).toBeLessThan(renderOnboardingGuidance({ variant: 'full', memexRef: 'acme/app', specOffer: true }).length);
  });

  it('the footer block is one line', () => {
    tagAc(AC_14);
    expect(renderOnboardingFooter().split('\n')).toHaveLength(1);
  });

  it('leaves no token unfilled and assumes no language, framework or file layout (std-22)', () => {
    tagAc(AC_14);
    const texts = [
      renderOnboardingGuidance({ variant: 'full', memexRef: 'acme/app', specOffer: true }),
      renderOnboardingGuidance({ variant: 'full', memexRef: null, specOffer: false }),
      renderOnboardingGuidance({ variant: 'invited', memexRef: 'acme/app', specOffer: true }),
      renderOnboardingFooter(),
      shared.specOfferLine(),
    ];
    for (const text of texts) {
      expect(text).not.toMatch(/\{\w+\}/);
      expect(text).not.toMatch(/\b(npm|pnpm|yarn|git|package\.json|src\/|typescript|python|react)\b/i);
    }
  });
});

describe('spec-693 dec-1 / spec-695 dec-3: the setup-token mint contract', () => {
  it('is a POST to one path, answering the token, both commands and when it expires', () => {
    expect(SETUP_COMMAND_PATH).toBe('/api/getting-started/setup-command');
    const sample: SetupCommandResponse = {
      token: 'mxt_x',
      command: 'claude …',
      windowsCommand: 'powershell …',
      expiresAt: '2026-12-12T00:00:00.000Z',
    };
    expect(Object.keys(sample).sort()).toEqual(['command', 'expiresAt', 'token', 'windowsCommand']);
  });
});
