import { useCallback, useEffect, useRef, useState } from 'react';
import { tenantBase } from '../api/http';
import type { PresentRow } from '../components/pulse/types';

/**
 * usePresence — the READ half of spec-122's presence plane (dec-4, ac-1/ac-5).
 *
 * Polls `GET /api/<ns>/<mx>/presence?ref=<spec>` for who's "here NOW" on one Spec and
 * returns the present rows. Presence decays ~30s server-side, so we re-poll on a short
 * cadence to keep the live picture honest (and to age workers out as their beats stop).
 * spec-646: the whole-Memex read (no ref) went with Pulse, its only caller.
 *
 * Best-effort: a FAILED poll (network error or non-ok response) leaves the
 * last-known rows in place rather than flickering the indicator empty; a
 * successful empty response clears them (so decayed workers disappear).
 */

const POLL_INTERVAL_MS = 10_000;

export interface UsePresenceResult {
  /** Everyone "here" on the Spec, most-recent beat first. */
  rows: PresentRow[];
  /** True until the first poll resolves. */
  loading: boolean;
}

export function usePresence(
  ref: string | null | undefined,
  options: { intervalMs?: number } = {},
): UsePresenceResult {
  const intervalMs = options.intervalMs ?? POLL_INTERVAL_MS;
  const [rows, setRows] = useState<PresentRow[]>([]);
  const [loading, setLoading] = useState(true);
  const specRef = ref && ref.length > 0 ? ref : null;

  const refRef = useRef(specRef);
  refRef.current = specRef;

  const poll = useCallback(async () => {
    const base = tenantBase();
    const current = refRef.current;
    if (!base || !current) {
      setRows([]);
      setLoading(false);
      return;
    }
    const url = `${base}/presence?ref=${encodeURIComponent(current)}`;
    try {
      const res = await fetch(url, { headers: authHeader() });
      // A failed request keeps the last-known rows (don't flicker to empty); a
      // successful response — even an empty one — is authoritative and replaces.
      if (!res.ok) return;
      const fetched = (await res.json()) as PresentRow[];
      // De-dupe by (actorUserId, clientId, docId) — a worker is one line per
      // spec they're on.
      const byKey = new Map<string, PresentRow>();
      for (const r of fetched) {
        byKey.set(`${r.actorUserId}|${r.clientId}|${r.docId}`, r);
      }
      const merged = [...byKey.values()].sort(
        (a, b) => new Date(b.lastSeenAt).getTime() - new Date(a.lastSeenAt).getTime(),
      );
      setRows(merged);
    } catch {
      // Keep the last-known rows on a transient failure.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void poll();
    const id = setInterval(() => {
      if (!cancelled) void poll();
    }, intervalMs);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
    // poll is stable; it reads the current ref through refRef.
  }, [specRef, intervalMs, poll]);

  return { rows, loading };
}

function authHeader(): Record<string, string> {
  const token =
    typeof window !== 'undefined'
      ? window.localStorage.getItem('memex-auth-token')
      : null;
  return token ? { Authorization: `Bearer ${token}` } : {};
}
