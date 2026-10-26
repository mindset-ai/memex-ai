// spec-589 t-1 (dec-4, dec-1) — pausing a Spec: the acts, and the reads every surface
// builds on.
//
// A pause sits BESIDE the phase. It is advisory: it stops agents' work calls (dec-1's
// workable gate, t-4) until someone unpauses or proceeds, and never stops a person.
//
// ── Where the state lives (dec-4, option A′) ──
//
//   documents.paused_at      the fast flag — set while a pause is open, NULL otherwise.
//                            The resolver loads the whole row on every agent call, so
//                            the gate reads it for free.
//   spec_lifecycle_events    the who, the why and the history: one 'paused',
//                            'unpaused' or 'pause_overridden' row per act. Append-only,
//                            never swept, reason non-blank by CHECK (0149).
//
// The column and its journal row commit in ONE transaction inside mutate() [std-8].
// `recordLifecycleEvent` throws, so a failed journal insert fails the act and rolls the
// column back with it: the flag and the record can never disagree.
//
// ── The record reads in commit order ──
//
// Every act takes the Spec row lock FIRST (`SELECT … FOR UPDATE`, the first statement
// after tenant setup), then stamps ONE time with clock_timestamp() and uses it for both
// paused_at and the journal row's created_at. The journal's own default, now(), is the
// time the transaction BEGAN, not the time it got the row: two racing acts could then be
// recorded out of the order they committed — a proceed surviving a re-pause that
// committed after it, or paused_at set while the journal reads closed. Stamping after
// the lock means the later committer always carries the later time (review MEDIUM-1).
//
// ── What this module does NOT do ──
//
// Authorise. "Anyone in the Memex can pause or unpause" (c-8) is the ordinary write
// gate — org membership [std-4] — enforced where the call arrives (REST `requireMemexId`,
// the MCP / in-app agent write gate), like every other Spec edit. The service scopes
// every read and write to the named Memex, so a document outside it is a NotFoundError
// [std-7], never a write.

import { and, desc, eq, gt, inArray, sql, type SQL } from "drizzle-orm";
import { db, runWithMemexId } from "../db/connection.js";
import {
  documents,
  specLifecycleEvents,
  type Doc,
  type SpecLifecycleEvent,
} from "../db/schema.js";
import { NotFoundError, ValidationError } from "../types/errors.js";
import { resolveActorColumns } from "./actor.js";
import { recordLifecycleEvent } from "./lifecycle-journal.js";
import { mutate, type ChangeKey, type Mutated, type RequestCtx } from "./mutate.js";

/**
 * The longest reason a pause, unpause or proceed may carry — the same cap as the
 * archive reason and the supersession note. A reason is a pointer for the next person,
 * not a place to re-argue the Spec; the cap also bounds the agent header line (dec-5).
 */
export const PAUSE_REASON_MAX_LENGTH = 280;

/**
 * The ctx every act takes: a RequestCtx whose channel is REQUIRED [std-32]. A caller
 * that has not threaded its surface fails to compile, rather than being journaled under
 * a default. `reqCtx` (agent tools) and `actorCtx` (REST, via the session user) both
 * return this shape.
 */
export type PauseCtx = RequestCtx & { readonly channel: NonNullable<RequestCtx["channel"]> };

/** What a pause, unpause or proceed did. */
export interface PauseActResult {
  /** The Spec row after the act (for proceed, unchanged: the pause stays). */
  readonly doc: Doc;
  /**
   * The journal row the act wrote. `null` only when `unpauseSpec` found nothing to
   * end — the documented no-op, which writes nothing and emits nothing.
   */
  readonly event: SpecLifecycleEvent | null;
}

/** The latest pause of one document: who, when and why (dec-4). */
export interface PauseInfo {
  /** The std-32 display snapshot stamped at write; null when the act was unattributed. */
  readonly byName: string | null;
  /** When that `paused` row was written. A re-pause moves this; `paused_at` stays. */
  readonly at: Date;
  readonly reason: string;
}

/**
 * The two fields of a journal row `pausedDurationMs` reads. `kind` is a plain string so
 * rows read straight from spec_lifecycle_events (where it is `text`) can be passed in.
 */
export interface PauseJournalRow {
  readonly kind: string;
  readonly createdAt: Date;
}

type PauseAct = "pause" | "unpause" | "proceed";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// ── Validation, hoisted above every write [std-53] ──────────────────────────────

