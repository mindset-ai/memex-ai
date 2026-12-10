// spec-676 t-3 (dec-4) — identical docs list reads in flight share one result.
//
// WHY THIS EXISTS. On 2026-12-10 one tenant's Specs board read was expensive enough that a
// few of them at once exhausted the heap, and open tabs re-sent it every few seconds. N
// tabs asking the same question at the same moment cost N reads. Here they cost one: a
// request that arrives while an identical read is running awaits that read.
//
// WHAT IT IS NOT (dec-4). Not a cache: the entry is dropped the moment the read settles,
// so a request that arrives afterwards always runs its own read. Not load-shedding and not
// a per-tenant limit: different reads still run side by side.
//
// WHAT "IDENTICAL" MEANS. Everything that can change what the read returns or what the
// route sends, and nothing else: the Memex, the caller's access level, the query options,
// and the row-level-security subject the read would run under. The last one is read here,
// from the same request context the database layer reads it from, so a caller cannot
// leave it out: two requests whose queries would run as different tenants (std-36) never
// share, whatever identity they were given.
//
// WHO THE CALLER IS IS NOT PART OF IT. `listDocs` and the list route take a Memex id and
// options; no row and no field depends on which member is asking. The route authorises
// each request for the Memex BEFORE it calls this, so a waiter has already been allowed
// to read exactly what it is handed. If the list ever gains a per-user field, that user
// belongs in {@link DocsListReadIdentity}, or that request must not come through here.
//
// WHAT IS SHARED. The response body as serialised text. Strings cannot be mutated, so no
// request can alter what another one sends, and the board is serialised once, not N times.
//
// WHAT A WAITER MAY SEE. A waiter gets the Memex as the first read saw it, which can be
// from just before the waiter arrived: a write that commits between the two is missing
// from the waiter's response. The window is the length of one read.

import { memexContext } from "../db/connection.js";

/** What makes two docs list reads the same read. */
export interface DocsListReadIdentity {
  memexId: string;
  /**
   * The caller's access level, e.g. `member:write`, `member:read`, `public`. Nothing in the
   * list depends on it today; it is part of the identity so that a field added for one
   * level cannot reach another through a shared read.
   */
  access: string;
  docType: string | null;
  /** The include flags the route acts on. A set: order and repeats do not matter. */
  includes: readonly string[];
  includeArchived: boolean;
  /** The tag filter, null when there is none. A set: order does not matter. */
  tags: ReadonlyArray<{ scope: string | null; value: string }> | null;
  /**
   * The handle filter, null when there is none (an empty list is a filter that matches
   * nothing). ORDER MATTERS: `listDocs` resolves only the first `MAX_HANDLE_FILTER`
   * handles, so two orders of a long list are different reads.
   */
  handles: readonly string[] | null;
}

/** A docs list response, already serialised. */
export interface SerialisedDocsList {
  readonly json: string;
  readonly docCount: number;
}

/** One request's place on a read: either it runs the read, or it waits on an identical one. */
export interface DocsListFlight {
  /** True when this request runs no read: it waits on an identical one. Known at once. */
  readonly shared: boolean;
  /** The read's result. Rejects with the read's own error, the same one for every request. */
  readonly body: Promise<SerialisedDocsList>;
  /** For the request that runs the read: how many others have waited on it. 0 for a waiter. */
  waiters(): number;
}

interface InFlight {
  body: Promise<SerialisedDocsList>;
  waiters: number;
}

// Reads in flight on THIS instance, by identity. An entry lives exactly as long as its read.
const flights = new Map<string, InFlight>();

function flightKey(id: DocsListReadIdentity): string {
  const rls = memexContext.getStore();
  // A JSON array, so no value can run into its neighbour and make two identities collide.
  return JSON.stringify([
    id.memexId,
    id.access,
    rls?.memexId ?? null,
    rls?.userId ?? null,
    id.docType,
    [...new Set(id.includes)].sort(),
    id.includeArchived,
    id.tags && id.tags.map((t) => JSON.stringify([t.scope, t.value])).sort(),
    id.handles,
  ]);
}

/**
 * Start `read`, unless an identical read is already running: then wait on that one.
 *
 * A read that fails rejects everyone waiting on it with the same error and is forgotten,
 * like one that succeeds, so the next request starts its own.
 */
export function shareDocsListRead(
  identity: DocsListReadIdentity,
  read: () => Promise<SerialisedDocsList>,
): DocsListFlight {
  const key = flightKey(identity);
  const running = flights.get(key);
  if (running) {
    running.waiters++;
    return { shared: true, body: running.body, waiters: () => 0 };
  }

  const flight: InFlight = {
    // Frozen so the one object every request receives cannot be edited by any of them.
    // Started inside an async function so a `read` that throws synchronously is a
    // rejection too, and never leaves an entry behind.
    body: (async () => {
      const body = await read();
      return Object.freeze({ json: body.json, docCount: body.docCount });
    })(),
    waiters: 0,
  };
  flights.set(key, flight);
  // Attached before anyone can await `body`, so it runs before any of them resumes: a
  // request arriving after the read settles can never find it.
  const forget = () => {
    flights.delete(key);
  };
  flight.body.then(forget, forget);
  return { shared: false, body: flight.body, waiters: () => flight.waiters };
}
