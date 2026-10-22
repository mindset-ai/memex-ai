// spec-591 t-5 (dec-8; ac-19, ac-31) — the milestone module's side of the document
// archive and restore. services/documents.ts reaches milestones through EXACTLY these two
// functions, the way services/tags.ts reaches them through tag-binding.ts: one plans the
// bus keys before the write, one records the history inside it.
//
// THE CONTRACT, for archiveDoc / restoreDoc:
//
//   archiveChangeKeys(memexId, doc)
//     Before the write, outside its transaction: one `milestone/updated` key (docId = the
//     milestone's document id) per milestone whose bound tag the Spec carries, through
//     boundMilestoneFor. mutate() emits a fixed key list, so it is sized here, as the tag
//     path sizes its spec_joined / spec_left keys. The milestone page refetches on its own
//     docId; its Spec list leaves archived Specs out, so without this key a restore (and
//     an archive) would not reach an open page. A Spec tagged between this read and the
//     write gets its history row (read again in the transaction) but no live frame: the
//     page shows it on its next refetch. A stale page, not a data issue.
//
//   recordSpecArchiveChange(tx, change)
//     Inside the archive's (or restore's) own transaction, after its UPDATE of the Spec's
//     documents row and after the Memex's tag-scope lock (LOCKS below): writes
//     `spec_archived` or `spec_restored` for every milestone whose bound tag the Spec
//     carries, as committed now, with spec_id and handle, the archive reason
//     (spec_archived only) and the std-32 columns.
//       - `spec_archived` carries to_value `{ via: 'archive' | 'wont_do' }`: sign-off's
//         won't do is an archive with a required reason (dec-8, dec-12), and the Done
//         record tells the two apart by it. An archived member is out of scope: it is
//         not a leftover and does not hold Mark done.
//       - `spec_restored` brings the Spec back as a member (dec-8: "Restoring the Spec
//         brings it back as a member"; in Sign off it reappears as a leftover). A reader
//         of the history (phase 2, the Done record) treats it as a join, the counterpart
//         of spec_archived, never as a mere annotation.
//     Writes nothing for a document that is not a Spec, or a Spec that carries no bound
//     tag. Returns the milestones it wrote for.
//
//   Both run whatever the Milestones switch says (switching off hides milestones, it never
//   stops recording their history, spec-590), for archived milestones (their record still
//   reads through the tag, as recordScopeChange) and for Done ones: this only appends
//   history and never touches a milestones row, so a frozen done_record (dec-10) stays
//   exactly as Mark done wrote it.
//
// The binding is read on `tx`, not through boundMilestoneFor (which reads on `db`, its
// own connection, before the caller's transaction), so it sees the Spec's tags and the
// Memex's milestones as committed after the locks below are held, on one connection.
//
// LOCKS (std-39 cl-2), in this order, the tag path's own order:
//   1. the Spec's documents row, taken by the caller's UPDATE (FOR NO KEY UPDATE). A tag
//      write on this Spec locks the same row first (lockSpecRow in services/tags.ts), so
//      it has either committed before this transaction reads, or waits for it.
//   2. the Memex's tag-scope advisory lock, SHARED, the lock a tag apply takes after its
//      Spec row. createMilestone takes it EXCLUSIVE before it reads which Specs carry the
//      tag it binds (lockTagScopeExclusive) and locks no documents row. So a create in
//      flight commits first and this transaction then reads its milestone and records the
//      archive on it; a create that starts after waits for this commit and reads the
//      Spec as archived. Either way the history has no gap. Shared, so two archives, or
//      an archive and a tag apply, never wait on each other.
//   The INSERT's FK checks take KEY SHARE on the milestone's documents and milestones
//   rows, compatible with the FOR NO KEY UPDATE every milestone write takes. No cycle:
//   nothing takes the tag-scope lock and then a Spec row this transaction holds.
//
// Growth (std-39 cl-4): one row per archive or restore of a member Spec, a deliberate
// act by a person, kept for the life of the milestone (phase 2 reads it).
//
// A separate file from the barrel (index.ts), as tag-binding.ts and archive-guard.ts are:
// services/documents.ts imports it directly, and it reaches nothing that imports
// documents.ts, so no import cycle.

import { and, eq, sql } from "drizzle-orm";
import { db, runWithMemexId } from "../../db/connection.js";
import { documentTags, documents, milestoneEvents, milestones } from "../../db/schema.js";
import type { ChangeKey, RequestCtx } from "../mutate.js";
import { boundMilestoneFor } from "./tag-binding.js";
import { eventRow, type Tx } from "./write-context.js";

/** How a Spec was archived: the generic archive (Spec page, Specs list) or won't do. */
export type ArchiveVia = "archive" | "wont_do";

/** The archive or restore the document service has just written. */
export type SpecArchiveChange =
  | { readonly kind: "archived"; readonly reason: string | null; readonly via: ArchiveVia }
  | { readonly kind: "restored" };

/** The document as the caller's UPDATE returned it. */
export interface ArchivedDoc {
  readonly id: string;
  readonly handle: string;
  readonly docType: string;
}

export interface SpecArchiveRecord {
  readonly memexId: string;
  readonly doc: ArchivedDoc;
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

/**
 * The `milestone/updated` keys for an archive or restore of `doc` (see the contract
 * above). Two indexed reads of a handful of rows; none for a document that isn't a Spec.
 */
export async function archiveChangeKeys(
  memexId: string,
  doc: Pick<ArchivedDoc, "id" | "docType">,
): Promise<ChangeKey[]> {
  if (doc.docType !== "spec") return [];
  const links = await runWithMemexId(memexId, () =>
    db
      .select({ tagId: documentTags.tagId })
      .from(documentTags)
      .where(and(eq(documentTags.memexId, memexId), eq(documentTags.docId, doc.id))),
  );
  if (links.length === 0) return [];
  const bound = await boundMilestoneFor(memexId, links.map((l) => l.tagId));
  return [...bound.values()].map(
    (m): ChangeKey => ({ memexId, docId: m.milestoneId, entity: "milestone", action: "updated" }),
  );
}

/**
 * The Memex's tag-scope advisory lock, SHARED (LOCKS step 2). The key is
 * services/tags.ts's tagScopeLockKey and tag-binding.ts's lockTagScopeExclusive,
 * character for character; neither module exports a shared-mode helper yet, so a test
 * pins all three sources to the same literal (archive-history.spec-591.integration).
 */
async function shareTagScopeLock(tx: Tx, memexId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${`memex-tag-scope:${memexId}`}, 0))`);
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
export async function recordSpecArchiveChange(
  tx: Tx,
  record: SpecArchiveRecord,
): Promise<readonly ArchiveRecordedFor[]> {
  if (record.doc.docType !== "spec") return [];
  await shareTagScopeLock(tx, record.memexId);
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
