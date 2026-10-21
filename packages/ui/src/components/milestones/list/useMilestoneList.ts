// spec-590 t-15 — the Milestones page's data: ONE list request, kept live by the
// existing change stream (std-8 SSE), never polled and never fetched per row (ac-28,
// std-39 cl-5/cl-6).
//
// It refetches the whole list (one query) when the Memex's stream announces a milestone
// change, or a document change (a member Spec moving phase changes a row's Specs bar and
// its status), or when what changed is unknown (a reconnect). Anything else — comments,
// ACs, tags — leaves the list alone.
//
// Lives under components/milestones/, never hooks/ (the spec-582 vocabulary guard).

import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchMilestones, isMilestonesDisabled, type MilestoneListItem } from '../../../api/milestones';
import { useDocChangeStream, type DocChange } from '../../../hooks/useDocChangeStream';

export type MilestoneListState =
  | { status: 'loading' }
  | { status: 'ready'; items: MilestoneListItem[] }
  /** The server says Milestones is off for this Memex (MilestonesDisabledError). */
  | { status: 'off' }
  | { status: 'error'; message: string };

export interface MilestoneList {
  state: MilestoneListState;
  /** Fetch the list again; a reply overtaken by a later request is dropped. */
  reload: () => void;
  /** Show `items` until the next reply (an optimistic re-rank, or its rollback). */
  replaceItems: (items: MilestoneListItem[]) => void;
}

const LIVE_ENTITIES = new Set(['milestone', 'document']);

function affectsList(changes: DocChange[] | null): boolean {
  return changes === null || changes.some((c) => LIVE_ENTITIES.has(c.entity));
}

export function useMilestoneList(): MilestoneList {
  const [state, setState] = useState<MilestoneListState>({ status: 'loading' });
  const latest = useRef(0);

  const reload = useCallback(() => {
    const n = ++latest.current;
    fetchMilestones()
      .then((items) => {
        if (n === latest.current) setState({ status: 'ready', items });
      })
      .catch((err: unknown) => {
        if (n !== latest.current) return;
        if (isMilestonesDisabled(err)) setState({ status: 'off' });
        else setState({ status: 'error', message: err instanceof Error ? err.message : 'Could not load milestones.' });
      });
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  useDocChangeStream(null, (changes) => {
    if (affectsList(changes)) reload();
  });

  const replaceItems = useCallback((items: MilestoneListItem[]) => {
    // A reply already in flight was read before this order; it must not overwrite it.
    latest.current += 1;
    setState({ status: 'ready', items });
  }, []);

  return { state, reload, replaceItems };
}
