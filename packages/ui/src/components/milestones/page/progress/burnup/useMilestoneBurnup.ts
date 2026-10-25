// spec-592 t-7 — the In progress view's burn-up read (dec-4; ac-15).
//
// ONE read per milestone read. The page keeps the milestone live over its bus events
// (useMilestoneDetail: the milestone's own stream, and its member Specs' changes on the
// Memex stream, std-8), and each refetch hands the view a new milestone object. That
// object is this hook's `version`, so the burn-up is read again exactly when the rest of
// the page is, with no stream subscription of its own to keep in step.
//
// While a re-read is in flight the last burn-up stays on screen; a failed re-read keeps it
// too (the next event reads it afresh). Only a failure before anything loaded is shown,
// with Try again. A reply that arrives after a newer read started is dropped.
//
// Lives under components/milestones/, never hooks/ (the spec-582 vocabulary guard).

import { useCallback, useEffect, useState } from 'react';
import { fetchMilestoneBurnup, type MilestoneBurnup } from '../../../../../api/milestones';
import { messageOf } from '../../messageOf';

export type MilestoneBurnupState =
  | { status: 'loading' }
  | { status: 'ready'; burnup: MilestoneBurnup }
  | { status: 'error'; message: string };

export interface MilestoneBurnupLoad {
  state: MilestoneBurnupState;
  /** Read it again now (the error state's Try again). */
  retry: () => void;
}

export function useMilestoneBurnup(handle: string, version: unknown): MilestoneBurnupLoad {
  const [state, setState] = useState<MilestoneBurnupState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    fetchMilestoneBurnup(handle)
      .then((burnup) => {
        if (current) setState({ status: 'ready', burnup });
      })
      .catch((err: unknown) => {
        if (!current) return;
        setState((prev) =>
          prev.status === 'ready' ? prev : { status: 'error', message: messageOf(err, 'Something went wrong.') },
        );
      });
    return () => {
      current = false;
    };
  }, [handle, version, attempt]);

  const retry = useCallback(() => {
    setState({ status: 'loading' });
    setAttempt((n) => n + 1);
  }, []);

  return { state, retry };
}
