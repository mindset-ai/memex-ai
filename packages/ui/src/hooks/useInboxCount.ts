import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { fetchInboxCount, type InboxCount } from '../api/inbox';
import { useDocChangeStream, type DocChange } from './useDocChangeStream';
import { changeAltersDriftCount } from '../utils/driftInboxChanges';

/**
 * The Inbox's counts from the count-only `GET …/inbox/count` (spec-648 dec-2): the
 * viewer's own open items, and (spec-669 dec-8) every open drift item in the Memex.
 *
 * Best-effort (an error reads as "not known", never as a number), tenant-aware (re-fetches
 * on a client-side Memex switch, since the host stays mounted), and live on the SSE bus,
 * refetching only for a change that can move a number. `null` until the first read lands.
 */

/**
 * A change that can move a count: anything that moves the drift count, a drift item
 * being (re)assigned, an issue opening or closing, or a Spec being (un)assigned. Task,
 * test-event and read traffic never refetch.
 */
function changeAltersInboxCount(change: DocChange): boolean {
  switch (change.entity) {
    case 'comment_assignee':
    case 'issue':
    case 'doc_assignee':
      return true;
    default:
      return changeAltersDriftCount(change);
  }
}

export interface InboxCounts {
  counts: InboxCount | null;
  /** The first read has finished, with counts or with a failure (counts null). */
  settled: boolean;
}

export function useInboxCounts(enabled = true): InboxCounts {
  const [state, setState] = useState<InboxCounts>({ counts: null, settled: false });
  const { pathname } = useLocation();
  const reload = useCallback(() => {
    if (!enabled) return;
    fetchInboxCount()
      .then((counts) => setState({ counts, settled: true }))
      .catch(() => setState({ counts: null, settled: true }));
    // `pathname`: a Memex switch is a client-side navigation and must re-read.
  }, [enabled, pathname]);
  useEffect(() => {
    reload();
  }, [reload]);
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  const onChange = useCallback((changes: DocChange[] | null) => {
    if (changes === null || changes.some(changeAltersInboxCount)) reloadRef.current();
  }, []);
  useDocChangeStream(null, onChange);
  return state;
}

/** What the sidebar's Inbox badge shows. */
export interface InboxBadge {
  count: number;
  /** True when the number is the Memex's open drift, not the viewer's own items. */
  quiet: boolean;
}

/**
 * The Inbox nav badge (spec-648 ac-4, spec-669 dec-8): the viewer's own open items; when
 * they have none but drift is open in the Memex, that open total in a quieter style, so
 * the sidebar says something is waiting even though nothing is assigned yet. Zero and
 * zero hides it.
 */
export function inboxBadgeOf(counts: InboxCount | null): InboxBadge {
  if (!counts) return { count: 0, quiet: false };
  if (counts.total > 0) return { count: counts.total, quiet: false };
  return { count: counts.driftOpen ?? 0, quiet: true };
}

export function useInboxCount(enabled = true): InboxBadge {
  return inboxBadgeOf(useInboxCounts(enabled).counts);
}
