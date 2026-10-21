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

import { useEffect, useState } from 'react';
import { MILESTONE_HISTORY_PAGE_SIZE_MAX } from '@memex/shared';
import {
  fetchMilestoneHistory,
  type MilestoneDetail,
  type MilestoneHistoryEvent,
} from '../../../../../api/milestones';
import { messageOf } from '../../messageOf';

const HISTORY_PAGE = 10;

export interface ScopeHistory {
  events: MilestoneHistoryEvent[];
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

function withEvents(into: Delivered, events: readonly MilestoneHistoryEvent[]): Delivered {
  return new Map([...into, ...events.map((e) => [e.id, e] as const)]);
}

/** The server's history order: newest first, ties by id, descending. */
function newestFirst(a: MilestoneHistoryEvent, b: MilestoneHistoryEvent): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

export function useScopeHistory(milestone: MilestoneDetail): ScopeHistory {
  const latest = milestone.history.events;
  const [delivered, setDelivered] = useState<Delivered>(() => withEvents(new Map(), latest));
  const [given, setGiven] = useState<Delivered>(new Map());
  const [pages, setPages] = useState(0);
  const [pageHasMore, setPageHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Keep every milestone read's latest slice, so nothing it once named drops out.
  useEffect(() => {
    setDelivered((d) => withEvents(d, latest));
  }, [latest]);

  // Reads are merged in the order they arrive (the effect above, `read`), so `delivered`
  // holds each event's freshest copy; this render's slice only fills in what the effect
  // has not merged yet. A reason added here wins over any read.
  const unseen = latest.filter((e) => !delivered.has(e.id));
  const events = [...withEvents(withEvents(delivered, unseen), [...given.values()]).values()].sort(newestFirst);

  const read = async (paging: { page: number; pageSize: number }) => {
    setLoading(true);
    setError(null);
    try {
      const out = await fetchMilestoneHistory(milestone.handle, paging);
      setDelivered((d) => withEvents(d, out.events));
      return out;
    } catch (err) {
      setError(messageOf(err, 'Could not load more history.'));
      return null;
    } finally {
      setLoading(false);
    }
  };

  const showMore = async () => {
    const out = await read({ page: pages + 2, pageSize: HISTORY_PAGE });
    if (!out) return;
    setPages((p) => p + 1);
    setPageHasMore(out.hasMore);
  };

  const refresh = async (eventId: string) => {
    const shown = Math.ceil(Math.max(events.length, 1) / HISTORY_PAGE) * HISTORY_PAGE;
    const out = await read({ page: 1, pageSize: Math.min(shown, MILESTONE_HISTORY_PAGE_SIZE_MAX) });
    return out?.events.find((e) => e.id === eventId) ?? null;
  };

  const apply = (event: MilestoneHistoryEvent) => setGiven((m) => withEvents(m, [event]));

  return {
    events,
    hasMore: pages === 0 ? milestone.history.remaining > 0 : pageHasMore,
    loading,
    error,
    showMore,
    apply,
    refresh,
  };
}
