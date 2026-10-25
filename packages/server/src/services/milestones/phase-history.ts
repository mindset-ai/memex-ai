// spec-592 t-2 (dec-4 "the record"; ac-12, ac-29) — the milestone module's side of a
// Spec's phase change. services/documents.ts's updateDocStatus (the only writer of
// documents.status) reaches milestones through EXACTLY these two functions, the way it
// reaches them for an archive through archive-history.ts.
//
// WHERE THIS SITS AGAINST std-55. This is a cl-4 call from a Spec write path: a member
// Spec's phase is how it counts for its milestone's burn-up (Reached Verify, Done), so the
// change is recorded in milestone history in the same transaction as the status update.
// The milestone module owns it; the bound-tag lookup and the Milestones-switch check stay
// hidden behind it, so documents.ts knows neither the binding rule nor the switch. Same
// shape as archive-history.ts (spec-591 dec-8): one call, one transaction. It is not routed
// through the tag service: cl-3 binds the tag service's own calls, and going through
// tags.ts would make documents.ts depend on tags to reach milestones, for no gain.
//
// THE CONTRACT, for updateDocStatus:
//
//   phaseHistoryApplies(memexId, specId)
//     Before the write, outside any transaction, and only for a Spec whose status is
//     actually changing: whether its phase change would be recorded at all. ONE indexed
//     statement (document_tags (memex_id, doc_id) → milestones (memex_id, tag_id), tag_id
//     UNIQUE, joined to the switch). The ordinary status path opens a transaction only
//     when this says yes (dec-4): a non-member Spec, or any Spec in a Memex with the
//     switch off, keeps the plain one-statement UPDATE it had before.
//
//   recordSpecPhaseChange(tx, change)
//     Inside the status write's transaction, after its UPDATE of the Spec's documents row:
//     re-reads the same lookup through `tx` (so a Spec that left its milestone, or a switch
//     turned off, between the check and the write records nothing) and inserts ONE
//     `spec_phase_changed` row per milestone found — a Spec carries at most one bound tag,
//     so in practice one row — with
//       from_value { phase: <status before> }, to_value { phase: <status after> },
//     the Spec's id and handle, no reason, and the std-32 columns: WHO as the caller
//     resolved it, HOW from the status write's own RequestCtx. A ctx with no channel is
//     refused inside the transaction, so the status rolls back with it: an unattributed
//     history row is a defect, never a silent 'server' (std-32), as in archive-history.ts.
//     Returns the milestones it wrote for.
//
//   THE SWITCH. Unlike archive-history.ts and the tag path (which record whatever the
//   switch says: switching off hides milestones, it never unprotects them), a phase change
//   records nothing while the switch is off [per std-55 cl-11; spec-592 dec-4, ac-29]. A
//   phase move is the commonest write in a Memex, and with milestones off it must cost the
//   Memex nothing but the one lookup. The burn-up reads a Spec with no recorded change as
//   its current phase, so a gap while switched off degrades to that, never to a wrong row.
//
//   Archived and Done milestones still get the row, as archive-history.ts writes for them:
//   it only appends history and never touches a milestones row, so a frozen done_record
//   stays as Mark done wrote it; the burn-up stops at done_at and ignores what follows.
//
// THE CHECK-THEN-WRITE GAP (accepted, dec-4: "opens a transaction only when a row will be
// written"). A Spec tagged into a milestone after phaseHistoryApplies said no, and before
// the plain UPDATE, moves phase unrecorded. The burn-up then reads that Spec as its
// current phase from its join, which is the phase it moved to: off by at most the width
// of the race, on the day of the join. The reverse (it left in between) is caught by the
// re-read inside the transaction.
//
// LOCKS (std-39 cl-2). The caller's UPDATE takes the Spec's documents row (FOR NO KEY
// UPDATE); a tag write on this Spec locks the same row first (lockSpecRow in
// services/tags.ts), so by the time the re-read runs, any tag write on the Spec has
// committed and is seen. No advisory lock: createMilestone's exclusive tag-scope lock
// guards which Specs it records as joined, and a phase change neither joins nor leaves.
// The INSERT's FK checks take KEY SHARE on the milestone's documents and milestones rows,
// compatible with the FOR NO KEY UPDATE every milestone write takes (write-context.ts
// lockMilestone), so no cycle forms — the archive-history.ts precedent.
//
// BUS (std-8). No key of its own: the row rides the status change's document/updated and
// document/status_changed keys, which updateDocStatus already emits through mutate().
//
// Growth (std-39 cl-4): about four rows per member Spec per milestone (build → verify →
// done, the odd move back), never swept, like every milestone_events row. The burn-up
// (spec-592 t-6) is their one reader; `view: 'history'` and the page ledger leave them out.
//
// A separate file from the barrel (index.ts), as archive-history.ts is: documents.ts
// imports it directly, and it reaches nothing that imports documents.ts, so no cycle.

