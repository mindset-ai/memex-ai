// spec-590 dec-10 — milestone ACs: business acceptance, stored in `milestone_acs`,
// never in `acs`, so no AC tool, chart or gate ever counts one as untested. Each is
// `ac-N`, numbered per milestone, at `<ns>/<mx>/milestones/ms-N/acs/ac-N` (the
// resolver's acs branch for a milestone parent). This module adds and edits them;
// accepting one is spec-591's, on the acceptance columns this leaves untouched.
//
// spec-591 dec-9: both writes are refused while the milestone is Done (assertNotDone,
// under the row lock, before the write): its ACs are part of the frozen record.
//
// spec-591 dec-14: an acceptance attests to a statement, so an edit that CHANGES an
// accepted AC's statement withdraws the acceptance in the same transaction. It writes
// `ac_acceptance_withdrawn` in acceptance.ts's shape (the previous values in from_value,
// dec-8) with the reason "statement edited", then clears the four acceptance columns,
// and the reply says so (`acceptanceWithdrawn`). The withdrawal is a consequence of the
// edit, not a people-only act: editing was already open to MCP, so it carries the
// actor and channel of whoever made the edit (std-32). The same words after trimming
// withdraw nothing.
// On the bus it emits only `milestone_ac` `updated`, its payload carrying
// `acceptanceWithdrawn`, never `acceptance_withdrawn`: that action is the deliberate
// act (acceptance.ts), and this is a consequence of the edit.
//
// The seq is allocated under the milestone's row lock (lockMilestone), so two adds to
// one milestone queue and never mint the same ac-N; milestone_acs_milestone_id_seq_unique
// backs it. The std-32 columns carry the last writer: the adder, then each editor.

import { and, eq, sql } from "drizzle-orm";
import { db, runWithMemexId } from "../../db/connection.js";
import { milestoneAcs, milestoneEvents, type MilestoneAc } from "../../db/schema.js";
import { mutate, type Mutated, type RequestCtx } from "../mutate.js";
import { assertMilestonesEnabled } from "./switch.js";
import { validateStatement } from "./input.js";
import { acceptanceValue } from "./acceptance.js";
import { findMilestoneAc } from "./ac-write-context.js";
import { STATEMENT_EDITED_REASON } from "./text.js";
import { assertNotDone, eventRow, lockMilestone, resolveWriteActor } from "./write-context.js";

/** A milestone AC row plus its `ac-N` handle. */
export type MilestoneAcWritten = MilestoneAc & { readonly handle: string };

/** An edited AC, and whether the edit withdrew its acceptance (dec-14). */
export type MilestoneAcEdited = MilestoneAcWritten & { readonly acceptanceWithdrawn: boolean };

const withHandle = (row: MilestoneAc): MilestoneAcWritten => ({ ...row, handle: `ac-${row.seq}` });

/** The acceptance columns cleared, as acceptance.ts's withdraw clears them. */
const NO_ACCEPTANCE = { acceptedBy: null, acceptedAt: null, exception: null, note: null } as const;

/** Add an AC to a live milestone in this Memex. */
export async function addMilestoneAc(
  ctx: RequestCtx,
  memexId: string,
  milestoneHandle: string,
  statement: string,
): Promise<Mutated<MilestoneAcWritten>> {
  const text = validateStatement(statement);
  return runWithMemexId(memexId, async () => {
    await assertMilestonesEnabled(memexId);
    const actor = await resolveWriteActor(ctx);
    return mutate(
      ctx,
      (ac: MilestoneAcWritten) => ({
        memexId,
        docId: ac.milestoneId,
        entity: "milestone_ac",
        action: "created",
        payload: { milestone: milestoneHandle, ac: ac.handle },
      }),
      () =>
        db.transaction(async (tx) => {
          const m = await lockMilestone(tx, memexId, milestoneHandle);
          assertNotDone(m, "its ACs");
          const [{ next }] = await tx
            .select({ next: sql<number>`coalesce(max(${milestoneAcs.seq}), 0)::int + 1` })
            .from(milestoneAcs)
            .where(eq(milestoneAcs.milestoneId, m.id));
          const [row] = await tx
            .insert(milestoneAcs)
            .values({ memexId, milestoneId: m.id, seq: next, statement: text, ...actor })
            .returning();
          return withHandle(row);
        }),
    );
  });
}

/**
 * Edit the statement of a milestone's `ac-<seq>`. A changed statement on an accepted AC
 * withdraws its acceptance in the same transaction (dec-14; see the header).
 */
export async function editMilestoneAc(
  ctx: RequestCtx,
  memexId: string,
  milestoneHandle: string,
  seq: number,
  statement: string,
): Promise<Mutated<MilestoneAcEdited>> {
  const text = validateStatement(statement);
  return runWithMemexId(memexId, async () => {
    await assertMilestonesEnabled(memexId);
    const actor = await resolveWriteActor(ctx);
    return mutate(
      ctx,
      (ac: MilestoneAcEdited) => ({
        memexId,
        docId: ac.milestoneId,
        entity: "milestone_ac",
        action: "updated",
        payload: { milestone: milestoneHandle, ac: ac.handle, acceptanceWithdrawn: ac.acceptanceWithdrawn },
      }),
      () =>
        db.transaction(async (tx): Promise<MilestoneAcEdited> => {
          const m = await lockMilestone(tx, memexId, milestoneHandle);
          assertNotDone(m, "its ACs");
          const current = await findMilestoneAc(tx, memexId, m, seq);
          const withdraw = current.acceptedAt !== null && current.statement !== text;
          if (withdraw) {
            // dec-8: the withdrawal's row keeps everything the edit is about to clear.
            await tx.insert(milestoneEvents).values(
              eventRow(memexId, { id: m.id, handle: m.handle }, actor, "ac_acceptance_withdrawn", {
                from: acceptanceValue(current),
                reason: STATEMENT_EDITED_REASON,
              }),
            );
          }
          const [row] = await tx
            .update(milestoneAcs)
            .set({ statement: text, updatedAt: new Date(), ...(withdraw ? NO_ACCEPTANCE : {}), ...actor })
            .where(and(eq(milestoneAcs.id, current.id), eq(milestoneAcs.memexId, memexId)))
            .returning();
          return { ...withHandle(row), acceptanceWithdrawn: withdraw };
        }),
    );
  });
}
