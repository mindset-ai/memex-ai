// spec-590 t-17 — the Scope changes list's data. The milestone read already carries the
// latest 10 events (dec-9 point 5), so the list starts from those and reads nothing more
// until "Show more", which pages through the history route ten at a time (ac-8). The
// milestone read is kept live by the page (std-8), so new events arrive at the top
// without this hook fetching anything.
//
// Newer events push older ones down a page while the list is open, so a later page can
// repeat an event already shown; each event is shown once, by id. Events are never
// removed, so a page can only overlap what is shown, never skip past it.
//
// A reason added from this list replaces its event here at once (`apply`). When the
// server refuses because someone else added one first, `refresh` re-reads the pages
// already shown in ONE request (they stay a multiple of ten, under the route's cap of 50;
// beyond it the list falls back to the latest 10).

import { useState } from 'react';
import {
  fetchMilestoneHistory,
  type MilestoneDetail,
  type MilestoneHistoryEvent,
} from '../../../../../api/milestones';
import { messageOf } from '../../messageOf';

const HISTORY_PAGE = 10;
/** The route's largest page (MILESTONE_HISTORY_PAGE_SIZE_MAX, services/milestones/reads.ts). */
const HISTORY_PAGE_MAX = 50;

export interface ScopeHistory {
  events: MilestoneHistoryEvent[];
  hasMore: boolean;
  loading: boolean;
  error: string | null;
  showMore: () => Promise<void>;
  /** Show this event as given (a reason was just added to it). */
  apply: (event: MilestoneHistoryEvent) => void;
  /** Re-read the pages already shown. */
  refresh: () => Promise<void>;
}

interface Loaded {
  /** Events read past the milestone's latest 10. */
  events: MilestoneHistoryEvent[];
  /** How many pages of ten past the first have been read. */
  pages: number;
  hasMore: boolean;
}

const NONE: Loaded = { events: [], pages: 0, hasMore: false };

function merge(
  latest: readonly MilestoneHistoryEvent[],
  more: readonly MilestoneHistoryEvent[],
  given: ReadonlyMap<string, MilestoneHistoryEvent>,
): MilestoneHistoryEvent[] {
  const seen = new Set<string>();
  return [...latest, ...more].flatMap((e) => {
    if (seen.has(e.id)) return [];
    seen.add(e.id);
    return [given.get(e.id) ?? e];
  });
}

export function useScopeHistory(milestone: MilestoneDetail): ScopeHistory {
  const [loaded, setLoaded] = useState<Loaded>(NONE);
  const [given, setGiven] = useState<ReadonlyMap<string, MilestoneHistoryEvent>>(new Map());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const read = async (paging: { page: number; pageSize: number }, next: (events: MilestoneHistoryEvent[], hasMore: boolean) => Loaded) => {
    setLoading(true);
    setError(null);
    try {
      const out = await fetchMilestoneHistory(milestone.handle, paging);
      setLoaded(next(out.events, out.hasMore));
    } catch (err) {
      setError(messageOf(err, 'Could not load more history.'));
    } finally {
      setLoading(false);
    }
  };

  const showMore = () =>
    read({ page: loaded.pages + 2, pageSize: HISTORY_PAGE }, (events, hasMore) => ({
      events: [...loaded.events, ...events],
      pages: loaded.pages + 1,
      hasMore,
    }));

  const refresh = async () => {
    if (loaded.pages === 0) return;
    const shown = (loaded.pages + 1) * HISTORY_PAGE;
    if (shown > HISTORY_PAGE_MAX) {
      setLoaded(NONE);
      return;
    }
    await read({ page: 1, pageSize: shown }, (events, hasMore) => ({ events, pages: loaded.pages, hasMore }));
  };

  const apply = (event: MilestoneHistoryEvent) => setGiven((m) => new Map([...m, [event.id, event]]));

  return {
    events: merge(milestone.history.events, loaded.events, given),
    hasMore: loaded.pages === 0 ? milestone.history.remaining > 0 : loaded.hasMore,
    loading,
    error,
    showMore,
    apply,
    refresh,
  };
}
