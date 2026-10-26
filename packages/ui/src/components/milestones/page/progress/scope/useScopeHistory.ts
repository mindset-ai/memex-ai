// spec-590 t-17 — the Scope changes list's data. The milestone read already carries the
// latest 10 events (dec-9 point 5), so the list starts from those and reads nothing more
// until "Show more", which pages through the history route ten at a time (ac-8). The
// milestone read is kept live by the page (std-8), so new events arrive at the top
// without this hook fetching anything.
//
// THE LIST IS EVERY EVENT DELIVERED, by id: each milestone read's latest 10 and every
// page read, ordered as the server orders history (newest first: createdAt, then id,
// descending). A milestone read only ever names the latest 10, so once newer history
// pushes an event out of that slice it must stay shown from what was delivered before —
// otherwise an event that fell between the latest slice and a page read earlier would
// vanish (t-17 review M1). The freshest copy of an event wins: a later read, and above
// all a reason this list just added (`apply`). Events are never removed from history,
// so later pages only overlap what is shown.
//
// When the server refuses a reason because someone else added one first, `refresh`
// re-reads everything shown in ONE request (page 1, as many as are shown rounded up to
// ten, within MILESTONE_HISTORY_PAGE_SIZE_MAX) and says whether that event came back.
//
// spec-593 (dec-6): the "Needs a reason" filter is a second listing over the same reads.
// Every read (the milestone's latest slice, a page of either listing) refreshes one map of
// the freshest copy of each event; each listing keeps only WHICH events it shows. The
// filtered listing pages through `needsReason=true` from its own page 1, and keeps every
// pending change it has shown — an entry explained here stays put, with focus, until the
// filter is left. When someone else explained a change first, the re-read keeps only what
// still asks.

import { useEffect, useState } from 'react';
import { MILESTONE_HISTORY_PAGE_SIZE_MAX } from '@memex/shared';
import {
  fetchMilestoneHistory,
  type MilestoneDetail,
  type MilestoneHistoryEvent,
  type MilestoneHistoryPage,
} from '../../../../../api/milestones';
import { messageOf } from '../../messageOf';

const HISTORY_PAGE = 10;

/** Which listing the Scope changes list shows: the whole history, or what needs a reason. */
export type ScopeFilter = 'all' | 'pending';

export interface ScopeHistory {
  events: MilestoneHistoryEvent[];
  filter: ScopeFilter;
  /** Show this listing; 'pending' always reads its first page afresh. */
  setFilter: (filter: ScopeFilter) => void;
  hasMore: boolean;
  loading: boolean;
  error: string | null;
  showMore: () => Promise<void>;
  /** Show this event as given (a reason was just added to it). */
  apply: (event: MilestoneHistoryEvent) => void;
  /** Re-read what is shown; resolves to that event as re-read, or null when it did not come back. */
  refresh: (eventId: string) => Promise<MilestoneHistoryEvent | null>;
}

type Delivered = ReadonlyMap<string, MilestoneHistoryEvent>;
type Ids = ReadonlySet<string>;

function withEvents(into: Delivered, events: readonly MilestoneHistoryEvent[]): Delivered {
  return new Map([...into, ...events.map((e) => [e.id, e] as const)]);
}

function withIds(into: Ids, events: readonly MilestoneHistoryEvent[]): Ids {
  return new Set([...into, ...events.map((e) => e.id)]);
}

const pendingOf = (events: readonly MilestoneHistoryEvent[]) => events.filter((e) => e.pending);

/** The server's history order: newest first, ties by id, descending. */
function newestFirst(a: MilestoneHistoryEvent, b: MilestoneHistoryEvent): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/** How far a listing has been read through the history route. */
interface Paging {
  pages: number;
  hasMore: boolean;
}

const UNREAD: Paging = { pages: 0, hasMore: false };

