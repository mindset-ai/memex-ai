// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-3 (dec-7) — Memex sends its own onboarding steps to its Outcome events
// address: the second destination of the usage-events forwarder.
//
// WHAT IS SENT. Only the usage events named in OUTCOME_FORWARDED_USAGE_EVENT_NAMES, only
// when the acting user is an external person by the shared rule (an active account whose
// address classifyRecipient calls external), and for mcp.tool_called and mcp.connected only
// the row flagged first_tool_call or first_connection. A row with no actor is skipped. Each event carries exactly four fields:
//   event_id     the usage_events row id (so a resend, or the replay, is counted once)
//   event_key    the usage event's name
//   subject      the keyed hash of the user id (subject-hash.ts), never the id itself, an
//                email address or a name
//   occurred_at  the row's occurred_at
// The actor's email is read here only to classify them; it never leaves this process.
//
// ITS OWN CURSOR. Mixpanel's forwarder keeps usage_events.forwarded_at. This destination
// keeps a keyset position on (created_at, id) in outcome_forwarder_cursors (migration
// 0228), so a failing Mixpanel cannot hold it up, and the reverse (ac-17). It reads through
// a partial index that holds only the rows it can send [per std-39], stays a lag behind
// now() so a row whose transaction has not committed is not passed over, and one server
// instance drains at a time under a short lease. The position only moves forward.
//
// OFF UNLESS CONFIGURED. With no endpoint base URL, sending key or hash key it is off and
// makes no HTTP request, so a self-hosted server sends nothing to Mindset.
//
// FAILURES. The loop runs out of band from every request (std-53), so a failed send can
// never fail or slow what a person was doing. A network error, a 5xx, a 429 or a 401 holds
// the cursor and backs off. A refused event inside an accepted batch, and a call the
// endpoint refuses as malformed (400/413), is logged and passed: resending it unchanged
// could never succeed.

import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { and, asc, getTableColumns, inArray, sql } from "drizzle-orm";
import {
  OUTCOME_EVENTS_BATCH_PATH,
  OUTCOME_EVENTS_MAX_BATCH,
  OUTCOME_FORWARDED_USAGE_EVENT_NAMES,
  type OutcomeEventBatchRequest,
  type OutcomeEventBatchResponse,
  type OutcomeEventRefusedResponse,
  type OutcomeEventRequest,
} from "@memex/shared";
import { db, type Db } from "../../../db/connection.js";
import { usageEvents, users, type UsageEvent } from "../../../db/schema.js";
import type { AnalyticsSink } from "../../analytics-sink.js";
import { classifyRecipient } from "../../external-users.js";
import { outcomeSubjectHash } from "./subject-hash.js";

function log(...args: unknown[]): void {
  // eslint-disable-next-line no-console
  console.error("[outcome-forwarder]", ...args);
}

// ── Configuration ───────────────────────────────────────────────────────────────────────

export interface OutcomeSinkConfig {
  /** Where the Outcome events address lives, e.g. https://memex.ai. No trailing slash. */
  baseUrl: string;
  /** The Outcome events sending key of the Memex that holds the Outcome. */
  sendingKey: string;
  /** The secret the subject hash is keyed with. Not the sending key. */
  hashKey: string;
}

/**
 * The destination's configuration, or null when any of the three values is missing or
 * the URL is not http(s). Null means off: nothing is read and no request is made.
 */
export function readOutcomeSinkConfig(env: NodeJS.ProcessEnv = process.env): OutcomeSinkConfig | null {
  const baseUrl = env.OUTCOME_EVENTS_URL?.trim().replace(/\/+$/, "");
  const sendingKey = env.OUTCOME_EVENTS_SENDING_KEY?.trim();
  const hashKey = env.OUTCOME_EVENTS_SUBJECT_HASH_KEY?.trim();
  if (!baseUrl || !sendingKey || !hashKey) return null;
  if (!/^https?:\/\/[^/\s]+/.test(baseUrl)) {
    log(`OUTCOME_EVENTS_URL is not an http(s) URL, so the Outcome destination is off`);
    return null;
  }
  return { baseUrl, sendingKey, hashKey };
}

// ── Which rows, and what each becomes ───────────────────────────────────────────────────

/**
 * The rows this destination can send, in SQL. It is ALSO the predicate of the partial
 * index usage_events_outcome_forward_idx (migration 0228 and its out-of-band prep), written
 * there as this exact text: the planner uses a partial index only when the query states
 * its predicate, and a test holds the two equal.
 */
