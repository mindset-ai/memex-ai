// spec-631: whether the signed-in user's coding agent has connected, for Home.
//
// A primary-key read, asked every 15 seconds only while the tab is visible and the answer is
// still no, and again when the person comes back to the tab, which is when it usually
// changes. It stops for good once connected or when Home closes [per std-39].

import { useEffect, useState } from 'react';
import { fetchAgentConnection } from '../api/firstRunHome';

const POLL_MS = 15_000;

/** null until the first answer; a failed first read counts as not connected yet. */
export function useAgentConnection(enabled: boolean): boolean | null {
  const [connected, setConnected] = useState<boolean | null>(null);

  const settled = connected === true;

  useEffect(() => {
    if (!enabled || settled) return;
    let alive = true;
    const check = () => {
      if (document.visibilityState === 'hidden') return;
      fetchAgentConnection()
        .then((value) => {
          if (alive) setConnected(value);
        })
        .catch(() => {
          if (alive) setConnected((current) => current ?? false);
        });
    };
    check();
    const timer = window.setInterval(check, POLL_MS);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    return () => {
      alive = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
    };
  }, [enabled, settled]);

  return connected;
}