import { and, eq } from "drizzle-orm";
import { db, runWithMemexId } from "../../db/connection.js";
import { documentTags, documents, memexes, milestoneEvents, milestones } from "../../db/schema.js";
import type { RequestCtx } from "../mutate.js";
import { eventRow, type Tx } from "./write-context.js";

/** The phase change the document service is about to write (or has just written). */
export interface SpecPhaseChange {
  readonly memexId: string;
  readonly spec: { readonly id: string; readonly handle: string };
  /** documents.status before the move. */
  readonly from: string;
  /** documents.status after the move. */
  readonly to: string;
  /** WHO, as the caller resolved it from its RequestCtx (std-32: one snapshot). */
  readonly actor: { readonly actorUserId: string | null; readonly actorName: string | null };
  /** The status write's own ctx: its channel is HOW (std-32). */
  readonly ctx: RequestCtx;
}

/** The phase a `spec_phase_changed` row's from_value and to_value carry. */
export interface PhaseValue {
  readonly phase: string;
}

/** A milestone the change was recorded for. */
export interface PhaseRecordedFor {
  readonly milestoneId: string;
  readonly handle: string;
}

type Reader = Pick<Tx, "select">;

/**
 * The milestones whose bound tag the Spec carries, in a Memex with Milestones switched
 * on. ONE statement: document_tags by (memex_id, doc_id), milestones by its UNIQUE tag_id,
 * the milestone's documents row for its handle, and the Memex's switch.
 */
async function recordingMilestones(reader: Reader, memexId: string, specId: string): Promise<PhaseRecordedFor[]> {
  return reader
    .select({ milestoneId: milestones.documentId, handle: documents.handle })
    .from(documentTags)
    .innerJoin(milestones, and(eq(milestones.memexId, documentTags.memexId), eq(milestones.tagId, documentTags.tagId)))
    .innerJoin(documents, and(eq(documents.id, milestones.documentId), eq(documents.memexId, milestones.memexId)))
    .innerJoin(memexes, and(eq(memexes.id, documentTags.memexId), eq(memexes.milestonesEnabled, true)))
    .where(and(eq(documentTags.memexId, memexId), eq(documentTags.docId, specId)));
}

/**
 * Whether a phase change of `specId` would be recorded: it carries a milestone's bound tag
 * and Milestones is on. One indexed statement, outside any transaction (see the contract).
 */
export async function phaseHistoryApplies(memexId: string, specId: string): Promise<boolean> {
  const found = await runWithMemexId(memexId, () => recordingMilestones(db, memexId, specId));
  return found.length > 0;
}

/**
 * Record a member Spec's phase change in its milestone's history, in the caller's
 * transaction (see the contract above). Writes nothing for a Spec in no milestone, with
 * Milestones switched off, or for a "change" to the phase it already has.
 */
export async function recordSpecPhaseChange(tx: Tx, change: SpecPhaseChange): Promise<readonly PhaseRecordedFor[]> {
  if (change.from === change.to) return [];
  const found = await recordingMilestones(tx, change.memexId, change.spec.id);
  if (found.length === 0) return [];
  if (!change.ctx.channel) {
    // Thrown inside the transaction, so the status change rolls back with it (std-32).
    throw new Error("recordSpecPhaseChange needs the status write's RequestCtx channel (std-32); none was threaded.");
  }
  const actor = { ...change.actor, channel: change.ctx.channel };
  const from: PhaseValue = { phase: change.from };
  const to: PhaseValue = { phase: change.to };
  const rows = found.map((m) =>
    eventRow(change.memexId, { id: m.milestoneId, handle: m.handle }, actor, "spec_phase_changed", {
      spec: change.spec,
      from,
      to,
    }),
  );
  await tx.insert(milestoneEvents).values(rows);
  return found;
}
