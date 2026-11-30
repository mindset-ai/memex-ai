// spec-631: where the current person stands in the new experience's first run in this Memex.
//
//   pending   - the Memex's state is still loading, so first-run surfaces wait.
//   active    - their agent has not produced a first result yet.
//   completed - it has.
//
// All three are false for everyone outside the new experience, and for a Memex with no
// feature state, so nothing changes for them and nothing waits on the read.

import { useAuth } from '../AuthContext';
import { useMemexFeatures } from './MemexFeatures';

export interface FirstRun {
  pending: boolean;
  active: boolean;
  completed: boolean;
}

export function useFirstRun(): FirstRun {
  const { status, state, inNewExperience } = useMemexFeatures();
  const hasState = inNewExperience && status === 'ready' && !!state;
  return {
    pending: inNewExperience && status === 'loading',
    active: hasState && !state.firstAgentResultAt,
    completed: hasState && !!state.firstAgentResultAt,
  };
}

/**
 * spec-634: which Getting Started page this person has in this Memex, or null for none.
 *
 *   full    - new and returning users, before and after the first result, until they hide it.
 *   invited - invited users whose agent has not yet made an MCP tool call: connect, then a
 *             prompt. The server stops sending `connect` once that call is seen, so it
 *             goes away on their next session read.
 *
 * The server decides it per person (`session.gettingStarted`), so hiding it on one device
 * hides it on every device, and a teammate's never changes. A session cached before this
 * shipped has no field; a new-experience person then keeps Getting Started, as before.
 */
export type GettingStartedVariant = 'full' | 'invited';

export function useGettingStarted(): GettingStartedVariant | null {
  const { session } = useAuth();
  const { namespace, memex } = useMemexFeatures();
  const firstRun = useFirstRun();
  const given = session?.gettingStarted;
  if (given === 'connect') {
    // Only in a Memex they belong to, never one they are visiting.
    const member = session?.memberships?.some(
      (m) => m.slug === namespace && m.memexSlug === memex && m.source !== 'visited' && m.source !== 'featured',
    );
    return member ? 'invited' : null;
  }
  if (given === 'full' || (given === undefined && session?.newExperience === true)) {
    return firstRun.active || firstRun.completed ? 'full' : null;
  }
  return null;
}
