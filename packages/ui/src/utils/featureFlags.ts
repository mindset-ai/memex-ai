// spec-146 t-2: the reusable client primitive for the server-driven feature-hide
// list (dec-1 / Option B). `hiddenFeatures` rides on the session payload
// (`HIDDEN_FEATURES` env → /api/auth/me → AuthContext); these predicates answer
// "is feature X hidden?" for the nav filter (t-3) and the route gate (t-4), and
// for the sibling specs (spec-148 hides Pulse; spec-147's pause slug was retired when
// spec-409 removed that pause, and spec-589's pause is not hideable).
//
// Pure + framework-free so it can be unit-tested without React and called from
// non-hook contexts (e.g. App.tsx route registration). Fail-open by design: a
// null session, a missing field (a session cached before this shipped), or an
// unknown slug all mean "not hidden". Never throws.

import type { SessionPayload } from '../api/client';

/** The hidden-feature slugs for this session, or [] when there's no session/field. */
export function getHiddenFeatures(session: SessionPayload | null): string[] {
  return session?.hiddenFeatures ?? [];
}

/** spec-629: true only when the server said so; a session without the field is an existing user. */
export function isNewExperienceSession(session: SessionPayload | null): boolean {
  return session?.newExperience === true;
}

/** spec-629: the screen this session must finish first; verification has its own gate. */
export function needsWorkspaceSetup(session: SessionPayload | null): boolean {
  return session?.workspaceSetup === 'workspace' || session?.workspaceSetup === 'name';
}

/** spec-629: new, returning and invited users are kept out of the featured demo. */
export function hidesFeaturedDemo(session: SessionPayload | null): boolean {
  return session?.featuredDemoHidden === true;
}

/** spec-629: a new or invited user, who works in org Memexes and has no personal one. */
export function hasNoPersonalMemex(session: SessionPayload | null): boolean {
  return hidesFeaturedDemo(session) && !session?.memberships.some((m) => m.kind === 'personal');
}

/** True only when `slug` is in the session's hidden list; false otherwise (fail-open). */
export function isFeatureHidden(session: SessionPayload | null, slug: string): boolean {
  return getHiddenFeatures(session).includes(slug);
}
