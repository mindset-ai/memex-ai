// spec-608 dec-1, dec-2 — removing a milestone AC that no longer belongs. Nothing is
// deleted: the row keeps its words and becomes `removed`, with who removed it, when and
// why (the removed_* columns, milestone_acs_removal_matches_status backs them), and every
// reader counts `active` ACs only. Its ac-N is never reused
// (milestone_acs_milestone_id_seq_unique; addMilestoneAc numbers past it).
//
// WHO AND WHEN (dec-1). Anyone with write access to the Memex (the route's check, std-4).
//   - Plan: any channel may remove, an agent over MCP included; the reason is optional.
//   - After Start (In progress, Sign off): a person on the milestone page only, like
//     accepting. assertFromMilestonePage refuses mcp, in_app_agent and server BEFORE the
//     transaction opens (std-53: hoisted), and the reason is required (non-blank).
//   - Done: refused (assertNotDone, MILESTONE_DONE_CODE). Archived: not found
//     (lockMilestone, std-7).
//   - An AC already removed is refused (AC_ALREADY_REMOVED_CODE), as is every other write
//     on it (findMilestoneAc).
// The stage that decides the rules is read once before the transaction, for the hoisted
// refusals, and again under the milestone's row lock, so a Start that lands between the two
// meets the same refusals rather than slipping a reason-less or agent removal past them.
//
// WHAT IS WRITTEN, in one transaction (dec-2, std-8, std-32):
//   - one `ac_removed` milestone_events row: from_value is the AC as it stood, its
//     acceptance included (acceptance.ts's shape, dec-8, so no acceptance is ever lost);
//     to_value names the AC and its new status; reason is the removal's reason;
//   - one UPDATE of the milestone_acs row: status `removed`, the removal stamps, and on an
//     accepted AC its acceptance, note and exception cleared in the SAME statement (the
//     milestone_acs_exception_accepted CHECK requires it);
//   - one bus change, `milestone` / `updated`, payload `changed: ["ac_removed"]`.
//
// THE REASON is plain text through cleanAcText (trimmed, capped at
// MILESTONE_AC_REMOVAL_REASON_MAX, control characters refused), stored and shown as text,
// never parsed as markdown or HTML (spec-608 ac-18).
//
// LOCKS: the milestones row FOR NO KEY UPDATE (lockMilestone), then one UPDATE of the
// milestone_acs row. Never a documents row (std-39 cl-2). Two removals on one milestone
// queue behind that lock.

import { and, eq, isNull, sql } from "drizzle-orm";
import { AC_REMOVAL_NEEDS_REASON_CODE, MILESTONE_AC_REMOVAL_REASON_MAX } from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import { documents, milestoneAcs, milestoneEvents, milestones, type MilestoneStage } from "../../db/schema.js";
import { ValidationError } from "../../types/errors.js";
import { mutate, type Mutated, type RequestCtx } from "../mutate.js";
import { assertMilestonesEnabled } from "./switch.js";
import { acceptanceValue } from "./acceptance.js";
import {
  acRemovedRefusal,
  assertAttributed,
  assertFromMilestonePage,
  cleanAcSeq,
  cleanAcText,
  findMilestoneAc,
} from "./ac-write-context.js";
import {
  assertNotDone,
  eventRow,
  lockMilestone,
  milestoneNotFound,
  resolveWriteActor,
  type WriteActor,
} from "./write-context.js";

/** What a removal sends: the reason, optional in Plan and required after Start. */
export interface MilestoneAcRemovalInput {
  readonly reason?: string | null;
}

/** A removed milestone AC, as the removal wrote it. */
export interface MilestoneAcRemoved {
  readonly milestoneId: string;
  readonly milestoneHandle: string;
  readonly acId: string;
  readonly seq: number;
  /** `ac-N`. */
  readonly handle: string;
  readonly statement: string;
  readonly removedAt: Date;
  readonly removedByName: string | null;
  readonly removalReason: string | null;
  /** True when the AC was accepted: its acceptance, note and exception went with it. */
  readonly acceptanceCleared: boolean;
}

const WHAT = "Removing a milestone AC after the milestone has started";

/**
 * dec-1: after Start, removal is a person's act on the milestone page, and it needs a reason.
 * Refused here, never only by hiding a control.
 */