/** The trimmed reason, or a ValidationError. Every act needs one (dec-4). */
function validateReason(reason: string, act: PauseAct): string {
  const why = typeof reason === "string" ? reason.trim() : "";
  if (!why) {
    throw new ValidationError(
      `A ${act} needs a reason. It goes on the Spec's record with your name, so the next person knows why.`,
    );
  }
  if (why.length > PAUSE_REASON_MAX_LENGTH) {
    throw new ValidationError(
      `A ${act} reason must be ${PAUSE_REASON_MAX_LENGTH} characters or fewer (got ${why.length}).`,
    );
  }
  return why;
}

/**
 * The Spec an act targets, read within the named Memex. Another Memex's document, or
 * one that does not exist, is a NotFoundError [std-7]. Only Specs pause here: a
 * milestone is a `documents` row too, but its pause is its own act (spec-592:
 * services/milestones/pause.ts), which pauses its Specs through the in-transaction steps
 * below; it never comes through these entry points.
 */
async function findPausableSpec(memexId: string, docId: string): Promise<Doc> {
  const doc = await db.query.documents.findFirst({
    where: and(eq(documents.id, docId), eq(documents.memexId, memexId)),
  });
  if (!doc) throw new NotFoundError(`Document ${docId} not found`);
  if (doc.docType === "milestone") {
    // No Spec handle in this text: it reaches agents in arbitrary codebases [per std-22].
    throw new ValidationError(
      `${doc.handle} is a milestone, and a milestone is not paused as a Spec is: pause the milestone itself, which can pause its Specs with it.`,
    );
  }
  if (doc.docType !== "spec") {
    throw new ValidationError(`Only a Spec can be paused; ${doc.handle} is a ${doc.docType}.`);
  }
  return doc;
}

/**
 * Pause and proceed start or extend work on a Spec, which an archived Spec is not open
 * to. Unpause is deliberately NOT refused, so a pause left on an archived Spec can
 * still be cleared.
 */
function refuseArchived(doc: Doc, act: "pause" | "proceed"): void {
  if (doc.archivedAt) {
    throw new ValidationError(`${doc.handle} is archived, so it can't be ${act === "pause" ? "paused" : "worked on"}. Restore it first.`);
  }
}

/**
 * The first statement of every act's transaction: lock the Spec row, then take the
 * act's ONE timestamp — unless the caller already took it after its own locks (a
 * milestone pause stamps once for the milestone and every Spec it pauses). Stamped after
 * the lock, so it orders acts by commit (see the module header). Returned as text and
 * cast back in SQL so microseconds survive — a JS Date would round them away and let two
 * quick acts tie.
 */
async function lockSpecRow(tx: Tx, memexId: string, docId: string, at?: SQL): Promise<{ row: Doc; at: SQL }> {
  const [row] = await tx
    .select()
    .from(documents)
    .where(and(eq(documents.id, docId), eq(documents.memexId, memexId)))
    .for("update");
  if (!row) throw new NotFoundError(`Document ${docId} not found`);
  if (at) return { row, at };
  const [stamp] = (await tx.execute(sql`SELECT clock_timestamp()::text AS at`)) as unknown as Array<{ at: string }>;
  return { row, at: sql`${stamp!.at}::timestamptz` };
}

/** The one bus key every act emits: the Spec changed [std-8]. */
function updatedKey(memexId: string, doc: Doc, narrative: string, paused: boolean): ChangeKey {
  return {
    memexId,
    docId: doc.id,
    entity: "document",
    action: "updated",
    narrative,
    payload: { paused },
  };
}

/** WHO and HOW for a journal row [std-32]: the shape `journalActor` and the milestone's WriteActor share. */
export interface PauseJournalActor {
  readonly actorUserId: string | null;
  readonly actorName: string | null;
  readonly channel: PauseCtx["channel"];
}

/** WHO and HOW for the journal row [std-32], resolved before the transaction opens. */
async function journalActor(ctx: PauseCtx): Promise<PauseJournalActor> {
  const actor = await resolveActorColumns(ctx);
  return { actorUserId: actor.actorUserId, actorName: actor.actorName, channel: ctx.channel };
}

/**
 * Thrown inside unpause's transaction when the pause ended while it waited for the row
 * (a competing unpause committed first). Caught outside mutate(), so the act becomes the
 * same silent no-op as the pre-check path instead of emitting an `unpaused` event
 * attributed to someone whose act changed nothing. Never escapes this module.
 */
class NothingToUnpause extends Error {
  constructor(readonly doc: Doc) {
    super("nothing to unpause");
  }
}

