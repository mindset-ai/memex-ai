import { fetchDriftInboxCount } from '../api/client';
import { changeAltersDriftCount } from '../utils/driftInboxChanges';
import { useBadgeCount } from './useBadgeCount';

/**
 * Open drift-inbox item count for the nav badge (b-63, spec-605 dec-2).
 *
 * Reads the count-only route (`GET …/drift/count`): one aggregate on the server, so
 * the badge shows the true number, above one page of 50 included, and a refresh never
 * fetches inbox rows. Thin wrapper over the shared {@link useBadgeCount}: best-effort
 * (errors give 0), tenant-aware (re-fetches on a client-side Memex switch), and live
 * on the SSE bus for the changes that can move the count. Pass `enabled = false` (e.g. on doc pages where the sidebar is
 * hidden) to skip the fetch entirely.
 *
 * The thunk is module-level, so the reference handed to the hook is stable across
 * renders.
 */
const fetchOpenCount = () => fetchDriftInboxCount();

export function useDriftInboxCount(enabled = true): number {
  return useBadgeCount(fetchOpenCount, enabled, changeAltersDriftCount);
}