export const OUTCOME_FORWARD_CANDIDATE_SQL = `actor_user_id IS NOT NULL AND (name IN (${OUTCOME_FORWARDED_USAGE_EVENT_NAMES.filter(
  (n) => n !== "mcp.tool_called",
)
  .map((n) => `'${n}'`)
  .join(", ")}) OR (name = 'mcp.tool_called' AND props @> '{"first_tool_call": true}'::jsonb))`;

const FORWARDED_NAMES: ReadonlySet<string> = new Set(OUTCOME_FORWARDED_USAGE_EVENT_NAMES);

/** What the shared rule needs to know about an actor. */
export interface OutcomeActor {
  email: string;
  status: string;
}

/**
 * The event one usage_events row becomes, or null when it is not sent: a name not on the
 * list, no actor, an actor who is not an active external account, or an mcp.tool_called
 * or mcp.connected that is not the person's first.
 */
export function toOutcomeEvent(
  row: Pick<UsageEvent, "id" | "name" | "actorUserId" | "props" | "occurredAt">,
  actor: OutcomeActor | undefined,
  hashKey: string,
): OutcomeEventRequest | null {
  if (!FORWARDED_NAMES.has(row.name)) return null;
  if (!row.actorUserId || !actor) return null;
  // A person's first connection and first tool call, not every one (spec-695 t-6).
  const props = row.props as Record<string, unknown> | null;
  if (row.name === "mcp.tool_called" && props?.first_tool_call !== true) return null;
  if (row.name === "mcp.connected" && props?.first_connection !== true) return null;
  if (actor.status !== "active" || classifyRecipient(actor.email) !== "external") return null;
  return {
    event_id: row.id,
    event_key: row.name,
    subject: outcomeSubjectHash(row.actorUserId, hashKey),
    occurred_at: row.occurredAt.toISOString(),
  };
}

// ── Sending ─────────────────────────────────────────────────────────────────────────────

/** A send that may work later: the caller keeps its position and tries again. */
export class OutcomeSendRetryableError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
    this.name = "OutcomeSendRetryableError";
  }
}

export interface OutcomeDeliveryResult {
  /** Rows looked at. */
  rows: number;
  /** Events posted (after the filter). */
  posted: number;
  accepted: number;
  duplicates: number;
  /** Events refused one by one inside an accepted batch, or in a call refused outright. */
  refused: number;
}

const SEND_TIMEOUT_MS = 10_000;

function isRefusal(body: unknown): body is OutcomeEventRefusedResponse {
  return typeof body === "object" && body !== null && typeof (body as { reason?: unknown }).reason === "string";
}

/**
 * The Outcome events destination. An AnalyticsSink like Mixpanel's, so `send` throws on a
 * failure worth retrying; what differs is the cursor, which the drain below keeps.
 */
export class OutcomeEventsSink implements AnalyticsSink {
  readonly name = "outcome-events";

  constructor(
    private readonly config: OutcomeSinkConfig,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly conn: Db = db,
  ) {}

  async send(events: readonly UsageEvent[]): Promise<void> {
    await this.deliver(events);
  }

  /** Filter, hash and post the rows. Throws OutcomeSendRetryableError to hold the cursor. */
  async deliver(rows: readonly UsageEvent[]): Promise<OutcomeDeliveryResult> {
    const result: OutcomeDeliveryResult = { rows: rows.length, posted: 0, accepted: 0, duplicates: 0, refused: 0 };
    const actorIds = [...new Set(rows.map((r) => r.actorUserId).filter((id): id is string => !!id))];
    if (actorIds.length === 0) return result;

    // One primary-key read per batch, at most one row per distinct actor [per std-39].
    const actors = new Map<string, OutcomeActor>();
    const found = await this.conn
      .select({ id: users.id, email: users.email, status: users.status })
      .from(users)
      .where(inArray(users.id, actorIds));
    for (const a of found) actors.set(a.id, { email: a.email, status: a.status });

    const events: OutcomeEventRequest[] = [];
    for (const row of rows) {
      const event = toOutcomeEvent(row, row.actorUserId ? actors.get(row.actorUserId) : undefined, this.config.hashKey);
      if (event) events.push(event);
    }

    for (let i = 0; i < events.length; i += OUTCOME_EVENTS_MAX_BATCH) {
      const chunk = events.slice(i, i + OUTCOME_EVENTS_MAX_BATCH);
      const outcome = await this.post({ events: chunk });
      result.posted += chunk.length;
      result.accepted += outcome.accepted;
      result.duplicates += outcome.duplicates;
      result.refused += outcome.refused;
    }
    return result;
  }

