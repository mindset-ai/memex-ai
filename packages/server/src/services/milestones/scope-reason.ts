// spec-590 t-25 (dec-15, dec-16; ac-48, ac-50) — a scope change recorded without a
// reason can be given one later, from the milestone page's Scope changes list.
// spec-593 t-2 (dec-5, dec-6; ac-11, ac-17) — and from MCP's `milestone reason` (t-4),
// through this same write: it stays the ONLY reason write.
// spec-608 t-4 (dec-4; ac-11, ac-17) — and a need_edited row (a need section edited after
// Start, need-edits.ts) takes its reason here too, the same way; it has no move pair.
//
// A Spec joins or leaves a milestone by any tag write (MCP, the TagPicker, REST attach),
// and only the page's "Move here" demands a reason (dec-15). So a spec_joined /
// spec_left row can carry none, and so can a spec_archived (a plain archive; won't do
// always carries one). This write explains it after the fact. It sets `reason` and stamps
// who added it, when, and through which surface in the row's own reason_added_* columns
// (0168; 0176's reason_added_channel: rest_ui from the page, mcp from an agent). The
// row's actor, channel, kind, values and created_at stay the scope change's own (std-32),
// and no new milestone_events row is written: adding a reason is not a scope change.
//
// A MOVE (spec-593 dec-4, dec-6). A move is one tag write that records a spec_left here
// and a spec_joined on another milestone: same Spec, same created_at (done-record.ts's
// pairing). It asks once, on the milestone the Spec left, and a reason given there is
// written onto BOTH rows by the same conditional UPDATE, so both milestones read it. A
// joining row that already has a reason keeps it: the UPDATE only fills a NULL. The join
// side given a reason directly writes that row alone, as before.
//
// CONCURRENCY. The write is one conditional UPDATE — `WHERE reason IS NULL` on the row
// of this milestone, in this Memex, of a reason-taking kind (plus the paired row of a
// move) — and whether the named row came back decides: two adds racing on one event give
// exactly one winner and a 409 for the other, never a read-then-write gap. A loser's
// UPDATE that filled only the pair is rolled back by the refusal it throws.
//
// LOCKS (std-39 cl-2). The milestone row is locked first (lockMilestone, FOR NO KEY
// UPDATE), the same lock every milestone write takes before it touches milestone_events.
// A move's reason touches two milestones, so both milestones rows are locked, in
// documents.id order — the module's one order for two — so two moves in opposite
// directions answered at once queue rather than deadlock. Which milestone the pair is on
// is read first, outside the transaction: the pairing columns (Spec, created_at, kind,
// milestone) never change after the insert, so that read cannot go stale; only the pair's
// reason can, and the UPDATE re-checks it under the locks. mutate() emits a key list fixed
// before the write, sized by that read, so when the UPDATE misses the pair the attempt is
// rolled back (PairMissed) and run once more without it: no milestone/updated, and so no
// activity_log line, ever names a milestone nothing was written on (std-8, std-32).
//
// REFUSALS. Switch off → the fixed not-found (assertMilestonesEnabled). Unknown or
// archived milestone, or an event that is not this milestone's in this Memex (another
// milestone's, another Memex's, none, not a UUID) → the same not-found (std-7). Another
// kind → 400. A reason already there → 409 SCOPE_REASON_EXISTS_CODE, which is also what
// the race's loser gets. A blank, overlong or control-character reason → 400
// (cleanMoveReason's rules), hoisted before anything runs (std-53 cl-9). A caller with no
// actor to attribute, or no channel, → refused before anything runs (std-32).

import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { SCOPE_REASON_EXISTS_CODE } from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import { documents, milestoneEvents, milestones } from "../../db/schema.js";
import { ConflictError, NotFoundError, ValidationError } from "../../types/errors.js";
import { mutate, type ChangeKey, type Mutated, type RequestCtx } from "../mutate.js";
import { isUuid } from "../shared/identifiers.js";
import { cleanMoveReason } from "./membership.js";
import { historyColumns, toHistoryEvent, type MilestoneHistoryEvent } from "./reads.js";
import { assertMilestonesEnabled } from "./switch.js";
import { lockMilestone, resolveWriteActor, type Tx } from "./write-context.js";

