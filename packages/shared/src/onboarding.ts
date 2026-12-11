// spec-693: MCP-led onboarding. One paste starts the person's coding agent with the setup
// line, and the server hands the agent guidance that teaches a few phrases.
//
// The phrases are ONE list (dec-5): the Getting Started page, the server guidance and the
// email all read AGENT_PHRASES, so the three never disagree (std-50). The prose that wraps
// them lives in the Scaffold (scaffold-data.ts, std-15/std-23); this module fills its tokens.

import { BASE_SCAFFOLD, ONBOARDING_MEMEX_UNKNOWN_PROSE } from './scaffold-data.js';
import { toButtonPrompt } from './scaffold-model.js';

/** The handle the phrases name until a real Spec exists. */
const PLACEHOLDER_SPEC = 'spec-1';
const PLACEHOLDER_SPEC_RE = /\bspec-1\b/g;
const SPEC_HANDLE_RE = /^spec-\d+$/;

/** spec-693 dec-5: what a person can say to their agent, in this order, as they would type it. */
export const AGENT_PHRASES = [
  'Create a spec for …',
  `Carry on with ${PLACEHOLDER_SPEC}`,
  `Help me resolve the decisions on ${PLACEHOLDER_SPEC}`,
  `Where are we on ${PLACEHOLDER_SPEC}?`,
] as const;

/**
 * The phrases with a real Spec's handle in place of `spec-1`; unchanged without one. A value
 * that is not a Spec handle (`spec-N`) is refused rather than placed in a phrase.
 */
export function agentPhrasesFor(specHandle?: string | null): readonly string[] {
  if (specHandle === undefined || specHandle === null) return [...AGENT_PHRASES];
  if (!SPEC_HANDLE_RE.test(specHandle)) {
    throw new Error(`agentPhrasesFor: "${specHandle}" is not a Spec handle (spec-N)`);
  }
  return AGENT_PHRASES.map((phrase) => phrase.replace(PLACEHOLDER_SPEC_RE, specHandle));
}

/** The Scaffold nodes behind the onboarding text. */
export const ONBOARDING_SCAFFOLD_IDS = {
  setupLine: 'getting-started-setup-line',
  full: 'mcp-onboarding-full',
  invited: 'mcp-onboarding-invited',
  footer: 'mcp-onboarding-footer',
} as const;

/** spec-693 dec-4: new and returning people get the full script; invited people the shorter one. */
export type OnboardingVariant = 'full' | 'invited';

function scaffoldText(buttonId: string, context: Record<string, unknown>): string {
  const text = toButtonPrompt({ dataset: BASE_SCAFFOLD, buttonId, context });
  if (text === null) throw new Error(`onboarding: Scaffold node "${buttonId}" is missing`);
  return text;
}

/** The line the person's agent starts with: "Set me up in Memex". */
export function setupLine(): string {
  return scaffoldText(ONBOARDING_SCAFFOLD_IDS.setupLine, {});
}

export interface OnboardingGuidanceInput {
  variant: OnboardingVariant;
  /** `<namespace>/<memex>`, or null when the person could be in more than one (std-5). */
  memexRef: string | null;
  /** A real Spec to name in the phrases in place of `spec-1`. */
  specHandle?: string | null;
}

/** The guidance the server adds to the agent's instructions while the person is onboarding. */
export function renderOnboardingGuidance(input: OnboardingGuidanceInput): string {
  const phrases = agentPhrasesFor(input.specHandle);
  return scaffoldText(ONBOARDING_SCAFFOLD_IDS[input.variant], {
    memexRef: input.memexRef ? `\`${input.memexRef}\`` : ONBOARDING_MEMEX_UNKNOWN_PROSE,
    phrases: phrases.map((phrase) => `- "${phrase}"`).join('\n'),
    firstPhrase: phrases[0],
    setupLine: setupLine(),
  });
}

/** The one-line reminder carried in the platform footer of tool responses while onboarding. */
export function renderOnboardingFooter(input: { specHandle?: string | null }): string {
  const phrases = agentPhrasesFor(input.specHandle);
  return scaffoldText(ONBOARDING_SCAFFOLD_IDS.footer, {
    phrases: phrases.map((phrase) => `"${phrase}"`).join(', '),
  });
}

// ── The setup-token mint contract (spec-693 dec-1) ──────────────────────────────
// Getting Started calls this when the person clicks Copy (never on page load). The session
// is the only credential it accepts; anyone outside the new experience gets a 404 (std-7).

/** POST, authenticated by session. Not tenant-scoped: the token belongs to the person. */
export const SETUP_COMMAND_PATH = '/api/getting-started/setup-command';

export interface SetupCommandResponse {
  /** The raw `mxt_` setup token, returned once. */
  token: string;
  /** The Claude Code one-paste command carrying it (`claudeCodeSetupCommand`). */
  command: string;
  /** ISO-8601: when the token stops working if it has still not been used. */
  expiresAt: string;
}