  private async post(body: OutcomeEventBatchRequest): Promise<Omit<OutcomeDeliveryResult, "rows" | "posted">> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.config.baseUrl}${OUTCOME_EVENTS_BATCH_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.config.sendingKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
    } catch (err) {
      throw new OutcomeSendRetryableError(`request failed: ${err instanceof Error ? err.message : String(err)}`, null);
    }

    const parsed: unknown = await res.json().catch(() => null);
    if (res.ok) {
      const batch = parsed as OutcomeEventBatchResponse | null;
      if (!batch || !Array.isArray(batch.results)) {
        throw new OutcomeSendRetryableError(`a ${res.status} answer without a batch result`, res.status);
      }
      if (batch.refused > 0) {
        const byReason = new Map<string, number>();
        for (const r of batch.results) {
          if (r.status === "refused") byReason.set(r.reason, (byReason.get(r.reason) ?? 0) + 1);
        }
        log(
          `the endpoint refused ${batch.refused} of ${body.events.length} events:`,
          Object.fromEntries(byReason),
          "(logged and passed; a refused event is not resent)",
        );
      }
      return { accepted: batch.accepted, duplicates: batch.duplicates, refused: batch.refused };
    }

    const reason = isRefusal(parsed) ? parsed.reason : `http_${res.status}`;
    // 429 (backlog_full, rate_limited), 401 (unknown or wrong key: an operator fixes it and
    // nothing is lost meanwhile), 404/405 (the address is not deployed there yet) and any
    // 5xx may work later.
    if (res.status === 429 || res.status === 401 || res.status === 404 || res.status === 405 || res.status >= 500) {
      throw new OutcomeSendRetryableError(`the endpoint answered ${res.status} (${reason})`, res.status);
    }
    // Anything else (400 invalid_body, 413 too large) would be refused again unchanged.
    log(
      `the endpoint refused a call of ${body.events.length} events with ${res.status} (${reason}); logged and passed, not resent`,
    );
    return { accepted: 0, duplicates: 0, refused: body.events.length };
  }
}

// ── The cursor ──────────────────────────────────────────────────────────────────────────

// Migration 0228's outcome_forwarder_cursors holds one row per destination. It is read and
// written in SQL here, its one user, and holds no Memex and no tenant policy.
export const OUTCOME_DESTINATION = "outcome_events";
const ZERO_UUID = "00000000-0000-0000-0000-000000000000";
const MAX_UUID = "ffffffff-ffff-ffff-ffff-ffffffffffff";

/** A keyset position on usage_events (created_at, id). created_at is Postgres text, exact. */
export interface OutcomeCursorPosition {
  createdAt: string;
  id: string;
}

const DEFAULT_BATCH_SIZE = 200;
/** How far behind now() the live reader stays, so an uncommitted row is not passed over. */
const DEFAULT_LAG_MS = 2 * 60_000;
const LEASE_MS = 2 * 60_000;

type CandidateRow = UsageEvent & { createdAtText: string };

/**
 * Up to `limit` candidate rows strictly after `after`, oldest first, bounded above either by
 * a lag behind now() (the live loop) or by a position, inclusive (the replay). An index
 * range scan of usage_events_outcome_forward_idx, never a table scan [per std-39].
 */
export async function readOutcomeCandidates(
  conn: Db,
  after: OutcomeCursorPosition,
  upTo: { lagMs: number } | { position: OutcomeCursorPosition },
  limit: number,
): Promise<CandidateRow[]> {
  const upper =
    "lagMs" in upTo
      ? sql`${usageEvents.createdAt} < now() - make_interval(secs => ${upTo.lagMs / 1000})`
      : sql`(${usageEvents.createdAt}, ${usageEvents.id}) <= (${upTo.position.createdAt}::timestamptz, ${upTo.position.id}::uuid)`;
  return conn
    .select({ ...getTableColumns(usageEvents), createdAtText: sql<string>`${usageEvents.createdAt}::text` })
    .from(usageEvents)
    .where(
      and(
        sql.raw(OUTCOME_FORWARD_CANDIDATE_SQL),
        sql`(${usageEvents.createdAt}, ${usageEvents.id}) > (${after.createdAt}::timestamptz, ${after.id}::uuid)`,
        upper,
      ),
    )
    .orderBy(asc(usageEvents.createdAt), asc(usageEvents.id))
    .limit(limit);
}

/**
 * Make the destination's cursor row if there is none, starting a lag behind now(): the
 * live loop sends what happens from then on, and the replay sends everything before it.
 * Returns the current position. Never moves an existing cursor.
 */