// spec-608 dec-4: a need section edited after Start (need-edits.ts) asks for a reason too,
// and takes one here like any other change; it has no move pair.
const REASON_KINDS = ["spec_joined", "spec_left", "spec_archived", "need_edited"] as const;

interface MilestoneRef {
  readonly id: string;
  readonly handle: string;
}

/** A milestone this write touched, and its event as the history reads it. */
export interface ScopeChangeReasonRow {
  readonly milestone: MilestoneRef;
  readonly event: MilestoneHistoryEvent;
}

/**
 * What adding a reason returns: the milestone and the event named, and, for the leaving
 * row of a move, the paired spec_joined on the other milestone that got the same reason
 * (null when there is no pair, or the pair already had a reason of its own).
 */
export interface ScopeChangeReasonAdded extends ScopeChangeReasonRow {
  readonly paired: ScopeChangeReasonRow | null;
}

/** The joining row of a move whose leaving row is being explained. */
interface MovePair {
  readonly eventId: string;
  readonly milestoneId: string;
  /** The named event's own milestone, so the two locks can be taken in id order. */
  readonly ownMilestoneId: string;
}

function eventNotFound(milestoneHandle: string): NotFoundError {
  return new NotFoundError(`Scope change not found on ${milestoneHandle}`);
}

/** The reason to write: required here, so no reason is a refusal, not a no-op. */
function requiredReason(raw: unknown): string {
  const reason = cleanMoveReason(raw);
  if (reason === null) {
    throw new ValidationError("Say why: 'reason' must be non-blank text");
  }
  return reason;
}

/**
 * The reason-less spec_joined paired with reason-less spec_left `eventId` of milestone
 * `handle`, or null when the event is not such a leave (another kind, a reason already
 * there, another milestone's, none) or has no pair. One PK lookup plus one probe of
 * milestone_events_spec_id_idx (std-39 cl-18). A read only: whatever it misses, the
 * UPDATE still refuses with the right error.
 */
async function findMovePair(memexId: string, handle: string, eventId: string): Promise<MovePair | null> {
  const rows = (await db.execute(sql`
    SELECT j.id AS "eventId", j.milestone_id AS "milestoneId", e.milestone_id AS "ownMilestoneId"
      FROM milestone_events e
      JOIN documents d
        ON d.id = e.milestone_id AND d.memex_id = e.memex_id
       AND d.doc_type = 'milestone' AND d.handle = ${handle}
      JOIN LATERAL (
            SELECT o.id, o.milestone_id
              FROM milestone_events o
             WHERE o.memex_id = e.memex_id
               AND o.kind = 'spec_joined'
               AND o.spec_id = e.spec_id
               AND o.created_at = e.created_at
               AND o.milestone_id IS NOT NULL
               AND o.milestone_id IS DISTINCT FROM e.milestone_id
               AND o.reason IS NULL
             ORDER BY o.id DESC
             LIMIT 1
           ) j ON TRUE
     WHERE e.id = ${eventId}::uuid
       AND e.memex_id = ${memexId}::uuid
       AND e.kind = 'spec_left'
       AND e.spec_id IS NOT NULL
       AND e.reason IS NULL`)) as unknown as MovePair[];
  return rows[0] ?? null;
}

/**
 * The other milestone of a move, locked FOR NO KEY UPDATE like lockMilestone, found by id.
 * Archived or not: its history still reads through the tag (as recordScopeChange writes
 * it), so its row of the move gets the reason all the same. Null when it is gone.
 */
async function lockPairMilestone(tx: Tx, memexId: string, milestoneId: string): Promise<MilestoneRef | null> {
  const [row] = await tx
    .select({ id: milestones.documentId, handle: documents.handle })
    .from(milestones)
    .innerJoin(documents, and(eq(documents.id, milestones.documentId), eq(documents.memexId, milestones.memexId)))
    .where(and(eq(milestones.memexId, memexId), eq(milestones.documentId, milestoneId)))
    .for("no key update", { of: milestones });
  return row ?? null;
}