/** The documented unpause no-op: nothing written, nothing emitted. */
function unpauseNoOp(ctx: PauseCtx, memexId: string, doc: Doc): Promise<Mutated<PauseActResult>> {
  // silent: nothing is written — the Spec already is what the call asks for, so there
  // is no change for any subscriber to see [std-8 §5, as restoreDoc].
  return mutate(ctx, updatedKey(memexId, doc, `unpaused ${doc.handle}`, false), async () => ({ doc, event: null }), {
    silent: true,
  });
}

// ── The in-transaction steps (spec-592 dec-5) ────────────────────────────────────
//
// A milestone pause pauses (or unpauses) its named Specs in ITS transaction, so each is an
// ordinary spec-589 pause: the same rows, the same rules. These two steps are those rules,
// and `pauseSpec` / `unpauseSpec` are thin wrappers around them.
//
// Why they live here though the milestone pause is their one outside caller (std-51 cl-4):
// the steps ARE spec-589's invariants — row lock first, one timestamp after the lock,
// COALESCE on a re-pause, the journal row in the same transaction — and spec-589 c-3
// reserves a Spec pause's meaning to spec-589. Moving them into the milestone module would
// give that meaning a second owner; copying them would let the two drift. The export widens
// this module's interface by the transaction parameter only. They are tested through
// `pauseSpec` and `pauseMilestone`, never directly (std-51 cl-7, cl-8).
//
// Each runs INSIDE its caller's mutate() callback and transaction, so the caller's mutate()
// emits the Spec's document/updated; a step never emits itself.

/** One Spec pause or unpause inside the caller's transaction. */
export interface SpecPauseStep {
  readonly memexId: string;
  readonly docId: string;
  /** The reason, already validated and trimmed by the caller. */
  readonly reason: string;
  readonly actor: PauseJournalActor;
  /**
   * The act's one timestamp, when the caller took it after its own locks. Omitted, the
   * step stamps clock_timestamp() itself after locking the Spec row.
   */
  readonly at?: SQL;
}

/**
 * Pause one Spec inside `tx`: lock its row, set paused_at (COALESCE keeps an open pause's
 * start) and write the `paused` journal row at the act's one time. An archived Spec is
 * refused. A Spec that is already paused gets a new row, as a re-pause; a caller that
 * should skip it checks first.
 */
export async function pauseSpecInTx(tx: Tx, step: SpecPauseStep): Promise<PauseActResult> {
  const { memexId, docId } = step;
  const { row: locked, at } = await lockSpecRow(tx, memexId, docId, step.at);
  refuseArchived(locked, "pause");
  // COALESCE keeps an open pause's start; a first pause's paused_at IS its journal row's time.
  const [row] = await tx
    .update(documents)
    .set({ pausedAt: sql`COALESCE(${documents.pausedAt}, ${at})` })
    .where(and(eq(documents.id, docId), eq(documents.memexId, memexId)))
    .returning();
  const event = await recordLifecycleEvent(
    { memexId, briefId: docId, kind: "paused", reason: step.reason, createdAt: at, ...step.actor },
    tx,
  );
  return { doc: row!, event };
}

/**
 * Unpause one Spec inside `tx`: lock its row, clear paused_at and write the `unpaused`
 * journal row. A Spec that is not paused (under the lock) is left alone: nothing is written
 * and `event` is null. An archived Spec CAN be unpaused, so the flag can be cleared.
 */
export async function unpauseSpecInTx(tx: Tx, step: SpecPauseStep): Promise<PauseActResult> {
  const { memexId, docId } = step;
  const { row: locked, at } = await lockSpecRow(tx, memexId, docId, step.at);
  if (!locked.pausedAt) return { doc: locked, event: null };
  const [row] = await tx
    .update(documents)
    .set({ pausedAt: null })
    .where(and(eq(documents.id, docId), eq(documents.memexId, memexId)))
    .returning();
  const event = await recordLifecycleEvent(
    { memexId, briefId: docId, kind: "unpaused", reason: step.reason, createdAt: at, ...step.actor },
    tx,
  );
  return { doc: row!, event };
}

// ── The three acts ──────────────────────────────────────────────────────────────

/**
 * Pause a Spec, with a reason (ac-1, ac-12).
 *
 * Sets `paused_at` and writes a `paused` journal row in one transaction. Re-pausing an
 * already-paused Spec keeps the original `paused_at` (the pause is still the same
 * interval, ac-14) and adds a row carrying the new reason, which every reader then
 * shows as the latest. A Spec in any phase can be paused; the phase never moves. An
 * archived Spec is refused.
 */