export async function ensureOutcomeCursor(conn: Db = db, lagMs: number = DEFAULT_LAG_MS): Promise<OutcomeCursorPosition> {
  await conn.execute(sql`
    INSERT INTO outcome_forwarder_cursors (destination, after_created_at, after_id)
    VALUES (${OUTCOME_DESTINATION}, now() - make_interval(secs => ${lagMs / 1000}), ${ZERO_UUID}::uuid)
    ON CONFLICT (destination) DO NOTHING`);
  const rows = (await conn.execute(sql`
    SELECT after_created_at::text AS created_at, after_id::text AS id
    FROM outcome_forwarder_cursors WHERE destination = ${OUTCOME_DESTINATION}`)) as unknown as Array<{
    created_at: string;
    id: string;
  }>;
  return { createdAt: rows[0]!.created_at, id: rows[0]!.id };
}

const HOLDER = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;

export interface OutcomeDrainResult extends OutcomeDeliveryResult {
  /** False when another instance held the lease, so this tick did nothing. */
  leased: boolean;
}

/**
 * Drain one batch for the live loop: take the lease, read the next candidates, send them,
 * move the cursor past every row read (sent or filtered out). A failed send releases the
 * lease, leaves the cursor where it was and rethrows, so the same rows are read next time.
 */
export async function drainOutcomeOnce(
  sink: Pick<OutcomeEventsSink, "deliver">,
  opts: { batchSize?: number; lagMs?: number; conn?: Db; holder?: string } = {},
): Promise<OutcomeDrainResult> {
  const conn = opts.conn ?? db;
  const lagMs = opts.lagMs ?? DEFAULT_LAG_MS;
  const holder = opts.holder ?? HOLDER;
  const empty: OutcomeDrainResult = { leased: false, rows: 0, posted: 0, accepted: 0, duplicates: 0, refused: 0 };

  await ensureOutcomeCursor(conn, lagMs);
  const leased = (await conn.execute(sql`
    UPDATE outcome_forwarder_cursors
    SET lease_until = now() + make_interval(secs => ${LEASE_MS / 1000}), lease_holder = ${holder}
    WHERE destination = ${OUTCOME_DESTINATION}
      AND (lease_until IS NULL OR lease_until < now() OR lease_holder = ${holder})
    RETURNING after_created_at::text AS created_at, after_id::text AS id`)) as unknown as Array<{
    created_at: string;
    id: string;
  }>;
  if (leased.length === 0) return empty;
  const after = { createdAt: leased[0]!.created_at, id: leased[0]!.id };

  const release = sql`lease_until = NULL, lease_holder = NULL`;
  let result: OutcomeDeliveryResult;
  let rows: CandidateRow[] = [];
  try {
    rows = await readOutcomeCandidates(conn, after, { lagMs }, opts.batchSize ?? DEFAULT_BATCH_SIZE);
    result = rows.length === 0 ? { ...empty } : await sink.deliver(rows);
  } catch (err) {
    await conn.execute(
      sql`UPDATE outcome_forwarder_cursors SET ${release} WHERE destination = ${OUTCOME_DESTINATION} AND lease_holder = ${holder}`,
    );
    throw err;
  }

  if (rows.length === 0) {
    await conn.execute(
      sql`UPDATE outcome_forwarder_cursors SET ${release} WHERE destination = ${OUTCOME_DESTINATION} AND lease_holder = ${holder}`,
    );
    return { ...result, leased: true };
  }

  // Forward only: if the stored position is already past this one, it stays.
  const last = rows[rows.length - 1]!;
  const next = sql`(${last.createdAtText}::timestamptz, ${last.id}::uuid)`;
  await conn.execute(sql`
    UPDATE outcome_forwarder_cursors SET
      after_created_at = CASE WHEN (after_created_at, after_id) < ${next} THEN ${last.createdAtText}::timestamptz ELSE after_created_at END,
      after_id = CASE WHEN (after_created_at, after_id) < ${next} THEN ${last.id}::uuid ELSE after_id END,
      updated_at = now(),
      ${release}
    WHERE destination = ${OUTCOME_DESTINATION}`);
  return { ...result, leased: true };
}

// ── The replay ──────────────────────────────────────────────────────────────────────────

export interface OutcomeReplayResult extends OutcomeDeliveryResult {
  batches: number;
  /** The live cursor's position the replay stopped at, inclusive. */
  upTo: OutcomeCursorPosition;
}

