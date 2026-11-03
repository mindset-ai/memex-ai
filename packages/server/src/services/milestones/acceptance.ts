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
// WHO (dec-5, dec-7). Anyone with write access to the Memex (the route's check); the
// server never checks the owner. Accepting is an attestation, so it must name a person:
// an unattributed ctx is refused. People only, on the milestone page: any channel but
// `rest_ui` is refused here, so no agent surface can accept, or withdraw by that act.
// One withdrawal is not this act (dec-14): editing an accepted AC's statement withdraws
// its acceptance as a consequence of the edit (acs.ts), on any channel that may edit,
// MCP included, recorded with that channel. Accepting again still needs a person here.
//
// REFUSED, before anything is written (std-53: validation hoisted): invalid input; the
// switch off; a milestone that is absent or another Memex's, or an AC it lacks (std-7: one
// not-found); an archived milestone (MILESTONE_ARCHIVED_CODE, spec-599); a Done milestone
// (assertNotDone, dec-9); a milestone still in Plan (spec-608 t-1, issue-1: acceptance opens
// at Start, so In progress and Sign off accept and withdraw, MILESTONE_NOT_STARTED_CODE
// otherwise); accepting an AC that
// is already accepted (withdraw it first, so each acceptance is its own history row); and
// withdrawing one that is not.
//
// LOCKS: the milestones row FOR NO KEY UPDATE (lockMilestone), then one UPDATE of the
// milestone_acs row. Never a documents row (std-39 cl-2).

import { and, eq, sql } from "drizzle-orm";
import {
  AC_ALREADY_ACCEPTED_CODE,
  AC_NOT_ACCEPTED_CODE,
  MILESTONE_AC_EXCEPTION_MAX,
  MILESTONE_NOT_STARTED_CODE,
} from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import { milestoneAcs, milestoneEvents, type MilestoneAc } from "../../db/schema.js";
import { ConflictError, ValidationError } from "../../types/errors.js";
import { mutate, type Mutated, type RequestCtx } from "../mutate.js";
import { assertMilestonesEnabled } from "./switch.js";
import { assertNotDone, eventRow, lockMilestone, resolveWriteActor } from "./write-context.js";
import {
  assertAttributed,
  assertFromMilestonePage,
  cleanAcSeq,
  cleanAcText,
  findMilestoneAc,
} from "./ac-write-context.js";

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

const CHANGE_KEYS = { accept: new Set(["kind", "exception", "note"]), withdraw: new Set(["kind"]) } as const;

function cleanChange(raw: unknown): CleanChange {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError('An acceptance change is { kind: "accept" } or { kind: "withdraw" }');
  }
  const fields = raw as Record<string, unknown>;
  const kind = fields.kind;
  if (kind !== "accept" && kind !== "withdraw") {
    throw new ValidationError('An acceptance change is { kind: "accept" } or { kind: "withdraw" }');
  }
  // Known keys only, as the evidence edit checks: a withdrawal carries nothing else.
  const extra = Object.keys(fields).find((k) => fields[k] !== undefined && !CHANGE_KEYS[kind].has(k));
  if (extra) throw new ValidationError(`An acceptance ${kind === "accept" ? "" : "withdrawal "}does not take "${extra}"`);
  if (kind === "withdraw") return { kind };
  const change = fields as { exception?: unknown; note?: unknown };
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

/**
 * The history row's value: the AC and its acceptance (dec-8), times as ISO strings. Also
 * the from_value of the withdrawal an edit of an accepted AC writes (acs.ts, dec-14).
 */
export function acceptanceValue(ac: MilestoneAc) {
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
    const what = clean.kind === "accept" ? "Accepting a milestone AC" : "Withdrawing an acceptance";
    assertAttributed(actor, what);
    assertFromMilestonePage(actor, what);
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
          // Done first, before the AC is looked up, so a removed AC on a Done milestone is
          // refused as Done (MILESTONE_DONE_CODE), as remove-ac.ts refuses it.
          assertNotDone(m, "its ACs' acceptance");
          const ac = await findMilestoneAc(tx, memexId, m, acSeq);
          // spec-608 t-1: read under the row lock, so a Start racing this write is seen.
          // No unlocked pre-read of the stage exists to hoist this above.
          if (m.stage === "plan") {
            throw new ConflictError(
              `${m.handle} hasn't started, so its ACs can't be accepted yet. ACs are accepted once the milestone is In progress.`,
              MILESTONE_NOT_STARTED_CODE,
            );
          }
          const ref = { id: m.id, handle: m.handle };
          const where = and(eq(milestoneAcs.id, ac.id), eq(milestoneAcs.memexId, memexId));
          const stamp = { actorUserId: actor.actorUserId, actorName: actor.actorName, channel: actor.channel };

          if (clean.kind === "accept") {
            if (ac.acceptedAt) {
              throw new ConflictError(
                `ac-${ac.seq} on ${m.handle} is already accepted by ${ac.acceptedBy ?? "a former member"}. ` +
                  "Withdraw that acceptance first to accept it again.",
                AC_ALREADY_ACCEPTED_CODE,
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
            throw new ConflictError(
              `ac-${ac.seq} on ${m.handle} is not accepted, so there is nothing to withdraw.`,
              AC_NOT_ACCEPTED_CODE,
            );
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
