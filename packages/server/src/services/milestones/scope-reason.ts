// spec-590 t-25 (dec-15, dec-16; ac-48, ac-50) — a scope change recorded without a
// reason can be given one later, from the milestone page's Scope changes list.
//
// A Spec joins or leaves a milestone by any tag write (MCP, the TagPicker, REST attach),
// and only the page's "Move here" demands a reason (dec-15). So a spec_joined /
// spec_left row can carry none; this write explains it after the fact. It sets `reason`
// on that ONE row and stamps who added it and when in the row's own reason_added_*
// columns (0168). The row's actor, channel, kind, values and created_at stay the scope
// change's own, and no new milestone_events row is written: adding a reason is not a
// scope change.
//
// CONCURRENCY. The write is one conditional UPDATE — `WHERE reason IS NULL` on the row
// of this milestone, in this Memex, of a scope-change kind — and its row count decides:
// two adds racing on one event give exactly one winner, never a read-then-write gap.
// The milestone row is locked first (lockMilestone, FOR NO KEY UPDATE), the same lock
// every milestone write takes before it touches milestone_events, so the lock order is
// the module's one order (std-39 cl-2). Only when the UPDATE matched nothing does a
// read say why, and that read changes nothing.
//
// REFUSALS. Switch off → the fixed not-found (assertMilestonesEnabled). Unknown or
// archived milestone, or an event that is not this milestone's in this Memex (another
// milestone's, another Memex's, none, not a UUID) → the same not-found (std-7). Another
// kind → 400. A reason already there → 409, which is also what the race's loser gets.
// A blank, overlong or control-character reason → 400 (cleanMoveReason's rules).
// A caller with no actor to attribute → refused before anything runs (std-32).

import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { SCOPE_REASON_EXISTS_CODE } from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import { milestoneEvents } from "../../db/schema.js";
import { ConflictError, NotFoundError, ValidationError } from "../../types/errors.js";
import { mutate, type Mutated, type RequestCtx } from "../mutate.js";
import { isUuid } from "../shared/identifiers.js";
import { cleanMoveReason } from "./membership.js";
import { historyColumns, toHistoryEvent, type MilestoneHistoryEvent } from "./reads.js";
import { assertMilestonesEnabled } from "./switch.js";
import { lockMilestone, resolveWriteActor, type Tx } from "./write-context.js";

const SCOPE_CHANGE_KINDS = ["spec_joined", "spec_left"] as const;

/** What adding a reason returns: the milestone and the event as the history reads it. */
export interface ScopeChangeReasonAdded {
  readonly milestone: { readonly id: string; readonly handle: string };
  readonly event: MilestoneHistoryEvent;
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

/** Why the UPDATE matched nothing, read after the fact (the write itself never reads first). */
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
  if (!(SCOPE_CHANGE_KINDS as readonly string[]).includes(row.kind)) {
    return new ValidationError(
      `Only a Spec joining or leaving ${handle} takes a reason added later; this entry is '${row.kind}'.`,
    );
  }
  return new ConflictError(`This scope change already has a reason: "${row.reason ?? ""}".`, SCOPE_REASON_EXISTS_CODE);
}

/**
 * Give a reason-less spec_joined / spec_left event of milestone `milestoneHandle` a
 * reason, attributed to the ctx's actor with the time it was added (dec-16). Emits
 * milestone/updated on the milestone's document; writes no new history row.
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
    const stamp = { reasonAddedByUserId: actor.actorUserId, reasonAddedByName: actor.actorName };
    return mutate(
      ctx,
      (r: ScopeChangeReasonAdded) => ({
        memexId,
        docId: r.milestone.id,
        entity: "milestone",
        action: "updated",
        payload: {
          handle: r.milestone.handle,
          changed: ["scope_change_reason"],
          spec: r.event.specHandle,
          kind: r.event.kind,
        },
        narrative: `added a reason to ${r.event.specHandle ?? "a Spec"} ${r.event.kind === "spec_joined" ? "joining" : "leaving"} ${r.milestone.handle}`,
      }),
      () =>
        db.transaction(async (tx): Promise<ScopeChangeReasonAdded> => {
          const m = await lockMilestone(tx, memexId, milestoneHandle);
          const [row] = await tx
            .update(milestoneEvents)
            // The DB clock, as created_at and Start's started_at use, so reason_added_at
            // never reads earlier than the row's own created_at through app-clock skew.
            .set({ reason, ...stamp, reasonAddedAt: sql`now()` })
            .where(
              and(
                eq(milestoneEvents.id, eventId),
                eq(milestoneEvents.memexId, memexId),
                eq(milestoneEvents.milestoneId, m.id),
                inArray(milestoneEvents.kind, [...SCOPE_CHANGE_KINDS]),
                isNull(milestoneEvents.reason),
              ),
            )
            .returning(historyColumns);
          if (!row) throw await refusalFor(tx, memexId, m.id, m.handle, eventId);
          return { milestone: { id: m.id, handle: m.handle }, event: toHistoryEvent(row) };
        }),
    );
  });
}
