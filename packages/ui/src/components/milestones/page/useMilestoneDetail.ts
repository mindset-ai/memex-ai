// spec-590 t-16 — one milestone's page data: ONE read (the milestone detail), kept live
// by the change streams (std-8 SSE). Never polled.
//
// WHAT REFETCHES. Any change on the milestone's own per-document stream (its sections,
// ACs, membership, start, rank), and a reconnect. On the Memex-wide stream, a change to
// a document that is one of the milestone's Specs (a phase move changes the warning, the
// groups and the Start box), throttled to about once a second as the Milestones page
// does. Everything else on the Memex stream leaves the page alone.
//
// ONE FETCH PER BURST. Every request to reload goes through one coalescing timer: a
// write's own reload and the stream's echo of that write land within the window and
// make one fetch. A reload requested while a fetch is in flight runs after it.
//
// HOLD. `hold()` pauses live refetches (a drag in progress must not be overwritten by a
// read taken mid-write) and returns its release; a release catches up once if anything
// was missed. Same contract as the Milestones page's list (t-15).
//
// STATES. The server's switched-off refusal becomes 'off' (the switched-off page,
// std-34); an unknown ms-N, one the caller cannot read (std-7), and an ARCHIVED one all
// read as 'notFound', the ordinary not-found. A failure on the FIRST load is the error
// screen; a failed background refetch keeps the milestone on screen, with what was typed,
// and reports `refreshError` for a non-blocking note.
//
// Lives under components/milestones/, never hooks/ (the spec-582 vocabulary guard).

import { useCallback, useEffect, useRef, useState } from 'react';
import { NotFoundError } from '../../../api/errors';
import { fetchMilestone, isMilestonesDisabled, type MilestoneDetail } from '../../../api/milestones';
import { useDocChangeStream, type DocChange } from '../../../hooks/useDocChangeStream';
import { messageOf } from './messageOf';

export type MilestoneDetailState =
  | { status: 'loading' }
  | { status: 'ready'; milestone: MilestoneDetail; refreshError: string | null }
  | { status: 'off' }
  | { status: 'notFound' }
  | { status: 'error'; message: string };

export interface MilestoneDetailLoad {
  state: MilestoneDetailState;
  /** Read the milestone again, coalesced with any reload already asked for. */
  reload: () => void;
  /** Pause live refetches until the returned release is called. */
  hold: () => () => void;
}

/** The window in which reload requests (a write, its stream echo) make one fetch. */
export const RELOAD_COALESCE_MS = 300;
/** The most often a member Spec's change on the Memex stream refetches. */
export const MEMBER_REFETCH_MS = 1000;

function settledState(milestone: MilestoneDetail): MilestoneDetailState {
  return milestone.archivedAt ? { status: 'notFound' } : { status: 'ready', milestone, refreshError: null };
}

function failedState(err: unknown, previous: MilestoneDetailState): MilestoneDetailState {
  if (isMilestonesDisabled(err)) return { status: 'off' };
  if (err instanceof NotFoundError) return { status: 'notFound' };
  const message = messageOf(err, 'Could not load the milestone.');
  return previous.status === 'ready' ? { ...previous, refreshError: message } : { status: 'error', message };
}

function touchesMember(changes: DocChange[] | null, memberIds: ReadonlySet<string>): boolean {
  if (changes === null) return true;
  return changes.some((c) => c.entity === 'document' && c.docId !== undefined && memberIds.has(c.docId));
}

export function useMilestoneDetail(handle: string | undefined): MilestoneDetailLoad {
  const [state, setState] = useState<MilestoneDetailState>({ status: 'loading' });
  const latest = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlight = useRef(false);
  const queued = useRef(false);
  const holds = useRef(0);
  const missed = useRef(false);
  const lastLoadAt = useRef(0);

  const fetchNow = useCallback(() => {
    timer.current = null;
    if (holds.current > 0) {
      missed.current = true;
      return;
    }
    if (inFlight.current) {
      queued.current = true;
      return;
    }
    const n = ++latest.current;
    if (!handle) {
      setState({ status: 'notFound' });
      return;
    }
    inFlight.current = true;
    lastLoadAt.current = Date.now();
    const settle = (next: (prev: MilestoneDetailState) => MilestoneDetailState) => {
      inFlight.current = false;
      if (n === latest.current) setState(next);
      if (queued.current) {
        queued.current = false;
        fetchNow();
      }
    };
    fetchMilestone(handle)
      .then((milestone) => settle(() => settledState(milestone)))
      .catch((err: unknown) => settle((prev) => failedState(err, prev)));
  }, [handle]);

  const request = useCallback(
    (delay: number) => {
      if (timer.current) return;
      timer.current = setTimeout(fetchNow, delay);
    },
    [fetchNow],
  );

  const reload = useCallback(() => request(RELOAD_COALESCE_MS), [request]);

  useEffect(() => {
    setState({ status: 'loading' });
    fetchNow();
    return () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [fetchNow]);

  const ready = state.status === 'ready' ? state.milestone : null;

  // The milestone's own stream; `undefined` (no subscription) until its id is known —
  // `null` would subscribe to the whole Memex.
  useDocChangeStream(ready?.id, () => reload());

  // The Memex stream, for the milestone's member Specs only.
  const memberIds = useRef<ReadonlySet<string>>(new Set());
  memberIds.current = new Set(ready?.specs.map((s) => s.id) ?? []);
  useDocChangeStream(ready ? null : undefined, (changes) => {
    if (!touchesMember(changes, memberIds.current)) return;
    const wait = Math.max(RELOAD_COALESCE_MS, lastLoadAt.current + MEMBER_REFETCH_MS - Date.now());
    request(wait);
  });

  const hold = useCallback(() => {
    holds.current += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      holds.current -= 1;
      if (holds.current === 0 && missed.current) {
        missed.current = false;
        request(0);
      }
    };
  }, [request]);

  return { state, reload, hold };
}
