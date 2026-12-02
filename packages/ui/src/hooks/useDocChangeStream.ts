import { useEffect, useRef, useCallback } from 'react';
import { useAuth } from '../components/AuthContext';
import { tenantBase, BASE_URL } from '../api/http';

/**
 * Subscribes to real-time document change events via SSE.
 * When docId is provided, listens for changes to that specific document.
 * When docId is null, listens for all document changes (useful for doc list).
 *
 * Calls onEvent whenever a change is detected (from any source: agent, MCP, REST).
 * Automatically reconnects with exponential backoff on connection loss.
 * Debounces rapid events (200ms) to avoid redundant refetches.
 *
 * Connection sharing (spec-118 fix): a single Spec page mounts this hook from
 * several components at once (DocDocument, BylineAssignees,
 * IssuePanel, …), all on the SAME stream scope. Previously each call opened its
 * OWN long-lived streaming `fetch`. Under HTTP/1.1 (local dev via the Vite
 * proxy) the browser caps concurrent connections per origin at 6, so a handful
 * of these never-closing streams SATURATED the pool and starved every other
 * request — mutations (promote/assign POSTs) and refetches alike STALLED with no
 * error, so the role/assignment controls "did nothing". The fix multiplexes all
 * subscribers on the same `(url, token)` scope onto ONE shared connection, so a
 * Spec page holds one stream instead of four. This is the spec-16 "one reactive
 * channel" intent expressed at the transport layer.
 */

// ── Shared SSE connection registry ──────────────────────────────────────────
// Keyed by `${url}::${token}` so every subscriber on the same stream scope
// shares one underlying streaming fetch. Ref-counted: the connection opens with
// the first subscriber and aborts when the last one leaves.

/**
 * One change the stream announced: the bus event's entity and action (std-8's
 * ChangeEvent, server/src/services/bus.ts). spec-578 t-11: a consumer that knows which
 * of its reads an entity feeds can refetch only those (std-39).
 */
export interface DocChange {
  entity: string;
  action?: string;
  /** The document the change is on, when the event names one (spec-590 t-16: a page
   *  that follows a set of documents on the Memex-wide stream filters by it). */
  docId?: string;
  /** The event's structured detail, when it carries one (a comment's type, a test
   *  result's criterion ref), so a consumer can tell which changes concern it. */
  payload?: Record<string, unknown>;
}

/** `null` = "something changed, but what is unknown" (a reconnect, or a payload that
 *  could not be read): the consumer must refetch everything. */
type Subscriber = (change: DocChange | null) => void;

interface SharedConn {
  subscribers: Set<Subscriber>;
  abort: AbortController;
  closed: boolean;
}

const connections = new Map<string, SharedConn>();

function notify(conn: SharedConn, change: DocChange | null): void {
  // Snapshot so a subscriber that unsubscribes during dispatch can't mutate the
  // set mid-iteration.
  for (const sub of Array.from(conn.subscribers)) {
    sub(change);
  }
}

function parseChange(data: string): DocChange | null {
  try {
    const parsed: unknown = JSON.parse(data);
    if (parsed && typeof parsed === 'object' && typeof (parsed as DocChange).entity === 'string') {
      const { entity, action, docId, payload } = parsed as DocChange;
      return {
        entity,
        action,
        ...(typeof docId === 'string' ? { docId } : {}),
        ...(payload && typeof payload === 'object' ? { payload } : {}),
      };
    }
  } catch {
    // Unreadable payload: fall through to "unknown".
  }
  return null;
}

function runConnection(key: string, url: string, headers: Record<string, string>): void {
  const conn = connections.get(key);
  if (!conn) return;

  let retryDelay = 1000;
  // doc-16 dec-4: every SSE consumer MUST refetch when the stream re-establishes,
  // even before any event arrives on the new connection — this makes "I missed
  // events during a short disconnect" invisible without a durable event log. The
  // FIRST connect does NOT fire (each consumer's own initial fetch covers that);
  // every subsequent reconnect notifies all current subscribers.
  let hasConnectedBefore = false;

  async function connect(): Promise<void> {
    try {
      const res = await fetch(url, { headers, signal: conn!.abort.signal });
      // spec-666 dec-4: a refusal (signed out, no access, the doc is gone) will not
      // change on retry, and retrying it for as long as the page is open is pure load
      // (std-39). Stop. A new token or doc id is a new connection key, so it starts a
      // fresh connection on its own. Transient failures (5xx, network) still reconnect.
      if (res.status === 401 || res.status === 403 || res.status === 404) {
        console.warn(`[doc-change-stream] stream refused (${res.status}); not reconnecting`);
        await res.body?.cancel().catch(() => {});
        return;
      }
      if (!res.ok) throw new Error(`SSE connection failed: ${res.status}`);

      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      retryDelay = 1000; // Reset on successful connection

      if (hasConnectedBefore) notify(conn!, null);
      hasConnectedBefore = true;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split('\n\n');
        buffer = parts.pop() ?? '';

        for (const part of parts) {
          if (!part.trim()) continue;
          let eventType = '';
          let data = '';
          for (const line of part.split('\n')) {
            if (line.startsWith('event:')) eventType = line.slice(6).trim();
            else if (line.startsWith('data:')) data += line.slice(5).trim();
          }
          if (eventType === 'doc_change' && !conn!.closed) notify(conn!, parseChange(data));
        }
      }
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
    }

    // Reconnect with exponential backoff while subscribers remain.
    if (!conn!.closed) {
      await new Promise((resolve) => setTimeout(resolve, retryDelay));
      retryDelay = Math.min(retryDelay * 2, 30_000);
      if (!conn!.closed) connect();
    }
  }

  connect();
}

