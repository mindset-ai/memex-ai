// spec-591 dec-7, dec-8, dec-9 — accepting a milestone AC (business acceptance by a
// person), with an optional exception and note, and withdrawing that acceptance.
//
// THE COLUMNS. An AC is accepted when `accepted_at` is set, and accepted with an
// exception when `exception` is set too (milestone_acs_exception_accepted backs it).
// `accepted_by` is a display snapshot of the accepter (as on `acs`); `note` is the
// accepter's optional note. The std-32 columns record the last writer.
//
// THE HISTORY (dec-8). Accept writes `ac_accepted` with the AC's seq and statement and
// the four values in to_value. Withdraw first copies the four values into the
// `ac_acceptance_withdrawn` row's from_value, then clears them, in one transaction, so no
// acceptance is ever lost: an AC accepted by one person, withdrawn and re-accepted by
// another keeps both acceptances in its history.
//
// WHO (dec-5). Anyone with write access to the Memex (the route's check); the server
// never checks the owner. Accepting is an attestation, so it must name a person: an
// unattributed ctx is refused. There is no MCP path to this function (people only).
//
// REFUSED, before anything is written (std-53: validation hoisted): invalid input; the
// switch off; a milestone that is absent, archived or another Memex's, or an AC it lacks
// (std-7: one not-found); a Done milestone (assertNotDone, dec-9); accepting an AC that
// is already accepted (withdraw it first, so each acceptance is its own history row); and
// withdrawing one that is not.
//
// LOCKS: the milestones row FOR NO KEY UPDATE (lockMilestone), then one UPDATE of the
// milestone_acs row. Never a documents row (std-39 cl-2).

import { and, eq, sql } from "drizzle-orm";
import { MILESTONE_AC_EXCEPTION_MAX } from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import { milestoneAcs, milestoneEvents, type MilestoneAc } from "../../db/schema.js";
import { ConflictError, ValidationError } from "../../types/errors.js";
import { mutate, type Mutated, type RequestCtx } from "../mutate.js";
import { assertMilestonesEnabled } from "./switch.js";
import { assertNotDone, eventRow, lockMilestone, resolveWriteActor } from "./write-context.js";
import { assertAttributed, cleanAcSeq, cleanAcText, findMilestoneAc } from "./ac-write-context.js";

/** What to do to a milestone AC's acceptance. */
export type AcceptanceChange =
  | { readonly kind: "accept"; readonly exception?: string | null; readonly note?: string | null }
  | { readonly kind: "withdraw" };

/** An acceptance as it stands on the row (and as the history rows carry it). */
export interface MilestoneAcAcceptanceValue {
  readonly by: string | null;
  readonly at: Date;
  readonly exception: string | null;
  readonly note: string | null;
}

export interface MilestoneAcAcceptance {
  readonly milestoneId: string;
  readonly milestoneHandle: string;
  readonly acId: string;
  readonly seq: number;
  /** `ac-N`. */
  readonly handle: string;
  /** The acceptance after the write: null once withdrawn. */
  readonly acceptance: MilestoneAcAcceptanceValue | null;
}

type CleanChange =
  | { readonly kind: "accept"; readonly exception: string | null; readonly note: string | null }
  | { readonly kind: "withdraw" };

function cleanChange(raw: unknown): CleanChange {
  const kind = (raw as { kind?: unknown } | null)?.kind;
  if (kind === "withdraw") return { kind };
  if (kind !== "accept") throw new ValidationError('An acceptance change is { kind: "accept" } or { kind: "withdraw" }');
  const change = raw as { exception?: unknown; note?: unknown };
  // A blank exception is refused rather than dropped: someone meant to state one.
  if (typeof change.exception === "string" && change.exception.trim().length === 0) {
    throw new ValidationError("An exception cannot be empty: leave it out to accept without one");
  }
  return {
    kind,
    exception: cleanAcText(change.exception, "An exception", MILESTONE_AC_EXCEPTION_MAX),
    note: cleanAcText(change.note, "An acceptance note", MILESTONE_AC_EXCEPTION_MAX),
  };
}

