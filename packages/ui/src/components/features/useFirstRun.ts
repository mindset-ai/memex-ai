// spec-631: where the current person stands in the new experience's first run in this Memex.
//
//   pending   - the Memex's state is still loading, so first-run surfaces wait.
//   active    - their agent has not produced a first result yet.
//   completed - it has.
//
// All three are false for everyone outside the new experience, and for a Memex with no
// feature state, so nothing changes for them and nothing waits on the read.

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