export function useScopeHistory(milestone: MilestoneDetail): ScopeHistory {
  const latest = milestone.history.events;
  const [delivered, setDelivered] = useState<Delivered>(() => withEvents(new Map(), latest));
  const [allIds, setAllIds] = useState<Ids>(() => withIds(new Set(), latest));
  const [pendingIds, setPendingIds] = useState<Ids>(() => withIds(new Set(), pendingOf(latest)));
  const [given, setGiven] = useState<Delivered>(new Map());
  const [filter, setFilterState] = useState<ScopeFilter>('all');
  const [allPaging, setAllPaging] = useState<Paging>(UNREAD);
  const [pendingPaging, setPendingPaging] = useState<Paging>(UNREAD);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Keep every milestone read's latest slice, so nothing it once named drops out; a change
  // it names as pending joins the filtered listing too.
  useEffect(() => {
    setDelivered((d) => withEvents(d, latest));
    setAllIds((ids) => withIds(ids, latest));
    setPendingIds((ids) => withIds(ids, pendingOf(latest)));
  }, [latest]);

  // Reads are merged in the order they arrive (the effect above, `read`), so `delivered`
  // holds each event's freshest copy; this render's slice only fills in what the effect
  // has not merged yet. A reason added here wins over any read.
  const unseen = latest.filter((e) => !delivered.has(e.id));
  const freshest = withEvents(withEvents(delivered, unseen), [...given.values()]);
  const shownIds =
    filter === 'all'
      ? withIds(withIds(allIds, latest), [...given.values()])
      : withIds(pendingIds, pendingOf(unseen));
  const events = [...freshest.values()].filter((e) => shownIds.has(e.id)).sort(newestFirst);

  const read = async (paging: { page: number; pageSize: number }, listing: ScopeFilter) => {
    setLoading(true);
    setError(null);
    try {
      const out = await fetchMilestoneHistory(
        milestone.handle,
        listing === 'pending' ? { ...paging, needsReason: true } : paging,
      );
      setDelivered((d) => withEvents(d, out.events));
      return out;
    } catch (err) {
      setError(messageOf(err, 'Could not load more history.'));
      return null;
    } finally {
      setLoading(false);
    }
  };

  /** Show a page's events in its listing, and remember how far that listing has been read. */
  const shown = (listing: ScopeFilter, out: MilestoneHistoryPage, pages: number) => {
    const paging = { pages, hasMore: out.hasMore };
    if (listing === 'all') {
      setAllIds((ids) => withIds(ids, out.events));
      setAllPaging(paging);
    } else {
      setPendingIds((ids) => withIds(ids, out.events));
      setPendingPaging(paging);
    }
  };

  const setFilter = (next: ScopeFilter) => {
    setFilterState(next);
    if (next === 'all') return;
    // The filtered listing starts afresh from what is pending now.
    setPendingIds(withIds(new Set(), pendingOf(latest)));
    setPendingPaging(UNREAD);
    void read({ page: 1, pageSize: HISTORY_PAGE }, 'pending').then((out) => {
      if (out) shown('pending', out, 1);
    });
  };

  const showMore = async () => {
    const listing = filter;
    if (listing === 'all') {
      // The full history's first page is the milestone read's latest slice.
      const out = await read({ page: allPaging.pages + 2, pageSize: HISTORY_PAGE }, 'all');
      if (out) shown('all', out, allPaging.pages + 1);
      return;
    }
    const out = await read({ page: pendingPaging.pages + 1, pageSize: HISTORY_PAGE }, 'pending');
    if (out) shown('pending', out, pendingPaging.pages + 1);
  };

  const refresh = async (eventId: string) => {
    const listing = filter;
    const size = Math.ceil(Math.max(events.length, 1) / HISTORY_PAGE) * HISTORY_PAGE;
    const out = await read({ page: 1, pageSize: Math.min(size, MILESTONE_HISTORY_PAGE_SIZE_MAX) }, listing);
    if (out && listing === 'all') setAllIds((ids) => withIds(ids, out.events));
    if (out && listing === 'pending') {
      // What someone else explained no longer asks: keep only what still does, and what was
      // explained here.
      setPendingIds(withIds(withIds(new Set(), out.events), [...given.values()]));
      setPendingPaging({ pages: size / HISTORY_PAGE, hasMore: out.hasMore });
    }
    return out?.events.find((e) => e.id === eventId) ?? null;
  };

  const apply = (event: MilestoneHistoryEvent) => setGiven((m) => withEvents(m, [event]));

  const allHasMore = allPaging.pages === 0 ? milestone.history.remaining > 0 : allPaging.hasMore;
  return {
    events,
    filter,
    setFilter,
    hasMore: filter === 'all' ? allHasMore : pendingPaging.hasMore,
    loading,
    error,
    showMore,
    apply,
    refresh,
  };
}