/** The history row's value: the AC and its acceptance (dec-8), times as ISO strings. */
function acceptanceValue(ac: MilestoneAc) {
  return {
    ac: `ac-${ac.seq}`,
    seq: ac.seq,
    statement: ac.statement,
    acceptedBy: ac.acceptedBy,
    acceptedAt: ac.acceptedAt ? ac.acceptedAt.toISOString() : null,
    exception: ac.exception,
    note: ac.note,
  };
}

function resultOf(m: { id: string; handle: string }, ac: MilestoneAc): MilestoneAcAcceptance {
  return {
    milestoneId: m.id,
    milestoneHandle: m.handle,
    acId: ac.id,
    seq: ac.seq,
    handle: `ac-${ac.seq}`,
    acceptance: ac.acceptedAt
      ? { by: ac.acceptedBy, at: ac.acceptedAt, exception: ac.exception, note: ac.note }
      : null,
  };
}

/**
 * Accept milestone `handle`'s `ac-<seq>` (with an optional exception and note), or
 * withdraw its acceptance. See the header for what is written and what is refused.
 */
export async function setMilestoneAcAcceptance(
  ctx: RequestCtx,
  memexId: string,
  handle: string,
  seq: number,
  change: AcceptanceChange,
): Promise<Mutated<MilestoneAcAcceptance>> {
  const clean = cleanChange(change);
  const acSeq = cleanAcSeq(seq);
  return runWithMemexId(memexId, async () => {
    await assertMilestonesEnabled(memexId);
    const actor = await resolveWriteActor(ctx);
    assertAttributed(actor, clean.kind === "accept" ? "Accepting a milestone AC" : "Withdrawing an acceptance");
    return mutate(
      ctx,
      (r: MilestoneAcAcceptance) => ({
        memexId,
        docId: r.milestoneId,
        entity: "milestone_ac",
        action: clean.kind === "accept" ? "accepted" : "acceptance_withdrawn",
        payload: { milestone: r.milestoneHandle, ac: r.handle, exception: r.acceptance?.exception != null },
      }),
      () =>
        db.transaction(async (tx): Promise<MilestoneAcAcceptance> => {
          const m = await lockMilestone(tx, memexId, handle);
          const ac = await findMilestoneAc(tx, memexId, m, acSeq);
          assertNotDone(m, "its ACs' acceptance");
          const ref = { id: m.id, handle: m.handle };
          const where = and(eq(milestoneAcs.id, ac.id), eq(milestoneAcs.memexId, memexId));
          const stamp = { actorUserId: actor.actorUserId, actorName: actor.actorName, channel: actor.channel };

          if (clean.kind === "accept") {
            if (ac.acceptedAt) {
              throw new ConflictError(
                `ac-${ac.seq} on ${m.handle} is already accepted by ${ac.acceptedBy ?? "a former member"}. ` +
                  "Withdraw that acceptance first to accept it again.",
              );
            }
            const [row] = await tx
              .update(milestoneAcs)
              .set({
                acceptedBy: actor.actorName,
                acceptedAt: sql`now()`,
                exception: clean.exception,
                note: clean.note,
                updatedAt: sql`now()`,
                ...stamp,
              })
              .where(where)
              .returning();
            await tx.insert(milestoneEvents).values(eventRow(memexId, ref, actor, "ac_accepted", { to: acceptanceValue(row) }));
            return resultOf(ref, row);
          }

          if (!ac.acceptedAt) {
            throw new ConflictError(`ac-${ac.seq} on ${m.handle} is not accepted, so there is nothing to withdraw.`);
          }
          // dec-8: the withdrawal's row keeps everything it is about to clear.
          await tx
            .insert(milestoneEvents)
            .values(eventRow(memexId, ref, actor, "ac_acceptance_withdrawn", { from: acceptanceValue(ac) }));
          const [row] = await tx
            .update(milestoneAcs)
            .set({ acceptedBy: null, acceptedAt: null, exception: null, note: null, updatedAt: sql`now()`, ...stamp })
            .where(where)
            .returning();
          return resultOf(ref, row);
        }),
    );
  });
}
