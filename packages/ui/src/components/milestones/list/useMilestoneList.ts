// spec-590 t-15 — the Milestones page's data: ONE list request, kept live by the
// existing change stream (std-8 SSE), never polled and never fetched per row (ac-28,
// std-39 cl-5/cl-6).
//
// It refetches the whole list (one query) when the Memex's stream announces a milestone
// change (created, updated, ranked, started, archived, spec_joined, spec_left), or when
// what changed is unknown (a reconnect). A document change (a member Spec moving phase
// changes a row's Specs bar and its status) also refetches, but at most about once a
// second: a busy Memex edits documents all the time, and the list only has to catch up.
// Anything else — comments, ACs, tags — leaves the list alone.
//
// While a re-rank is in flight the page holds live refetches (`hold`): a list read
// mid-write could put the old order back over the optimistic one. Nothing is lost — the
// re-rank reads the list when it settles, and a release catches up on anything missed.
//
// spec-591 t-13: the one request is `fetchMilestoneList()` (Priorities: every live
// milestone not Done), whose reply also carries `doneCount`, so the page's "Done · n" tab
// costs no request of its own (std-39).
//
// Lives under components/milestones/, never hooks/ (the spec-582 vocabulary guard).

import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchMilestoneList, isMilestonesDisabled, type MilestoneListItem } from '../../../api/milestones';
import { useDocChangeStream, type DocChange } from '../../../hooks/useDocChangeStream';

export type MilestoneListState =
  | { status: 'loading' }
  /** `doneCount`: the Done milestones the same reply counted (spec-591 dec-10), for the Done tab. */
  | { status: 'ready'; items: MilestoneListItem[]; doneCount: number; archivedCount: number }
  /** The server says Milestones is off for this Memex (MilestonesDisabledError). */
  | { status: 'off' }
  | { status: 'error'; message: string };

export interface MilestoneList {
  state: MilestoneListState;
  /** Fetch the list again; a reply overtaken by a later request is dropped. */
  reload: () => void;
  /** Show `items` until the next reply (an optimistic re-rank, or its rollback). */
  replaceItems: (items: MilestoneListItem[]) => void;
  /** Hold live refetches until the returned release is called. */
  hold: () => () => void;
}

/** The most often document changes refetch the list. */
const DOCUMENT_REFETCH_MS = 1000;

type Need = 'now' | 'throttled' | 'none';

function needFor(changes: DocChange[] | null): Need {
  if (changes === null || changes.some((c) => c.entity === 'milestone')) return 'now';
  return changes.some((c) => c.entity === 'document') ? 'throttled' : 'none';
}

export function useMilestoneList(): MilestoneList {
  const [state, setState] = useState<MilestoneListState>({ status: 'loading' });
  const latest = useRef(0);
  const lastLoadAt = useRef(0);
  const throttle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const holds = useRef(0);
  const missed = useRef(false);

  const reload = useCallback(() => {
    if (throttle.current) clearTimeout(throttle.current);
    throttle.current = null;
    missed.current = false;
    lastLoadAt.current = Date.now();
    const n = ++latest.current;
    fetchMilestoneList()
      .then((list) => {
        if (n === latest.current) {
          setState({ status: 'ready', items: list.items, doneCount: list.doneCount, archivedCount: list.archivedCount });
        }
      })
      .catch((err: unknown) => {
        if (n !== latest.current) return;
        if (isMilestonesDisabled(err)) setState({ status: 'off' });
        else setState({ status: 'error', message: err instanceof Error ? err.message : 'Could not load milestones.' });
      });
  }, []);

  useEffect(() => {
    reload();
    return () => {
      if (throttle.current) clearTimeout(throttle.current);
    };
  }, [reload]);

  useDocChangeStream(null, (changes) => {
    const need = needFor(changes);
    if (need === 'none') return;
    if (holds.current > 0) {
      missed.current = true;
    } else if (need === 'now') {
      reload();
    } else if (!throttle.current) {
      const wait = Math.max(0, lastLoadAt.current + DOCUMENT_REFETCH_MS - Date.now());
      throttle.current = setTimeout(reload, wait);
    }
  });

  const replaceItems = useCallback((items: MilestoneListItem[]) => {
    // A reply already in flight was read before this order; it must not overwrite it.
    latest.current += 1;
    setState((prev) => ({
      status: 'ready',
      items,
      doneCount: prev.status === 'ready' ? prev.doneCount : 0,
      archivedCount: prev.status === 'ready' ? prev.archivedCount : 0,
    }));
  }, []);

  const hold = useCallback(() => {
    holds.current += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      holds.current -= 1;
      if (holds.current === 0 && missed.current) reload();
    };
  }, [reload]);

  return { state, reload, replaceItems, hold };
}
