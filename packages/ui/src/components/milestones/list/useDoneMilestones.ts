// spec-591 t-13 — the Milestones page's Done tab data (dec-10; ac-25): ONE request for
// the Done listing, `fetchMilestoneList('done')`, newest first. The listing is not
// bounded: every Done milestone comes back. That is accepted for now because a Memex has
// few Done milestones; a bound (or paging) is a later Spec's call if that stops holding.
// The tab's "Done · n" does not come from here: the Priorities reply already counts them
// (useMilestoneList's `doneCount`), so the page costs one request until Done is opened.
//
// When it fetches (std-39). Only while the Done tab is open: when it is first opened (or
// the page opens on it), and then over the existing change stream (std-8) on a reconnect
// (`null`, what changed is unknown) or on any milestone change — a Mark done, a reopen,
// a title edit. While the tab is closed it fetches nothing: a relevant change only marks
// the listing stale, and the next open fetches it again.
//
// Lives under components/milestones/, never hooks/ (the spec-582 vocabulary guard).

import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchMilestoneList, isMilestonesDisabled, type MilestoneListItem } from '../../../api/milestones';
import { useDocChangeStream, type DocChange } from '../../../hooks/useDocChangeStream';

export type DoneMilestonesState =
  /** Not fetched yet: the Done tab has not been opened. */
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; items: MilestoneListItem[] }
  /** The server says Milestones is off for this Memex (MilestonesDisabledError). */
  | { status: 'off' }
  | { status: 'error'; message: string };

export interface DoneMilestones {
  state: DoneMilestonesState;
  /** Fetch the Done listing again; a reply overtaken by a later request is dropped. */
  reload: () => void;
  /**
   * spec-599 t-4: the page itself archived or restored a milestone: read now if the Done tab
   * is open, else on its next open, without waiting for the bus's echo.
   */
  refresh: () => void;
}

/** A reconnect (unknown change) or any milestone change can change the Done listing. */
const affectsDone = (changes: DocChange[] | null) =>
  changes === null || changes.some((c) => c.entity === 'milestone');

/** `open`: the Done tab is the selected tab. */
export function useDoneMilestones(open: boolean): DoneMilestones {
  const [state, setState] = useState<DoneMilestonesState>({ status: 'idle' });
  const latest = useRef(0);
  // True until the first fetch, and again after a relevant change while the tab was closed.
  const stale = useRef(true);
  const isOpen = useRef(open);
  useEffect(() => {
    isOpen.current = open;
  }, [open]);

  const reload = useCallback(() => {
    stale.current = false;
    const n = ++latest.current;
    // A refetch keeps the rows on screen; only a first load (or a retry) shows "Loading".
    setState((prev) => (prev.status === 'ready' ? prev : { status: 'loading' }));
    fetchMilestoneList('done')
      .then((list) => {
        if (n === latest.current) setState({ status: 'ready', items: list.items });
      })
      .catch((err: unknown) => {
        if (n !== latest.current) return;
        if (isMilestonesDisabled(err)) setState({ status: 'off' });
        else setState({ status: 'error', message: err instanceof Error ? err.message : 'Could not load the Done milestones.' });
      });
  }, []);

  useEffect(() => {
    if (open && stale.current) reload();
  }, [open, reload]);

  const refresh = useCallback(() => {
    if (isOpen.current) reload();
    else stale.current = true;
  }, [reload]);

  useDocChangeStream(null, (changes) => {
    if (affectsDone(changes)) refresh();
  });

  return { state, reload, refresh };
}
