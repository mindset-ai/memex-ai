import { fetchInboxCount } from '../api/inbox';
import type { DocChange } from './useDocChangeStream';
import { changeAltersDriftCount } from '../utils/driftInboxChanges';
import { useBadgeCount } from './useBadgeCount';

/**
 * The Inbox nav badge (spec-648 dec-2, ac-4): how many open items are the viewer's —
 * open drift assigned to them plus open issues on Specs assigned to them — from the
 * count-only `GET …/inbox/count`. Zero hides the badge.
 *
 * Thin wrapper over the shared {@link useBadgeCount}: best-effort (errors give 0),
 * tenant-aware (re-fetches on a client-side Memex switch), and live on the SSE bus,
 * refetching only for a change that can move the number.
 */
const fetchTotal = () => fetchInboxCount().then((c) => c.total);

/**
 * A change that can move the viewer's count: anything that moves the drift count, a
 * drift item being (re)assigned, an issue opening or closing, or a Spec being
 * (un)assigned. Task, test-event and read traffic never refetch.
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

export function useInboxCount(enabled = true): number {
  return useBadgeCount(fetchTotal, enabled, changeAltersInboxCount);
}