function assertStartedRemovalAllowed(actor: WriteActor, reason: string | null): void {
  assertFromMilestonePage(actor, WHAT);
  if (reason === null) {
    throw new ValidationError(
      "Give a reason for removing this AC: the milestone has started, so the removal shows in Scope changes with its reason.",
      AC_REMOVAL_NEEDS_REASON_CODE,
    );
  }
}

/** The live milestone's stage, read before the transaction for the hoisted refusals. */
async function readStage(memexId: string, handle: string): Promise<{ handle: string; stage: MilestoneStage }> {
  const [row] = await db
    .select({ handle: documents.handle, stage: milestones.stage })
    .from(milestones)
    .innerJoin(documents, and(eq(documents.id, milestones.documentId), eq(documents.memexId, milestones.memexId)))
    .where(
      and(
        eq(milestones.memexId, memexId),
        eq(documents.docType, "milestone"),
        eq(documents.handle, handle),
        isNull(documents.archivedAt),
      ),
    )
    .limit(1);
  if (!row) throw milestoneNotFound(handle);
  return row;
}

/**
 * Remove milestone `handle`'s `ac-<seq>`. See the header for who may, when, and what is
 * written; every refusal comes before anything is written.
 */
export async function removeMilestoneAc(
  ctx: RequestCtx,
  memexId: string,
  handle: string,
  seq: number,
  input: MilestoneAcRemovalInput = {},
): Promise<Mutated<MilestoneAcRemoved>> {
  const acSeq = cleanAcSeq(seq);
  const reason = cleanAcText(input.reason, "A removal reason", MILESTONE_AC_REMOVAL_REASON_MAX);
  return runWithMemexId(memexId, async () => {
    await assertMilestonesEnabled(memexId);
    const actor = await resolveWriteActor(ctx);
    // The record names who removed it (removed_by_name is required on a removed row).
    assertAttributed(actor, "Removing a milestone AC");
    const before = await readStage(memexId, handle);
    assertNotDone(before, "its ACs");
    if (before.stage !== "plan") assertStartedRemovalAllowed(actor, reason);
    return mutate(
      ctx,
      (r: MilestoneAcRemoved) => ({
        memexId,
        docId: r.milestoneId,
        entity: "milestone",
        action: "updated",
        payload: { handle: r.milestoneHandle, changed: ["ac_removed"], ac: r.handle, acceptanceCleared: r.acceptanceCleared },
        narrative: `removed ${r.handle} from ${r.milestoneHandle}`,
      }),
      () =>
        db.transaction(async (tx): Promise<MilestoneAcRemoved> => {
          const m = await lockMilestone(tx, memexId, handle);
          assertNotDone(m, "its ACs");
          if (m.stage !== "plan") assertStartedRemovalAllowed(actor, reason);
          const ac = await findMilestoneAc(tx, memexId, m, acSeq, { includeRemoved: true });
          if (ac.status === "removed") throw acRemovedRefusal(m, ac.seq);
          const acHandle = `ac-${ac.seq}`;
          const ref = { id: m.id, handle: m.handle };

          // dec-8: the history row keeps the AC as it stood, its acceptance included.
          await tx.insert(milestoneEvents).values(
            eventRow(memexId, ref, actor, "ac_removed", {
              from: acceptanceValue(ac),
              to: { ac: acHandle, seq: ac.seq, status: "removed" },
              reason,
            }),
          );
          const [row] = await tx
            .update(milestoneAcs)
            .set({
              status: "removed",
              removedAt: sql`now()`,
              removedByUserId: actor.actorUserId,
              removedByName: actor.actorName,
              removalReason: reason,
              // dec-2: an accepted AC's acceptance goes with it, in this same statement.
              acceptedBy: null,
              acceptedAt: null,
              exception: null,
              note: null,
              updatedAt: sql`now()`,
              actorUserId: actor.actorUserId,
              actorName: actor.actorName,
              channel: actor.channel,
            })
            .where(and(eq(milestoneAcs.id, ac.id), eq(milestoneAcs.memexId, memexId)))
            .returning();
          return {
            milestoneId: m.id,
            milestoneHandle: m.handle,
            acId: row.id,
            seq: row.seq,
            handle: acHandle,
            statement: row.statement,
            removedAt: row.removedAt as Date,
            removedByName: row.removedByName,
            removalReason: row.removalReason,
            acceptanceCleared: ac.acceptedAt !== null,
          };
        }),
    );
  });
}