export async function pauseSpec(
  memexId: string,
  docId: string,
  reason: string,
  ctx: PauseCtx,
): Promise<Mutated<PauseActResult>> {
  const why = validateReason(reason, "pause");
  return runWithMemexId(memexId, async () => {
    const doc = await findPausableSpec(memexId, docId);
    refuseArchived(doc, "pause");
    const actor = await journalActor(ctx);
    return mutate(ctx, updatedKey(memexId, doc, `paused ${doc.handle}`, true), () =>
      db.transaction((tx) => pauseSpecInTx(tx, { memexId, docId: doc.id, reason: why, actor })),
    );
  });
}

/**
 * End a pause, with a reason (ac-1, ac-12).
 *
 * Clears `paused_at` and writes an `unpaused` journal row in one transaction. On a
 * Spec that is not paused — including one whose pause ended while this call waited for
 * the row — it is a no-op: it writes nothing, emits nothing, and returns `event: null`.
 * The reason is still validated first, so a bad call is refused the same way whatever
 * state the Spec is in. An archived Spec CAN be unpaused, so the flag can be cleared.
 */
export async function unpauseSpec(
  memexId: string,
  docId: string,
  reason: string,
  ctx: PauseCtx,
): Promise<Mutated<PauseActResult>> {
  const why = validateReason(reason, "unpause");
  return runWithMemexId(memexId, async () => {
    const doc = await findPausableSpec(memexId, docId);
    if (!doc.pausedAt) return unpauseNoOp(ctx, memexId, doc);
    const actor = await journalActor(ctx);
    try {
      return await mutate(ctx, updatedKey(memexId, doc, `unpaused ${doc.handle}`, false), () =>
        db.transaction(async (tx) => {
          const result = await unpauseSpecInTx(tx, { memexId, docId: doc.id, reason: why, actor });
          // The pause ended while this call waited for the row: nothing was written.
          if (!result.event) throw new NothingToUnpause(result.doc);
          return result;
        }),
      );
    } catch (err) {
      // The transaction rolled back having written nothing; answer as the no-op it was.
      if (err instanceof NothingToUnpause) return unpauseNoOp(ctx, memexId, err.doc);
      throw err;
    }
  });
}

/**
 * Carry on with the pause in place (dec-1's `proceed`).
 *
 * Writes a `pause_overridden` row and changes no column: the pause stays on the Spec,
 * so people and every agent response still see it. From then on the workable gate lets
 * this caller's agent work through until the Spec is paused again (`hasPauseOverride`).
 * Refused on a Spec that is not paused — an override of nothing would inflate the
 * record (ac-8) — and on an archived Spec.
 *
 * It still emits document/updated (c-4): the write is tenancy-scoped, so std-8 requires
 * it, the same as `overrideDoneGate`, which also writes only a journal row.
 */
export async function proceedPausedSpec(
  memexId: string,
  docId: string,
  reason: string,
  ctx: PauseCtx,
): Promise<Mutated<PauseActResult>> {
  const why = validateReason(reason, "proceed");
  return runWithMemexId(memexId, async () => {
    const doc = await findPausableSpec(memexId, docId);
    refuseArchived(doc, "proceed");
    if (!doc.pausedAt) throw notPausedError(doc.handle);
    const actor = await journalActor(ctx);
    return mutate(ctx, updatedKey(memexId, doc, `proceeded on paused ${doc.handle}`, true), () =>
      db.transaction(async (tx) => {
        // Under the row lock: an unpause or archive that committed while this call
        // waited is seen here, and the proceed is refused rather than recorded.
        const { row, at } = await lockSpecRow(tx, memexId, doc.id);
        refuseArchived(row, "proceed");
        if (!row.pausedAt) throw notPausedError(doc.handle);
        const event = await recordLifecycleEvent(
          { memexId, briefId: doc.id, kind: "pause_overridden", reason: why, createdAt: at, ...actor },
          tx,
        );
        return { doc: row, event };
      }),
    );
  });
}

function notPausedError(handle: string): ValidationError {
  return new ValidationError(
    `${handle} is not paused, so there is nothing to proceed past. Go ahead without calling proceed.`,
  );
}

// ── Reads ───────────────────────────────────────────────────────────────────────

/**
 * The latest `paused` row per document — who paused it, when and why — in ONE query
 * for a whole set (dec-4; ac-13; std-39 cl-5). Built like `successorHandlesByDoc`.
 *
 * Pass only the ids whose `paused_at` is set: the latest `paused` row of a Spec that
 * has since been unpaused is history, not a pause. An empty list returns an empty map
 * and runs no query, so a board with nothing paused pays nothing. Documents with no
 * `paused` row, or outside `memexId`, are simply absent from the map.
 *
 * `DISTINCT ON (brief_id) … ORDER BY brief_id, created_at DESC, id DESC` rides
 * spec_lifecycle_events_brief_id_created_at_idx (0149).
 */