/**
 * Send every candidate row created at or after `since`, up to and including the live
 * cursor's position, through the same sink. The live loop sends everything after that
 * position, so between them nothing is skipped. The replay never moves the cursor (it only
 * makes it, if the live loop has not), and the endpoint counts an event id once, so running
 * it twice changes no count. A retryable failure waits and tries the same batch again, up
 * to `maxAttempts` times, then stops with the error; running it again resumes safely.
 */
export async function replayOutcomeEvents(
  sink: Pick<OutcomeEventsSink, "deliver">,
  opts: {
    since: string;
    conn?: Db;
    batchSize?: number;
    pauseMs?: number;
    retryWaitMs?: number;
    maxAttempts?: number;
    sleep?: (ms: number) => Promise<void>;
    onBatch?: (r: OutcomeDeliveryResult) => void;
  },
): Promise<OutcomeReplayResult> {
  const conn = opts.conn ?? db;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const upTo = await ensureOutcomeCursor(conn);
  const total: OutcomeReplayResult = { batches: 0, upTo, rows: 0, posted: 0, accepted: 0, duplicates: 0, refused: 0 };
  // `since` is inclusive: start one microsecond before it, after every id at that instant.
  const start = (await conn.execute(
    sql`SELECT (${opts.since}::timestamptz - interval '1 microsecond')::text AS t`,
  )) as unknown as Array<{ t: string }>;
  let after: OutcomeCursorPosition = { createdAt: start[0]!.t, id: MAX_UUID };

  for (;;) {
    const rows = await readOutcomeCandidates(conn, after, { position: upTo }, opts.batchSize ?? DEFAULT_BATCH_SIZE);
    if (rows.length === 0) break;
    let attempt = 0;
    let delivered: OutcomeDeliveryResult;
    for (;;) {
      try {
        delivered = await sink.deliver(rows);
        break;
      } catch (err) {
        attempt += 1;
        if (!(err instanceof OutcomeSendRetryableError) || attempt >= (opts.maxAttempts ?? 10)) throw err;
        log(`replay: ${err.message}; waiting before trying the same batch again (attempt ${attempt})`);
        await sleep(opts.retryWaitMs ?? 60_000);
      }
    }
    total.batches += 1;
    total.rows += delivered.rows;
    total.posted += delivered.posted;
    total.accepted += delivered.accepted;
    total.duplicates += delivered.duplicates;
    total.refused += delivered.refused;
    opts.onBatch?.(delivered);
    const last = rows[rows.length - 1]!;
    after = { createdAt: last.createdAtText, id: last.id };
    if (delivered.posted > 0 && opts.pauseMs) await sleep(opts.pauseMs);
  }
  return total;
}

// ── The live loop ───────────────────────────────────────────────────────────────────────

const DEFAULT_INTERVAL_MS = 30_000;
const MAX_BACKOFF_MS = 30 * 60_000;

let timer: NodeJS.Timeout | null = null;

/**
 * Start the Outcome destination's own loop, beside (never inside) Mixpanel's. Off, with no
 * timer and no request, when it is not configured. A failure backs off, doubling up to 30
 * minutes, and never touches the Mixpanel loop. Returns whether it started.
 */
export function startOutcomeForwarder(
  opts: { intervalMs?: number; batchSize?: number; env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch } = {},
): boolean {
  if (timer) return true;
  const config = readOutcomeSinkConfig(opts.env ?? process.env);
  if (!config) {
    log("no Outcome events URL, sending key and hash key configured — the Outcome destination is off");
    return false;
  }
  const sink = new OutcomeEventsSink(config, opts.fetchImpl ?? fetch);
  const intervalMs = opts.intervalMs ?? DEFAULT_INTERVAL_MS;
  let failures = 0;
  let skipUntil = 0;
  let running = false;
  log(`forwarding onboarding steps to ${config.baseUrl}${OUTCOME_EVENTS_BATCH_PATH} every ${intervalMs}ms`);
  timer = setInterval(() => {
    if (running || Date.now() < skipUntil) return;
    running = true;
    drainOutcomeOnce(sink, { batchSize: opts.batchSize })
      .then(() => {
        failures = 0;
      })
      .catch((err) => {
        failures += 1;
        const wait = Math.min(intervalMs * 2 ** failures, MAX_BACKOFF_MS);
        skipUntil = Date.now() + wait;
        log(`drain failed; the cursor holds and the next try is in ${Math.round(wait / 1000)}s:`, err);
      })
      .finally(() => {
        running = false;
      });
  }, intervalMs);
  timer.unref?.();
  return true;
}

/** Stop the Outcome destination's loop. Test-only / shutdown. */
export function stopOutcomeForwarder(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
