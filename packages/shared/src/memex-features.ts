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