export async function latestPauseByDoc(
  memexId: string,
  docIds: readonly string[],
): Promise<Map<string, PauseInfo>> {
  const ids = [...new Set(docIds)];
  if (ids.length === 0) return new Map();
  const rows = await runWithMemexId(memexId, async () =>
    db
      .selectDistinctOn([specLifecycleEvents.briefId], {
        briefId: specLifecycleEvents.briefId,
        byName: specLifecycleEvents.actorName,
        at: specLifecycleEvents.createdAt,
        reason: specLifecycleEvents.reason,
      })
      .from(specLifecycleEvents)
      .where(
        and(
          eq(specLifecycleEvents.memexId, memexId),
          inArray(specLifecycleEvents.briefId, ids),
          eq(specLifecycleEvents.kind, "paused"),
        ),
      )
      // id breaks an exact created_at tie, so the pick is deterministic run to run.
      .orderBy(specLifecycleEvents.briefId, desc(specLifecycleEvents.createdAt), desc(specLifecycleEvents.id)),
  );
  return new Map(
    rows.flatMap((r) => (r.briefId ? [[r.briefId, { byName: r.byName, at: r.at, reason: r.reason }] as const] : [])),
  );
}

/**
 * Has this user proceeded past the Spec's CURRENT pause? (dec-1's override scope.)
 *
 * True when a `pause_overridden` row by `userId` was written after the latest `paused`
 * row. So a proceed holds across that person's sessions and threads, and on every
 * surface (an override made in the web app counts for their agents too), until the
 * Spec is paused again — a re-pause with a new reason included. Other people's agents
 * still stop. Keyed to the person, not the session, because spec-510's session key can
 * be undefined.
 *
 * The gate calls this only when `paused_at` is set. One query on the existing
 * (brief_id, created_at) index; no user (an unattributed caller) is never overridden.
 */
export async function hasPauseOverride(
  memexId: string,
  docId: string,
  userId: string | null | undefined,
): Promise<boolean> {
  if (!userId) return false;
  // The floor is '-infinity' when no `paused` row exists (a flag set with nothing on
  // the record): `created_at > NULL` would match nothing, leaving a caller with no way
  // past a pause that proceed was written for (spec-589 t-4 review L2).
  const latestPause = sql`COALESCE((
    SELECT max(p.created_at) FROM spec_lifecycle_events p
    WHERE p.memex_id = ${memexId} AND p.brief_id = ${docId} AND p.kind = 'paused'
  ), '-infinity'::timestamptz)`;
  const [hit] = await runWithMemexId(memexId, async () =>
    db
      .select({ id: specLifecycleEvents.id })
      .from(specLifecycleEvents)
      .where(
        and(
          eq(specLifecycleEvents.memexId, memexId),
          eq(specLifecycleEvents.briefId, docId),
          eq(specLifecycleEvents.kind, "pause_overridden"),
          eq(specLifecycleEvents.actorUserId, userId),
          gt(specLifecycleEvents.createdAt, latestPause),
        ),
      )
      .limit(1),
  );
  return Boolean(hit);
}

/**
 * The total time a Spec spent paused, in milliseconds, from its journal rows (ac-14).
 *
 * Sums the gaps between each `paused` row that opens a pause and the next `unpaused`
 * row. A `paused` row inside an open pause (a re-pause with a new reason) does not
 * reset the interval; an `unpaused` row with nothing open adds nothing; every other
 * kind, `pause_overridden` included, is ignored. An open pause counts up to `now`, and
 * never below zero. Rows may come in any order; the input is not modified.
 *
 * Pure, so milestone history (spec-592) can apply it to rows it already holds.
 */
export function pausedDurationMs(rows: readonly PauseJournalRow[], now: Date): number {
  const ordered = [...rows]
    .filter((r) => r.kind === "paused" || r.kind === "unpaused")
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

  const { total, openedAt } = ordered.reduce<{ total: number; openedAt: number | null }>(
    (acc, r) => {
      const at = r.createdAt.getTime();
      if (r.kind === "paused") {
        return acc.openedAt === null ? { ...acc, openedAt: at } : acc;
      }
      return acc.openedAt === null ? acc : { total: acc.total + (at - acc.openedAt), openedAt: null };
    },
    { total: 0, openedAt: null },
  );

  return openedAt === null ? total : total + Math.max(0, now.getTime() - openedAt);
}