/** Both milestones of a move, locked in documents.id order (std-39 cl-2); one when no pair. */
async function lockTouched(
  tx: Tx,
  memexId: string,
  handle: string,
  pair: MovePair | null,
): Promise<{ m: MilestoneRef; other: MilestoneRef | null }> {
  if (!pair) return { m: await lockMilestone(tx, memexId, handle), other: null };
  if (pair.milestoneId < pair.ownMilestoneId) {
    const other = await lockPairMilestone(tx, memexId, pair.milestoneId);
    return { m: await lockMilestone(tx, memexId, handle), other };
  }
  const m = await lockMilestone(tx, memexId, handle);
  return { m, other: await lockPairMilestone(tx, memexId, pair.milestoneId) };
}

/** Why the UPDATE missed the named row, read after the fact (the write itself never reads first). */
async function refusalFor(tx: Tx, memexId: string, milestoneId: string, handle: string, eventId: string): Promise<Error> {
  const [row] = await tx
    .select({ kind: milestoneEvents.kind, reason: milestoneEvents.reason })
    .from(milestoneEvents)
    .where(
      and(
        eq(milestoneEvents.id, eventId),
        eq(milestoneEvents.memexId, memexId),
        eq(milestoneEvents.milestoneId, milestoneId),
      ),
    );
  if (!row) return eventNotFound(handle);
  if (!(REASON_KINDS as readonly string[]).includes(row.kind)) {
    return new ValidationError(
      `Only a Spec joining or leaving ${handle}, or archived, or an edit to its need, takes a reason added later; this entry is '${row.kind}'.`,
    );
  }
  // The stored reason on one line, a `"` made `'`: shown verbatim (MCP "Refused:", the page's
  // dialog), it must not be able to close the quote or start a line of its own.
  const shown = (row.reason ?? "").replace(/[\s\u0085]+/g, " ").trim().replace(/"/g, "'");
  return new ConflictError(`This scope change already has a reason: "${shown}".`, SCOPE_REASON_EXISTS_CODE);
}

const KIND_WORDS: Readonly<Record<string, string>> = {
  spec_joined: "joining",
  spec_left: "leaving",
  spec_archived: "archived on",
  need_edited: "edited on",
};

/** What the reason explains, in the activity line: the Spec, or the need section edited (its title as recorded). */
function subject(event: MilestoneHistoryEvent | null): string {
  if (event?.kind !== "need_edited") return event?.specHandle ?? "a Spec";
  const title = (event.toValue as { title?: unknown } | null)?.title;
  return typeof title === "string" ? `the need section "${title}"` : "a need section";
}

/** milestone/updated on one touched milestone's document (std-8). */
function updatedKey(memexId: string, milestone: MilestoneRef, event: MilestoneHistoryEvent | null): ChangeKey {
  const kind = event?.kind ?? "spec_joined";
  return {
    memexId,
    docId: milestone.id,
    entity: "milestone",
    action: "updated",
    payload: { handle: milestone.handle, changed: ["scope_change_reason"], spec: event?.specHandle ?? null, kind },
    narrative: `added a reason to ${subject(event)} ${KIND_WORDS[kind] ?? "on"} ${milestone.handle}`,
  };
}

/**
 * Give a reason-less spec_joined / spec_left / spec_archived / need_edited event of milestone
 * `milestoneHandle` a reason, attributed to the ctx's actor with the time it was added
 * (dec-16) and the ctx's channel (spec-593 dec-5). For the leaving row of a move, the
 * paired spec_joined on the other milestone gets the same reason in the same UPDATE.
 * Emits milestone/updated on each milestone touched; writes no new history row.
 */
export async function addScopeChangeReason(
  ctx: RequestCtx,
  memexId: string,
  milestoneHandle: string,
  eventId: string,
  rawReason: unknown,
): Promise<Mutated<ScopeChangeReasonAdded>> {
  const reason = requiredReason(rawReason);
  return runWithMemexId(memexId, async () => {
    await assertMilestonesEnabled(memexId);
    // A junk id names no event anywhere: the same not-found as an unknown UUID, refused
    // after the switch but before any transaction is opened or lock taken (std-7).
    if (!isUuid(eventId)) throw eventNotFound(milestoneHandle);
    const actor = await resolveWriteActor(ctx);
    if (actor.actorUserId === null || actor.actorName === null) {
      throw new Error("Adding a reason needs an attributable actor on the RequestCtx (std-32); none was resolved.");
    }
    const write: ReasonWrite = {
      ctx,
      memexId,
      milestoneHandle,
      eventId,
      reason,
      stamp: { reasonAddedByUserId: actor.actorUserId, reasonAddedByName: actor.actorName, reasonAddedChannel: actor.channel },
    };
    try {
      return await writeReason(write, await findMovePair(memexId, milestoneHandle, eventId));
    } catch (err) {
      if (!(err instanceof PairMissed)) throw err;
    }
    // The pair gained a reason of its own (or lost its milestone) between the read and the
    // locks, and that attempt rolled back: read again, which now finds no pair, and write
    // the one row, emitting for its milestone alone. A pair never loses a reason, so a
    // second miss cannot happen; if it did, PairMissed surfaces as the error it is.
    return writeReason(write, await findMovePair(memexId, milestoneHandle, eventId));
  });
}

/** One reason write's inputs, validated and attributed before any transaction opens. */
interface ReasonWrite {
  readonly ctx: RequestCtx;
  readonly memexId: string;
  readonly milestoneHandle: string;
  readonly eventId: string;
  readonly reason: string;
  readonly stamp: {
    readonly reasonAddedByUserId: string;
    readonly reasonAddedByName: string;
    readonly reasonAddedChannel: string;
  };
}

/**
 * Thrown inside the transaction when the pair read before it named a joining row the
 * UPDATE then did not write. It rolls the attempt back, so no milestone/updated is
 * emitted for a milestone nothing was written on (std-8, std-32): mutate() emits a key
 * list fixed before the write, sized by that read. Private: the caller retries once.
 */
class PairMissed extends Error {
  constructor() {
    super("The move's other row changed while its reason was being written; nothing was saved. Try again.");
  }
}

/** The write itself: lock, one conditional UPDATE, one milestone/updated per milestone written. */
async function writeReason(w: ReasonWrite, pair: MovePair | null): Promise<Mutated<ScopeChangeReasonAdded>> {
  const { ctx, memexId, milestoneHandle, eventId, reason, stamp } = w;
  const keys = [
    (r: ScopeChangeReasonAdded) => updatedKey(memexId, r.milestone, r.event),
    // Only sized in when the pair read found one; PairMissed guarantees `paired` is then set.
    ...(pair ? [(r: ScopeChangeReasonAdded) => updatedKey(memexId, r.paired!.milestone, r.paired!.event)] : []),
  ];
  return mutate(ctx, keys, () =>
    db.transaction(async (tx): Promise<ScopeChangeReasonAdded> => {
      const { m, other } = await lockTouched(tx, memexId, milestoneHandle, pair);
      const named = and(eq(milestoneEvents.id, eventId), eq(milestoneEvents.milestoneId, m.id));
      const target =
        pair && other
          ? or(
              named,
              and(
                eq(milestoneEvents.id, pair.eventId),
                eq(milestoneEvents.milestoneId, other.id),
                eq(milestoneEvents.kind, "spec_joined"),
              ),
            )
          : named;
      const rows = await tx
        .update(milestoneEvents)
        // The DB clock, as created_at and Start's started_at use, so reason_added_at
        // never reads earlier than the row's own created_at through app-clock skew. It
        // is the transaction's start time, so both rows of a move share it.
        .set({ reason, ...stamp, reasonAddedAt: sql`now()` })
        .where(
          and(
            eq(milestoneEvents.memexId, memexId),
            inArray(milestoneEvents.kind, [...REASON_KINDS]),
            isNull(milestoneEvents.reason),
            target,
          ),
        )
        .returning(historyColumns);
      const own = rows.find((r) => r.id === eventId);
      // Throwing rolls back the pair's row too, if this UPDATE filled it.
      if (!own) throw await refusalFor(tx, memexId, m.id, m.handle, eventId);
      const joined = other ? rows.find((r) => r.id === pair?.eventId) : undefined;
      if (pair && !(other && joined)) throw new PairMissed();
      return {
        milestone: { id: m.id, handle: m.handle },
        event: toHistoryEvent(own),
        paired: other && joined ? { milestone: other, event: toHistoryEvent(joined) } : null,
      };
    }),
  );
}
