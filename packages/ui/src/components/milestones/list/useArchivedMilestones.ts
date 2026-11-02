// spec-599 t-4 — the Milestones page's Archived tab data (dec-4; ac-9): ONE request for the
// archived listing, `fetchArchivedMilestones()`, newest first, as the server sends it.
//
// When it fetches (std-39), as useDoneMilestones does: only while the Archived tab is open,
// when it is first opened (or the page opens on it), then over the existing change stream
// (std-8) on a reconnect or on any milestone change (an archive, a restore, a rename). While
// the tab is closed it fetches nothing: a relevant change only marks the listing stale, and
// the next open reads it again. `refresh()` is the page's own act (a row archived or
// restored here): read now when open, else mark stale, so the echo is not relied on.
//
// The tab's count is this listing's length, so "Archived · n" shows once the tab has been
// opened. The Priorities reply carries no archived count (unlike doneCount), and reading the
// whole archived listing on every page load to count it would grow with the archive.
//
// Lives under components/milestones/, never hooks/ (the spec-582 vocabulary guard).

import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchArchivedMilestones, isMilestonesDisabled, type ArchivedMilestoneItem } from '../../../api/milestones';
import { useDocChangeStream, type DocChange } from '../../../hooks/useDocChangeStream';

export type ArchivedMilestonesState =
  /** Not fetched yet: the Archived tab has not been opened. */
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; items: ArchivedMilestoneItem[] }
  /** The server says Milestones is off for this Memex (MilestonesDisabledError). */
  | { status: 'off' }
  | { status: 'error'; message: string };

export interface ArchivedMilestones {
  state: ArchivedMilestonesState;
  /** Fetch the listing again (Try again); a reply overtaken by a later request is dropped. */
  reload: () => void;
  /** Something here archived or restored a milestone: read now if open, else on the next open. */
  refresh: () => void;
}

const affectsArchived = (changes: DocChange[] | null) =>
  changes === null || changes.some((c) => c.entity === 'milestone');

/** `open`: the Archived tab is the selected tab. */
export function useArchivedMilestones(open: boolean): ArchivedMilestones {
  const [state, setState] = useState<ArchivedMilestonesState>({ status: 'idle' });
  const latest = useRef(0);
  const stale = useRef(true);
  const isOpen = useRef(open);
  useEffect(() => {
    isOpen.current = open;
  }, [open]);

  const reload = useCallback(() => {
    stale.current = false;
    const n = ++latest.current;
    setState((prev) => (prev.status === 'ready' ? prev : { status: 'loading' }));
    fetchArchivedMilestones()
      .then((items) => {
        if (n === latest.current) setState({ status: 'ready', items });
      })
      .catch((err: unknown) => {
        if (n !== latest.current) return;
        if (isMilestonesDisabled(err)) setState({ status: 'off' });
        else
          setState({
            status: 'error',
            message: err instanceof Error ? err.message : 'Could not load the archived milestones.',
          });
      });
  }, []);

  const refresh = useCallback(() => {
    if (isOpen.current) reload();
    else stale.current = true;
  }, [reload]);

  useEffect(() => {
    if (open && stale.current) reload();
  }, [open, reload]);

  useDocChangeStream(null, (changes) => {
    if (affectsArchived(changes)) refresh();
  });

  return { state, reload, refresh };
}
