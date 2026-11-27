// spec-629: pure predicates over the session's new-experience fields, for route and shell
// decisions that cannot use a hook. spec-649 deleted the HIDDEN_FEATURES hide-list that
// used to live here: per-Memex feature state (components/features) is the only way a
// feature is hidden. Fail-open: a missing session or field reads as an existing user.

import type { SessionPayload } from '../api/client';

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
