// spec-590 t-16 — one milestone's page data: ONE read (the milestone detail), kept live
// by the milestone's own per-document change stream (std-8 SSE). Never polled.
//
// Any change the milestone's stream announces refetches the detail: the stream already
// carries only this document's events (its sections, ACs, membership, start, rank), so
// there is nothing to filter. A write on the page reloads too, so the writer sees its
// change without waiting for the stream.
//
// States: the server's switched-off refusal becomes 'off' (the page shows the
// switched-off page, std-34); an unknown ms-N, one the caller cannot read (std-7), and an
// ARCHIVED one all read as 'notFound' — the ordinary not-found. The REST read returns
// archived milestones with `archivedAt`, so the page decides that here.
//
// Lives under components/milestones/, never hooks/ (the spec-582 vocabulary guard).

import { useCallback, useEffect, useRef, useState } from 'react';
import { NotFoundError } from '../../../api/errors';
import { fetchMilestone, isMilestonesDisabled, type MilestoneDetail } from '../../../api/milestones';
import { useDocChangeStream } from '../../../hooks/useDocChangeStream';
import { messageOf } from './messageOf';

export type MilestoneDetailState =
  | { status: 'loading' }
  | { status: 'ready'; milestone: MilestoneDetail }
  | { status: 'off' }
  | { status: 'notFound' }
  | { status: 'error'; message: string };

export interface MilestoneDetailLoad {
  state: MilestoneDetailState;
  /** Read the milestone again; a reply overtaken by a later request is dropped. */
  reload: () => void;
}

function toState(milestone: MilestoneDetail): MilestoneDetailState {
  return milestone.archivedAt ? { status: 'notFound' } : { status: 'ready', milestone };
}

function errorState(err: unknown): MilestoneDetailState {
  if (isMilestonesDisabled(err)) return { status: 'off' };
  if (err instanceof NotFoundError) return { status: 'notFound' };
  return { status: 'error', message: messageOf(err, 'Could not load the milestone.') };
}

export function useMilestoneDetail(handle: string | undefined): MilestoneDetailLoad {
  const [state, setState] = useState<MilestoneDetailState>({ status: 'loading' });
  const latest = useRef(0);

  const reload = useCallback(() => {
    const n = ++latest.current;
    if (!handle) {
      setState({ status: 'notFound' });
      return;
    }
    fetchMilestone(handle)
      .then((milestone) => {
        if (n === latest.current) setState(toState(milestone));
      })
      .catch((err: unknown) => {
        if (n === latest.current) setState(errorState(err));
      });
  }, [handle]);

  useEffect(() => {
    setState({ status: 'loading' });
    reload();
  }, [reload]);

  // The milestone's own stream; `undefined` (no subscription) until its id is known —
  // `null` would subscribe to the whole Memex.
  const docId = state.status === 'ready' ? state.milestone.id : undefined;
  useDocChangeStream(docId, () => reload());

  return { state, reload };
}
