// spec-630: which optional features a Memex has switched on. The definition is pure so the
// server, the sidebar and the settings page all read one answer.
//
// `memexes.feature_state` NULL means every feature is on: that is every existing Memex.
// A non-null state lists what has come on, so a slug it does not list is off. Specs and
// Standards are always on and are deliberately not features here.

export const MEMEX_FEATURE_SLUGS = [
  'trails',
  'skills',
  'milestones',
  'drift',
  'issues',
  'qa-reports',
  'pulse',
  'insights',
  'scaffold',
] as const;

export type MemexFeatureSlug = (typeof MEMEX_FEATURE_SLUGS)[number];

/** How a feature came on: its content appeared, a first-run milestone, or an admin. */
export type FeatureVia = 'used' | 'unlocked' | 'manual';

export interface MemexFeatureState {
  features: Partial<Record<MemexFeatureSlug, { via: FeatureVia; at: string }>>;
  /** Features an admin switched off. Automatic triggers leave these alone. */
  off?: Partial<Record<MemexFeatureSlug, { at: string }>>;
  firstAgentResultAt?: string;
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
  /** The in-tenant path of its page. */
  path: string;
}

/**
 * Every optional feature. A Record, so a slug added later fails to compile until it
 * states its label, wording and page.
 */
export const MEMEX_FEATURE_DEFINITIONS: Record<MemexFeatureSlug, MemexFeatureDefinition> = {
  trails: {
    label: 'Trails',
    description: 'A map of how your Specs, Standards and decisions connect.',
    comesOn: 'Comes on with the first result from your coding agent.',
    path: '/trails',
  },
  skills: {
    label: 'Skills',
    description: 'Reusable instructions your coding agent can pick up.',
    comesOn: 'Comes on with the first Skill or the first result from your coding agent.',
    path: '/skills',
  },
  milestones: {
    label: 'Milestones',
    description: 'Group the Specs that deliver one outcome and follow their progress.',
    comesOn: null,
    path: '/milestones',
  },
  drift: {
    label: 'Drift',
    description: 'Places where the code and your Standards no longer agree.',
    comesOn: 'Comes on when the first drift item is flagged.',
    path: '/drift',
  },
  issues: {
    label: 'Build Issues',
    description: 'Bugs and to-dos raised against your Specs.',
    comesOn: 'Comes on when the first Issue is raised.',
    path: '/issues',
  },
  'qa-reports': {
    label: 'QA Reports',
    description: 'What each build session changed and how it was tested.',
    comesOn: 'Comes on when the first QA report is written.',
    path: '/qa-reports',
  },
  pulse: {
    label: 'Pulse',
    description: 'A live view of activity in this Memex.',
    comesOn: 'Comes on when the first acceptance criterion is verified.',
    path: '/pulse',
  },
  insights: {
    label: 'Insights',
    description: 'Charts of how your Specs and verification are progressing.',
    comesOn: 'Comes on when the first acceptance criterion is verified.',
    path: '/insights',
  },
  scaffold: {
    label: 'Scaffold',
    description: 'The instructions and prompts Memex gives your coding agent.',
    comesOn: null,
    path: '/scaffold',
  },
};
