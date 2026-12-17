// spec-695: what the MCP server tells a connected agent, at the shared layer.
//   ac-8  the Spec offer is one tested sentence, read from one Scaffold node.
//   ac-10 the setup scripts and the reminder carry no phrases and never put a request ahead
//         of the check for a Spec.
//   ac-7  nothing served or installed tells anyone to link a repo or write Memex into it.
import { describe, expect, it } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import {
  ONBOARDING_SCAFFOLD_IDS,
  renderOnboardingFooter,
  renderOnboardingGuidance,
  setupLine,
  specOfferLine,
  type OnboardingVariant,
} from './onboarding.js';
import {
  claudeCodeAddCommand,
  claudeCodeSetupCommand,
  claudeCodeStartCommand,
  codexStartCommand,
  codexAddCommand,
  codexConfigToml,
  cursorInstallLink,
  cursorMcpJson,
  vscodeInstallLink,
  vscodeMcpJson,
} from './mcp-install.js';
import { BASE_SCAFFOLD, ONBOARDING_OFFER_NOTE_PROSE } from './scaffold-data.js';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-695/acs/ac-${n}`;

/** The text tested with agents (85 of 86 offers). Changing a word means re-running the trigger check. */
const TESTED_SENTENCE =
  'This person plans their work in Memex. Before changing code for a feature or non-trivial change, search_memex for a Spec that covers it. If none does, offer once to plan it as a Spec first and wait for the answer. Not for small fixes or questions.';

const node = (id: string) => BASE_SCAFFOLD.promptButtons.find((b) => b.id === id);
const VARIANTS: OnboardingVariant[] = ['full', 'invited'];

function everyRender(): string[] {
  const out: string[] = [renderOnboardingFooter(), specOfferLine(), setupLine()];
  for (const variant of VARIANTS)
    for (const memexRef of ['acme/app', null])
      for (const specOffer of [true, false]) out.push(renderOnboardingGuidance({ variant, memexRef, specOffer }));
  return out;
}

describe('spec-695 ac-8: the Spec offer sentence', () => {
  it('is exactly the tested text, one line of at most 250 characters', () => {
    tagAc(AC(8));
    expect(specOfferLine()).toBe(TESTED_SENTENCE);
    expect(specOfferLine()).not.toContain('\n');
    expect(specOfferLine().length).toBeLessThanOrEqual(250);
    expect(specOfferLine().length).toBe(247);
  });

  it('is read from the one Scaffold node mcp-spec-offer, which says it was tested', () => {
    tagAc(AC(8));
    expect(ONBOARDING_SCAFFOLD_IDS.specOffer).toBe('mcp-spec-offer');
    const n = node('mcp-spec-offer');
    expect(n?.text).toBe(specOfferLine());
    expect(n?.rationale).toMatch(/TESTED WORDING/);
    expect(BASE_SCAFFOLD.promptButtons.filter((b) => b.text === TESTED_SENTENCE)).toHaveLength(1);
  });
});

describe('spec-695 ac-10: the scripts carry no phrases and keep the check first', () => {
  const PHRASES = [/Create a spec for/i, /Carry on with spec-/i, /Help me resolve the decisions/i, /Where are we on spec-/i];

  it('no script or reminder teaches a phrase, or puts a request ahead of the check', () => {
    tagAc(AC(10));
    for (const text of everyRender()) {
      for (const phrase of PHRASES) expect(text, String(phrase)).not.toMatch(phrase);
      expect(text).not.toMatch(/do that first/i);
    }
  });

  it('the scan sees a phrase when one is there', () => {
    tagAc(AC(10));
    expect(`${renderOnboardingFooter()} Say "Carry on with spec-1".`).toMatch(PHRASES[1]);
  });

  it.each(VARIANTS)('the %s script ends on the offer note only when the offer is on', (variant) => {
    tagAc(AC(10));
    const on = renderOnboardingGuidance({ variant, memexRef: 'acme/app', specOffer: true });
    const off = renderOnboardingGuidance({ variant, memexRef: 'acme/app', specOffer: false });
    expect(on.endsWith(ONBOARDING_OFFER_NOTE_PROSE)).toBe(true);
    expect(off).not.toContain(ONBOARDING_OFFER_NOTE_PROSE.trim());
    expect(on).toBe(off + ONBOARDING_OFFER_NOTE_PROSE);
  });
});

describe('spec-695 ac-7: nothing served or installed asks for a repo link or a note in the repo', () => {
  const LINKING = [/link(ing|ed)? (a|the|this|your)? ?(repo|repository|codebase|project)/i, /CLAUDE\.md/i, /AGENTS\.md/i, /(^|[\s"'`(])\.memex\b/i, /(write|add|save|put)\b[^.]*\b(note|file)\b[^.]*\b(repo|repository)/i];

  const installOutputs = (url: string) => [
    claudeCodeAddCommand(url),
    claudeCodeSetupCommand(url, 'mxt_abc'),
    claudeCodeStartCommand(),
    codexStartCommand(),
    codexAddCommand(url),
    codexConfigToml(url),
    cursorInstallLink(url),
    cursorMcpJson(url),
    vscodeInstallLink(url),
    vscodeMcpJson(url),
  ];

  it('no Scaffold node this Spec serves, no render and no install line mentions it', () => {
    tagAc(AC(7));
    const nodes = Object.values(ONBOARDING_SCAFFOLD_IDS).map((id) => node(id)!.text);
    const texts = [...nodes, ...everyRender(), ...installOutputs('https://memex.ai/mcp')];
    for (const text of texts) {
      let decoded = text;
      try {
        decoded = decodeURIComponent(text);
      } catch {
        // not percent-encoded
      }
      for (const pattern of LINKING) expect(decoded, `${pattern} in: ${decoded.slice(0, 80)}`).not.toMatch(pattern);
    }
  });

  it('the scan catches a linking instruction when one is there', () => {
    tagAc(AC(7));
    const hits = ['Link your repo to Memex first.', 'Add a Memex note to CLAUDE.md.'].filter((t) =>
      LINKING.some((p) => p.test(t)),
    );
    expect(hits).toHaveLength(2);
  });
});

describe('spec-695: a person whose Memex is not known', () => {
  it('is told to check, ask among several, never guess, and create one when there is none', () => {
    tagAc(AC(6));
    const text = renderOnboardingGuidance({ variant: 'full', memexRef: null, specOffer: true });
    expect(text).toMatch(/list_memexes/);
    expect(text).toMatch(/never guess/);
    expect(text).toMatch(/if they have none/);
    expect(text).not.toMatch(/They can reach more than one Memex/);
  });
});
