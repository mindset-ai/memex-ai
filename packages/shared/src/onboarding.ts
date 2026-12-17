// spec-693 / spec-695: what Memex tells a connected coding agent about the person it works for.
//
// Two things, both served by the MCP server in its instructions: the Spec offer, one tested
// sentence that makes the agent check Memex before building a feature, and a short setup
// script for someone who has just arrived. The prose lives in the Scaffold (scaffold-data.ts,
// std-15/std-23); this module fills its tokens.

import {
  BASE_SCAFFOLD,
  ONBOARDING_MEMEX_UNKNOWN_PROSE,
  ONBOARDING_OFFER_NOTE_PROSE,
} from './scaffold-data.js';
import { toButtonProcedure, toButtonPrompt } from './scaffold-model.js';

/** The Scaffold nodes behind the text. */
export const ONBOARDING_SCAFFOLD_IDS = {
  specOffer: 'mcp-spec-offer',
  setupLine: 'getting-started-setup-line',
  full: 'mcp-onboarding-full',
  invited: 'mcp-onboarding-invited',
  footer: 'mcp-onboarding-footer',
} as const;

/**
 * spec-695 dec-6: where a person is with Memex, the first that matches in this order.
 * Learning and regular people get no script; spec-637 adds its phase explanations to learning.
 */
export type OnboardingStage = 'invited' | 'new' | 'learning' | 'regular';

/** spec-693 dec-4: new and returning people get the full script; invited people the shorter one. */
export type OnboardingVariant = 'full' | 'invited';

/** Agent-facing prose: what the agent reads for the node (spec-697: `toButtonProcedure`). */
function scaffoldText(buttonId: string, context: Record<string, unknown>): string {
  const text = toButtonProcedure({ dataset: BASE_SCAFFOLD, buttonId, context });
  if (text === null) throw new Error(`onboarding: Scaffold node "${buttonId}" is missing`);
  return text;
}

/** The line the person's agent starts with: "Set me up in Memex". The person copies it, so
 *  it is the clipboard projection (std-23). */
export function setupLine(): string {
  const id = ONBOARDING_SCAFFOLD_IDS.setupLine;
  const text = toButtonPrompt({ dataset: BASE_SCAFFOLD, buttonId: id, context: {} });
  if (text === null) throw new Error(`onboarding: Scaffold node "${id}" is missing`);
  return text;
}

/** spec-695 dec-2: the sentence that goes first in the server's instructions. */
export function specOfferLine(): string {
  return scaffoldText(ONBOARDING_SCAFFOLD_IDS.specOffer, {});
}

export interface OnboardingGuidanceInput {
  variant: OnboardingVariant;
  /** `<namespace>/<memex>`, or null when the person could be in more than one (std-5). */
  memexRef: string | null;
  /** Whether the Spec offer is served beside this text. */
  specOffer: boolean;
}

/** The script the server adds to the agent's instructions while the person is new or invited. */
export function renderOnboardingGuidance(input: OnboardingGuidanceInput): string {
  return scaffoldText(ONBOARDING_SCAFFOLD_IDS[input.variant], {
    memexRef: input.memexRef ? `\`${input.memexRef}\`` : ONBOARDING_MEMEX_UNKNOWN_PROSE,
    setupLine: setupLine(),
    offerNote: input.specOffer ? ONBOARDING_OFFER_NOTE_PROSE : '',
  });
}

/** The one-line reminder carried in the platform footer of tool responses while onboarding. */
export function renderOnboardingFooter(): string {
  return scaffoldText(ONBOARDING_SCAFFOLD_IDS.footer, {});
}

// ── The setup-token mint contract (spec-693 dec-1) ──────────────────────────────
// The install picker calls this when the person clicks Copy (never on page load). The session
// is the only credential it accepts. spec-695 dec-3: any verified person may mint one, so
// Settings can offer the same line as Getting Started; unverified people get a 404 (std-7).

/** POST, authenticated by session. Not tenant-scoped: the token belongs to the person. */
export const SETUP_COMMAND_PATH = '/api/getting-started/setup-command';

export interface SetupCommandResponse {
  /** The raw `mxt_` setup token, returned once. */
  token: string;
  /** Claude Code's add command carrying it (`claudeCodeSetupCommand`); one line for every shell. */
  command: string;
  /** ISO-8601: when the token stops working if it has still not been used. */
  expiresAt: string;
}
