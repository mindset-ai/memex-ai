import { useEffect, useMemo, useRef } from 'react';

// spec-676 dec-3 — how a list page reloads automatically while its load keeps failing.
//
// On 2026-12-10 one open Specs board held the API in a crash loop for over three
// hours: every crash dropped the board's live stream, every reconnect reloaded the
// board at once (std-8's reconnect guarantee), and every reload killed the instance
// that served it. A read every 6-9 s, for as long as the tab stayed open.
//
// The guarantee is kept for a page whose last load succeeded: it reloads at once.
// After a load fails, an AUTOMATIC reload (a reconnect, a change event) waits. The
// wait is counted from the moment the load failed:
//
//   consecutive failures   1     2      3      4      5 and more
//   wait                   5 s   10 s   20 s   40 s   60 s
//
// plus 0-20% jitter, so tabs that failed together drift apart. Jitter only ever
// lengthens a wait: once backed off, a page sends at most one read a minute. The
// first success resets the wait to zero.
//
// Triggers that arrive during a wait are carried by the one reload already waiting;
// they neither stack nor move it. A trigger that arrives while a load is still
// running on a page that is not healthy is carried too, instead of restarting that
// load: restarting it on every reconnect would be a read every few seconds whose
// timeout is never reached. It is owed one reload when the load settles (at once on
// success, after the wait on failure).
//
// A load a person asked for (the Retry button, a filter change) never waits. The page
// reports every load through `started` / `settled`, which is also what cancels a
// reload that was waiting.

const BACKOFF_STEPS_MS = [5_000, 10_000, 20_000, 40_000, 60_000];
const BACKOFF_JITTER = 0.2;

function backoffMs(failures: number): number {
  const step = BACKOFF_STEPS_MS[Math.min(failures, BACKOFF_STEPS_MS.length) - 1];
  return step + Math.floor(step * BACKOFF_JITTER * Math.random());
}

export interface ReloadBackoff {
  /** An automatic trigger: load now when healthy, otherwise after the wait. */
  request: () => void;
  /** A load began, whoever asked for it. Cancels a reload that was waiting. */
  started: () => void;
  /** The load `started` announced settled (not one a newer load superseded). */
  settled: (ok: boolean) => void;
  /** True from the first failed load until the next success. */
  failing: () => boolean;
}

/** `load` starts the page's load; that load must call `started`, then `settled` once. */
export function useReloadBackoff(load: () => void): ReloadBackoff {
  const loadRef = useRef(load);
  loadRef.current = load;

  const { api, cancel } = useMemo(() => {
    let failures = 0;
    /** Earliest time the next automatic reload may start. */
    let notBefore = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inFlight = false;
    /** The last settled load succeeded. False until the first one does. */
    let healthy = false;
    /** A trigger arrived that no load has answered yet. */
    let owed = false;

    const cancel = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      owed = false;
    };
    const loadAfterWait = () => {
      if (timer) return; // one reload is already waiting; it carries this trigger
      const ms = notBefore - Date.now();
      if (ms <= 0) {
        loadRef.current();
        return;
      }
      timer = setTimeout(() => {
        timer = null;
        loadRef.current();
      }, ms);
    };
    const api: ReloadBackoff = {
      request: () => {
        if (inFlight && !healthy) {
          owed = true;
          return;
        }
        if (failures === 0) {
          loadRef.current();
          return;
        }
        owed = true;
        loadAfterWait();
      },
      started: () => {
        cancel();
        inFlight = true;
      },
      settled: (ok) => {
        inFlight = false;
        healthy = ok;
        if (ok) {
          failures = 0;
          if (owed) loadRef.current();
          return;
        }
        failures += 1;
        notBefore = Date.now() + backoffMs(failures);
        if (owed) loadAfterWait();
      },
      failing: () => failures > 0,
    };
    return { api, cancel };
  }, []);

  useEffect(() => cancel, [cancel]);

  return api;
}
