// spec-591 t-5 (dec-8; ac-19, ac-31) — the milestone module's side of the document
// archive and restore. services/documents.ts reaches milestones through EXACTLY this one
// function, the way services/tags.ts reaches them through tag-binding.ts.
//
// THE CONTRACT, for archiveDoc / restoreDoc:
//
//   recordSpecArchiveChange(tx, change)
//     Inside the archive's (or restore's) own transaction, after its UPDATE of the Spec's
//     documents row: writes `spec_archived` or `spec_restored` for every milestone whose
//     bound tag the Spec carries, as committed now, with spec_id and handle, the archive
//     reason (spec_archived only) and the std-32 columns. `spec_archived` carries
//     to_value `{ via: 'archive' | 'wont_do' }`: sign-off's won't do is an archive with a
//     required reason (dec-8, dec-12), and the Done record tells the two apart by it.
//     Writes nothing for a document that is not a Spec, or a Spec that carries no bound
//     tag. Returns the milestones it wrote for.
//
//   It runs whatever the Milestones switch says (switching off hides milestones, it never
//   stops recording their history, spec-590), for archived milestones (their record still
//   reads through the tag, as recordScopeChange) and for Done ones: it only appends
//   history and never touches a milestones row, so a frozen done_record (dec-10) stays
//   exactly as Mark done wrote it.
//
// Why the binding is read here and not through boundMilestoneFor: that function reads on
// `db` (its own pool connection) by tag id, before the caller's transaction. This read
// must see the Spec's tags as committed AFTER the archive's UPDATE took the Spec's row
// lock: a tag write locks the same row first (lockSpecRow), so any tag change on this
// Spec has either committed before this read or waits for this transaction. Reading on
// `tx` keeps that guarantee and holds one connection, not two.
//
// LOCKS (std-39 cl-2). No lock of its own. The caller's UPDATE already holds the Spec's
// documents row; the INSERT's FK checks take KEY SHARE on the milestone's documents and
// milestones rows, compatible with the FOR NO KEY UPDATE every milestone write takes.
// No advisory lock, so no cycle with the tag path (row lock, then tag-scope lock).
//
// Growth (std-39 cl-4): one row per archive or restore of a member Spec, a deliberate
// act by a person, kept for the life of the milestone (phase 2 reads it).
//
// A separate file from the barrel (index.ts), as tag-binding.ts and archive-guard.ts are:
// services/documents.ts imports it directly, and it reaches nothing that imports
// documents.ts, so no import cycle.

import { and, eq } from "drizzle-orm";
import { documentTags, documents, milestoneEvents, milestones } from "../../db/schema.js";
import type { RequestCtx } from "../mutate.js";
import { eventRow, type Tx } from "./write-context.js";

/** How a Spec was archived: the generic archive (Spec page, Specs list) or won't do. */
export type ArchiveVia = "archive" | "wont_do";

/** The archive or restore the document service has just written. */
export type SpecArchiveChange =
  | { readonly kind: "archived"; readonly reason: string | null; readonly via: ArchiveVia }
  | { readonly kind: "restored" };

export interface SpecArchiveRecord {
  readonly memexId: string;
  readonly doc: { readonly id: string; readonly handle: string; readonly docType: string };
  readonly change: SpecArchiveChange;
  /** WHO, as the caller stamped it on the documents row (std-32: one snapshot). */
  readonly actor: { readonly actorUserId: string | null; readonly actorName: string | null };
  /** The archive's own ctx: its channel is HOW (std-32). */
  readonly ctx: RequestCtx;
}

/** A milestone the change was recorded for. */
export interface ArchiveRecordedFor {
  readonly milestoneId: string;
  readonly handle: string;
}

/** The milestones bound to a tag the Spec carries, read through the caller's transaction. */
async function milestonesCarrying(tx: Tx, memexId: string, specId: string): Promise<ArchiveRecordedFor[]> {
  return tx
    .select({ milestoneId: milestones.documentId, handle: documents.handle })
    .from(documentTags)
    .innerJoin(milestones, and(eq(milestones.tagId, documentTags.tagId), eq(milestones.memexId, documentTags.memexId)))
    .innerJoin(documents, and(eq(documents.id, milestones.documentId), eq(documents.memexId, milestones.memexId)))
    .where(and(eq(documentTags.memexId, memexId), eq(documentTags.docId, specId)));
}

/**
 * Record a member Spec's archive or restore in its milestones' history, in the caller's
 * transaction (see the contract above).
 */
export async function recordSpecArchiveChange(tx: Tx, record: SpecArchiveRecord): Promise<readonly ArchiveRecordedFor[]> {
  if (record.doc.docType !== "spec") return [];
  const bound = await milestonesCarrying(tx, record.memexId, record.doc.id);
  if (bound.length === 0) return [];
  if (!record.ctx.channel) {
    // Thrown inside the transaction, so the archive rolls back with it: an unattributed
    // history row is a defect, never a silent 'server' (std-32), as in recordScopeChange.
    throw new Error("recordSpecArchiveChange needs the archive's RequestCtx channel (std-32); none was threaded.");
  }
  const actor = { ...record.actor, channel: record.ctx.channel };
  const spec = { id: record.doc.id, handle: record.doc.handle };
  const { change } = record;
  const rows = bound.map((m) =>
    change.kind === "archived"
      ? eventRow(record.memexId, { id: m.milestoneId, handle: m.handle }, actor, "spec_archived", {
          spec,
          reason: change.reason,
          to: { via: change.via },
        })
      : eventRow(record.memexId, { id: m.milestoneId, handle: m.handle }, actor, "spec_restored", { spec }),
  );
  await tx.insert(milestoneEvents).values(rows);
  return bound;
}
