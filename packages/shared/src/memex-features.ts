// spec-630: which optional features a Memex has switched on. The definition is pure so the
// server, the sidebar and the settings page all read one answer.
//
// `memexes.feature_state` NULL means every feature is on: that is every existing Memex.
// A non-null state lists what has come on, so a slug it does not list is off. Specs and
// Standards are always on and are deliberately not features here. spec-649: neither is the
// Scaffold, which became Memex settings → Agent instructions; a stored `scaffold` key in an
// older state is simply never read.

export const MEMEX_FEATURE_SLUGS = [
  'trails',
  'skills',
  'milestones',
  'drift',
  'issues',
  'qa-reports',
  'insights',
] as const;

export type MemexFeatureSlug = (typeof MEMEX_FEATURE_SLUGS)[number];

/** How a feature came on: its content appeared, a first-run milestone, or an admin. */
export type FeatureVia = 'used' | 'unlocked' | 'manual';

/** The document that ended the first run, so Home can link to it. */
export interface FirstAgentResult {
  docType: string;
  handle: string;
}

export interface MemexFeatureState {
  features: Partial<Record<MemexFeatureSlug, { via: FeatureVia; at: string }>>;
  /** Features an admin switched off. Automatic triggers leave these alone. */
  off?: Partial<Record<MemexFeatureSlug, { at: string }>>;
  firstAgentResultAt?: string;
  firstAgentResult?: FirstAgentResult;
  firstVerifiedAcAt?: string;
}

/** True when `slug` is on: no state means all on; a state means only what it lists. */
export function isFeatureOn(
  state: MemexFeatureState | null | undefined,
  slug: MemexFeatureSlug,
): boolean {
  if (state == null) return true;
  return state.features?.[slug] != null;
}

export interface MemexFeatureDefinition {
  label: string;
  /** One plain line for the Features list and the switched-off page. */
  description: string;
  /** When it comes on by itself, or null when only an admin turns it on. */
  comesOn: string | null;
  /**
   * spec-664 (ac-13): where a feature with no sidebar item of its own shows up once it
   * is on, said in its switch copy so nobody switches it on and then cannot find it.
   * Null for a feature that has its own sidebar item.
   */
  appearsIn: string | null;
}

/**
 * Every optional feature. A Record, so a slug added later fails to compile until it
 * states its label, wording and page.
 */
export const MEMEX_FEATURE_DEFINITIONS: Record<MemexFeatureSlug, MemexFeatureDefinition> = {
  // spec-650: displayed as the Drift map; the slug keeps its old name (dec-1).
  trails: {
    label: 'Drift map',
    description: 'Where your codebase drifts from its Standards, discipline by discipline.',
    comesOn: 'Comes on with the first result from your coding agent.',
    appearsIn: null,
  },
  skills: {
    label: 'Skills',
    description: 'Reusable instructions your coding agent can pick up.',
    comesOn: 'Comes on with the first Skill or the first result from your coding agent.',
    appearsIn: null,
  },
  milestones: {
    label: 'Milestones',
    description: 'Group the Specs that deliver one outcome and follow their progress.',
    comesOn: null,
    appearsIn: null,
  },
  drift: {
    label: 'Drift',
    description: 'Places where the code and your Standards no longer agree.',
    comesOn: 'Comes on when the first drift item is flagged.',
    appearsIn: 'Shows as a tab in Inbox.',
  },
  issues: {
    label: 'Build Issues',
    description: 'Bugs and to-dos raised against your Specs.',
    comesOn: 'Comes on when the first Issue is raised.',
    appearsIn: 'Shows as a tab in Inbox.',
  },
  'qa-reports': {
    label: 'QA Reports',
    description: 'What each build session changed and how it was tested.',
    comesOn: 'Comes on when the first QA report is written.',
    appearsIn: 'Shows as a filter on Specs.',
  },
  insights: {
    label: 'Insights',
    description: 'Charts of how your Specs and verification are progressing.',
    comesOn: 'Comes on when the first acceptance criterion is verified.',
    // spec-664 (ac-13): Insights has its own sidebar item once it is on.
    appearsIn: null,
  },
};
