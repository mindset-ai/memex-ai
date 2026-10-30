import { useCallback, useEffect, useRef } from 'react';
import { useDocChangeStream, type DocChange } from './useDocChangeStream';

// spec-610 dec-1 — how a Memex-wide list page reacts to CI test traffic.
//
// Every accepted test emission goes through mutate() (spec-156 ac-16) and reaches every
// open list page on the Memex-wide stream. useDocChangeStream's 200 ms trailing debounce
// restarts on each event, so during a CI burst a page never refetched, then every open
// tab rebuilt at once as the burst tapered — the board-read herds behind the prod p95 of
// 2.5–5.3 s on 2026-10-29 (spec-610 s-6). Two shapes, by whether the page can render
// what a test event changes:
//
//   useListChangeStream   — a page that shows no AC health ignores a batch made ONLY of
//                           test events (the pattern spec-605 t-8 applied to the Drift
//                           page, which keeps its own finer classifier).
//   useBoardChangeStream  — the Specs board renders AC health, so test events matter to
//                           it: they refetch at most once per 30 s window (trailing, with
//                           0–5 s jitter so tabs opened together drift apart).
//
// Both refetch at once for anything else and for a `null` batch (a reconnect or an
// unreadable event) — std-8 cl-46/cl-79's reconnect guarantee is unchanged.
//
// Both also cap the stream's debounce at 200 ms (STREAM_MAX_WAIT_MS). The debounce
// restarts on every event, so in a burst with gaps under 200 ms no batch would arrive
// at all: the board's window would never open and a user's edit would wait for the
// burst to end (review H1 on #911). Each capped batch is only classified here, so
// receiving one every 200 ms costs nothing; only the refetches are rationed.

const TEST_EVENT = 'test_event';
const STREAM_MAX_WAIT_MS = 200;

function isTestEventsOnly(changes: DocChange[] | null): boolean {
  return Array.isArray(changes) && changes.length > 0 && changes.every((c) => c.entity === TEST_EVENT);
}

/** Memex-wide subscription for a list that renders no AC health: test-event-only batches are ignored. */
export function useListChangeStream(refetch: () => void): void {
  const onChange = useCallback(
    (changes: DocChange[] | null) => {
      if (!isTestEventsOnly(changes)) refetch();
    },
    [refetch],
  );
  useDocChangeStream(null, onChange, { maxWaitMs: STREAM_MAX_WAIT_MS });
}

const BOARD_WINDOW_MS = 30_000;
const BOARD_JITTER_MS = 5_000;

/**
 * Memex-wide subscription for the Specs board: test-event-only batches refetch at most
 * once per 30 s (+ up to 5 s jitter) window, on its trailing edge; anything else
 * refetches at once and drops a pending window, since that refetch already carries
 * the test results. `random` is injectable for tests.
 */
export function useBoardChangeStream(
  refetch: () => void,
  { random = Math.random }: { random?: () => number } = {},
): void {
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refetchRef = useRef(refetch);
  refetchRef.current = refetch;
  const randomRef = useRef(random);
  randomRef.current = random;

  const cancelWindow = useCallback(() => {
    if (pending.current) clearTimeout(pending.current);
    pending.current = null;
  }, []);

  useEffect(() => cancelWindow, [cancelWindow]);

  const onChange = useCallback(
    (changes: DocChange[] | null) => {
      if (!isTestEventsOnly(changes)) {
        cancelWindow();
        refetchRef.current();
        return;
      }
      if (pending.current) return; // a window is already open; it will carry these too
      pending.current = setTimeout(() => {
        pending.current = null;
        refetchRef.current();
      }, BOARD_WINDOW_MS + Math.floor(randomRef.current() * BOARD_JITTER_MS));
    },
    [cancelWindow],
  );
  useDocChangeStream(null, onChange, { maxWaitMs: STREAM_MAX_WAIT_MS });
}
