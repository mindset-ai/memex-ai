// spec-635 dec-1 (t-1): once-only delivery for lifecycle email.
//
// Every lifecycle send path (welcome, the activation drip, the verified milestone,
// connect-people, and later reactivation) goes through sendOnce. It answers "has this
// user had this email?" from lifecycle_sends, which is never pruned. It also checks
// comms_log, so an environment whose backfill (t-2) has not run yet still can't
// re-send. It then claims the (user, key) row before sending, so two concurrent ticks
// produce exactly one send. If the send is skipped (flag off, unsubscribed) or throws,
// the claim is released and nothing is recorded as sent.
//
// This replaces hasComm-based dedup. hasComm read comms_log, whose 90-day prune
// deleted the evidence and re-sent every lifecycle email (spec-597, 2026-10-20).

import { and, eq, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { db, type Db } from "../../db/connection.js";
import { commsLog, lifecycleSends } from "../../db/schema.js";
import { isLifecycleEmailUnsubscribed } from "../users.js";

/** Is this comms type a lifecycle email whose once-only record must outlive retention? */
export function isLifecycleType(type: string): boolean {
  return type === "welcome" || type.startsWith("activation.") || type.startsWith("reactivation.");
}

/** The same predicate as isLifecycleType, as SQL over a comms type column (used by the prune). */
export function lifecycleTypeSql(column: SQLWrapper): SQL {
  return sql`(${column} = 'welcome' OR ${column} LIKE 'activation.%' OR ${column} LIKE 'reactivation.%')`;
}

export type SendOnceResult = "sent" | "already_sent" | "not_sent";

/**
 * Send `key` to `userId` at most once, ever.
 *  - "already_sent": a lifecycle_sends row or a comms_log row of that type exists, or a
 *    concurrent caller holds the claim. `send` is not called.
 *  - "sent": the claim was taken and `send` returned true. The claim stays as the record.
 *  - "not_sent": `send` returned false (flag off, unsubscribed, no address). The claim
 *    is released so a later, eligible run can still send.
 * If `send` throws, the claim is released and the error propagates to the caller's
 * existing per-user error handling.
 *
 * Fail-closed on read errors: if the existence check or the claim insert throws, the
 * error propagates and nothing is sent. A missed lifecycle send retries on the next
 * tick; a duplicate can't be taken back.
 */
export async function sendOnce(
  userId: string,
  key: string,
  send: () => Promise<boolean>,
  conn: Db = db,
): Promise<SendOnceResult> {
  if (await alreadyRecorded(userId, key, conn)) return "already_sent";

  const claimed = await conn
    .insert(lifecycleSends)
    .values({ userId, key, status: "sent", firstSentAt: sql`now()` })
    .onConflictDoNothing()
    .returning({ userId: lifecycleSends.userId });
  if (claimed.length === 0) return "already_sent";

  let ok = false;
  try {
    ok = await send();
  } finally {
    if (!ok) {
      await conn
        .delete(lifecycleSends)
        .where(and(eq(lifecycleSends.userId, userId), eq(lifecycleSends.key, key)));
    }
  }
  return ok ? "sent" : "not_sent";
}

async function alreadyRecorded(userId: string, key: string, conn: Db): Promise<boolean> {
  const [row] = await conn
    .select({ one: sql<number>`1` })
    .from(lifecycleSends)
    .where(and(eq(lifecycleSends.userId, userId), eq(lifecycleSends.key, key)))
    .limit(1);
  if (row) return true;
  // Transitional: pre-backfill environments still hold the evidence only in comms_log.
  const [legacy] = await conn
    .select({ one: sql<number>`1` })
    .from(commsLog)
    .where(and(eq(commsLog.userId, userId), eq(commsLog.type, key)))
    .limit(1);
  return !!legacy;
}

// ── One tick's budget and dry run (spec-635 dec-8, t-10) ─────────────────────────────

/**
 * The state one lifecycle tick carries across its passes.
 *  - `remaining`: how many more emails this tick may send (LIFECYCLE_DAILY_SEND_LIMIT).
 *    Once it reaches 0, every further eligible person is deferred to a later tick, so a
 *    backlog drains over several days instead of going out as one batch.
 *  - `dryRun`: evaluate everything, send nothing and claim nothing, and count who would
 *    have been sent which email. Runs whether or not ACTIVATION_EMAILS_ENABLED is on,
 *    so the counts can be read before the flag is flipped.
 */
export interface LifecycleRun {
  readonly dryRun: boolean;
  remaining: number;
  /** Emails sent (or, in a dry run, that would be sent), by comms key. */
  readonly byKey: Record<string, number>;
  /** Eligible people left for a later tick because the budget ran out. */
  deferred: number;
}

/** The default per-tick cap when LIFECYCLE_DAILY_SEND_LIMIT is unset or invalid. */
export const DEFAULT_LIFECYCLE_DAILY_SEND_LIMIT = 50;

export function lifecycleDailySendLimit(): number {
  const n = Number.parseInt(process.env.LIFECYCLE_DAILY_SEND_LIMIT ?? "", 10);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_LIFECYCLE_DAILY_SEND_LIMIT;
}

export function newLifecycleRun(opts: { dryRun?: boolean; limit?: number } = {}): LifecycleRun {
  return { dryRun: !!opts.dryRun, remaining: opts.limit ?? lifecycleDailySendLimit(), byKey: {}, deferred: 0 };
}

export type RunSendResult = SendOnceResult | "would_send" | "deferred";

/**
 * sendOnce inside a tick's budget. With no run it is plain sendOnce. In a dry run it
 * applies the same once-only and unsubscribe checks and counts the would-be send.
 */
export async function sendWithinRun(
  run: LifecycleRun | undefined,
  userId: string,
  key: string,
  send: () => Promise<boolean>,
  conn: Db = db,
): Promise<RunSendResult> {
  if (!run) return sendOnce(userId, key, send, conn);
  if (await alreadyRecorded(userId, key, conn)) return "already_sent";
  if (run.remaining <= 0) {
    run.deferred++;
    return "deferred";
  }
  if (run.dryRun) {
    if (await isLifecycleEmailUnsubscribed(userId)) return "not_sent";
    run.remaining--;
    run.byKey[key] = (run.byKey[key] ?? 0) + 1;
    return "would_send";
  }
  const result = await sendOnce(userId, key, send, conn);
  if (result === "sent") {
    run.remaining--;
    run.byKey[key] = (run.byKey[key] ?? 0) + 1;
  }
  return result;
}

/**
 * spec-635 dec-8: record that `key` will never be sent to `userId` because they were
 * eligible during the pause and are now past the email's useful window. A no-op when a
 * row already exists, so a 'sent' or 'assumed' row is never overwritten.
 */
export async function markSkippedStale(userId: string, key: string, conn: Db = db): Promise<boolean> {
  const rows = await conn
    .insert(lifecycleSends)
    .values({ userId, key, status: "skipped_stale" })
    .onConflictDoNothing()
    .returning({ userId: lifecycleSends.userId });
  return rows.length > 0;
}
