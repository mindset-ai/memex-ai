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
// spec-599 t-4: the In progress view holds the read (not the chart's panel), because an
// ARCHIVED milestone's Target tile reads the burn-up's `archived.targetText` too (dec-4,
// derived on read, ac-19). `enabled` false reads nothing: the view asks only when the chart
// shows (In progress) or the tile needs it (archived in Sign off, opened at In progress).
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

export function useMilestoneBurnup(handle: string, version: unknown, enabled = true): MilestoneBurnupLoad {
  const [state, setState] = useState<MilestoneBurnupState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled) return;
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
  }, [handle, version, attempt, enabled]);

  const retry = useCallback(() => {
    setState({ status: 'loading' });
    setAttempt((n) => n + 1);
  }, []);

  return { state, retry };
}