function acquire(
  key: string,
  url: string,
  headers: Record<string, string>,
  sub: Subscriber,
): void {
  let conn = connections.get(key);
  if (!conn) {
    conn = { subscribers: new Set(), abort: new AbortController(), closed: false };
    connections.set(key, conn);
    conn.subscribers.add(sub);
    runConnection(key, url, headers);
    return;
  }
  conn.subscribers.add(sub);
}

function release(key: string, sub: Subscriber): void {
  const conn = connections.get(key);
  if (!conn) return;
  conn.subscribers.delete(sub);
  if (conn.subscribers.size === 0) {
    conn.closed = true;
    conn.abort.abort();
    connections.delete(key);
  }
}

/**
 * `onEvent` receives the changes batched in the debounce window, or `null` when what
 * changed is unknown (a reconnect, an unreadable payload) and everything must be
 * refetched. Callers that refetch everything anyway can ignore the argument.
 *
 * `maxWaitMs` caps how long a batch can be held: the 200 ms debounce restarts on every
 * event, so without it a stream that never pauses for 200 ms (a CI emission burst)
 * delivers nothing until it stops. Opt-in, for consumers that classify each batch and
 * so stay cheap when called often (spec-610: the Memex-wide list and board hooks);
 * a per-doc consumer that refetches on every batch would gain a refetch multiplier.
 */
export function useDocChangeStream(
  /** A doc id, `null` for every doc of the Memex, or `undefined` for no subscription yet
   *  (a consumer whose doc id is still loading — `null` would subscribe to everything). */
  docId: string | null | undefined,
  onEvent: (changes: DocChange[] | null) => void,
  { maxWaitMs }: { maxWaitMs?: number } = {},
) {
  const { token } = useAuth();
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  const maxWaitRef = useRef(maxWaitMs);
  maxWaitRef.current = maxWaitMs;

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Armed by the first change of a batch when maxWaitMs is set; never restarted.
  const maxWaitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The batch for the current debounce window; `null` once any part of it is unknown.
  const pendingRef = useRef<DocChange[] | null>([]);

  const clearTimers = useCallback(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (maxWaitTimerRef.current) clearTimeout(maxWaitTimerRef.current);
    debounceRef.current = null;
    maxWaitTimerRef.current = null;
  }, []);

  const flush = useCallback(() => {
    clearTimers();
    const batch = pendingRef.current;
    pendingRef.current = [];
    onEventRef.current(batch);
  }, [clearTimers]);

  const debouncedCallback = useCallback(
    (change: DocChange | null) => {
      pendingRef.current = change && pendingRef.current ? [...pendingRef.current, change] : null;
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(flush, 200);
      if (maxWaitRef.current !== undefined && !maxWaitTimerRef.current) {
        maxWaitTimerRef.current = setTimeout(flush, maxWaitRef.current);
      }
    },
    [flush],
  );

  useEffect(() => {
    if (!docId && docId !== null) return;

    // t-18 of doc-15 (F.3): doc-events live under the tenancy-scoped path prefix.
    // tenantBase() returns null on the bare/apex domain — fall back to the flat
    // surface, which still works for single-membership callers via std-5.
    const base = tenantBase() ?? BASE_URL;
    // Pulse (b-60) t-11: `include=mutations` is the server default; stated
    // explicitly so the action contract is visible at the call site.
    const url = docId
      ? `${base}/docs/events/${docId}?include=mutations`
      : `${base}/docs/events?include=mutations`;

    const headers: Record<string, string> = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const key = `${url}::${token ?? ''}`;
    acquire(key, url, headers, debouncedCallback);

    return () => {
      release(key, debouncedCallback);
      clearTimers();
      pendingRef.current = [];
    };
  }, [docId, token, debouncedCallback, clearTimers]);
}
