// spec-591 t-13 — the Milestones page's Done tab data (dec-10; ac-25): ONE request for
// the Done listing (`fetchMilestoneList('done')`, newest first, bounded by the server),
// which also carries `doneCount` for the tab's "Done · n".
//
// When it refetches. The Done listing changes when a milestone enters Done (Mark done) or
// leaves it (Reopen), and each of those also takes it out of, or puts it back into, the
// Priorities list, which spec-590's useMilestoneList already keeps live over the change
// stream. So this follows that list's MEMBERSHIP (`followKey`, the sorted handles) rather
// than opening a second subscription: a re-rank, a title edit or a document change that
// leaves the set of live milestones alone costs no Done request (std-39). `null` while
// the Priorities list is not ready, so the page's first load is one Priorities request
// and then one Done request, never a Done request repeated as Priorities settles.
//
// Lives under components/milestones/, never hooks/ (the spec-582 vocabulary guard).

import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchMilestoneList, isMilestonesDisabled, type MilestoneListItem } from '../../../api/milestones';

export type DoneMilestonesState =
  | { status: 'loading' }
  | { status: 'ready'; items: MilestoneListItem[]; doneCount: number }
  /** The server says Milestones is off for this Memex (MilestonesDisabledError). */
  | { status: 'off' }
  | { status: 'error'; message: string };

export interface DoneMilestones {
  state: DoneMilestonesState;
  /** Fetch the Done listing again; a reply overtaken by a later request is dropped. */
  reload: () => void;
}

/** The key the Done listing follows: the Priorities list's members, in any order. */
export function membershipKey(items: readonly Pick<MilestoneListItem, 'handle'>[]): string {
  return items
    .map((m) => m.handle)
    .sort()
    .join(' ');
}

export function useDoneMilestones(followKey: string | null): DoneMilestones {
  const [state, setState] = useState<DoneMilestonesState>({ status: 'loading' });
  const latest = useRef(0);

  const reload = useCallback(() => {
    const n = ++latest.current;
    fetchMilestoneList('done')
      .then((list) => {
        if (n === latest.current) setState({ status: 'ready', items: list.items, doneCount: list.doneCount });
      })
      .catch((err: unknown) => {
        if (n !== latest.current) return;
        if (isMilestonesDisabled(err)) setState({ status: 'off' });
        else setState({ status: 'error', message: err instanceof Error ? err.message : 'Could not load the Done milestones.' });
      });
  }, []);

  useEffect(() => {
    if (followKey !== null) reload();
  }, [followKey, reload]);

  return { state, reload };
}
