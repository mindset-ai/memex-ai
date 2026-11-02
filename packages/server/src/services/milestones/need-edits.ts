// spec-608 dec-4 (ac-11, ac-17; spec-599 ac-17) — the milestone's side of every section
// write. A milestone's need is ordinary doc_sections, written by the generic section
// service (services/sections.ts), which any MCP `section` verb, the REST section routes
// and the milestone page's chips (addMilestoneSection) reach. So the rule lives at that
// one service, the way archive-guard.ts stops the generic archive from INSIDE
// services/documents.ts: every caller, today's and any future one, gets the same answer.
//
// THE CONTRACT, for each section write in services/sections.ts (add, update and the
// find/replace edit that reaches it, retitle, delete, restore, split):
//
//   needEditKeys(memexId, doc)
//     Before the write, outside any transaction, from the parent documents row the write
//     has already read: [] for a document that is not a milestone (no query, so a Spec's
//     section write costs nothing more, std-39), and one `milestone/updated` key on the
//     milestone's document otherwise, so an open milestone page refreshes.
//
//   needEditIn(tx, memexId, doc, ctx) — the same lock and refusals for a write that
//   already runs in its own transaction (delete, split), as its first statement.
//
//   inNeedEditScope(memexId, doc, ctx, write)
//     Runs `write(conn, need)`. For a document that is not a milestone: on `db`, as the
//     write always ran, with a `need` that records nothing. For a milestone: in ONE
//     transaction, which first locks the milestones row (FOR NO KEY UPDATE, the lock every
//     milestone write takes first, std-39 cl-2) and reads its stage and archive under it,
//     then refuses, hoisted before the section write (std-53):
//       - an archived milestone: 400 MILESTONE_ARCHIVED_CODE, "ms-N is archived. Restore
//         it to change it." (spec-599 s-2);
//       - a Done one: 409 MILESTONE_DONE_CODE, assertNotDone's words ("ms-N is Done, so
//         its need can't change. Reopen the milestone to change this.") — spec-608 dec-4
//         narrows spec-591 dec-9: the need is read-only at Done, on every route.
//     In Plan `need.events()` is always [] (planning asks for no reason). In progress and
//     at Sign off it is one `need_edited` milestone_events row per section written, naming
//     the section ({ sectionId, title, action } in to_value) and carrying the std-32
//     stamps: who (resolveWriteActor, resolved before the write) and how (the ctx's
//     channel; none is a caller defect, thrown inside the transaction so the section
//     write rolls back with it). NEVER the section's text, before or after (owner,
//     2026-11-02). Agents (mcp, in_app_agent) are recorded exactly like a person.
//
// WHY THE CALLER INSERTS. The milestone_events INSERT stays lexically inside the section
// write's own mutate() callback in services/sections.ts, where the std-8 static scan sees
// it; this module only decides what to write and refuses what may not happen, and holds
// no write of its own. One mutate() per write: a mutate() here would double-emit and let
// the history commit while the section rolled back.
//
// ARCHIVE RACE. The milestones row is locked in a statement of its own, and its stage and
// archive are read AFTER it in a fresh one. archiveMilestone locks the milestones row and
// writes only documents.archived_at; a write queued behind it resumes with the locked row
// re-checked (EvalPlanQual) but a joined documents row from its old snapshot, so reading
// archived_at in the locking statement would let it write onto a just-archived milestone.
//
// ORDERING EDGE. need_edited's created_at is the transaction's start time (now()), as every
// milestone_events row's is, so an edit that waited on the lock can sort before a row the
// write it waited for recorded. Readers order by (created_at, id); the pending rule takes
// a section's latest by that order.
//
// GROWTH (std-39 cl-4): one row per section write on a started, not-Done milestone, a
// deliberate act by a person or an agent, kept for the life of the milestone like every
// milestone_events row, through milestone_events_milestone_id_created_at_idx.
//
// Whatever the Milestones switch says: switching off hides milestones, it never
// unprotects them or stops their history (spec-590), as archive-history.ts.
//
// A separate file from the barrel (index.ts), as archive-guard.ts is: services/sections.ts
// imports it directly, and it reaches nothing that imports sections.ts, so no import cycle.

import { and, eq } from "drizzle-orm";
import { MILESTONE_ARCHIVED_CODE } from "@memex/shared";
import { db, runWithMemexId, type Db } from "../../db/connection.js";
import { documents, milestones, type DocSection, type MilestoneEventInsert } from "../../db/schema.js";
import { ValidationError } from "../../types/errors.js";
import type { ChangeKey, RequestCtx } from "../mutate.js";
import { assertNotDone, eventRow, milestoneNotFound, resolveWriteActor, type Tx, type WriteActor } from "./write-context.js";

/** What a section write did, named in the history row (never its text). */
export type NeedEditAction = "added" | "edited" | "retitled" | "deleted" | "restored" | "split";

/** The parent documents row, as the section write has already read it. */
export interface NeedDoc {
  readonly id: string;
  readonly docType: string;
  readonly handle: string;
}

/** What the write records, decided under the milestone's lock. */
export interface NeedEdit {
  /** The need_edited rows for these sections, or [] (not a milestone, or in Plan). */
  events(sections: readonly Pick<DocSection, "id" | "title" | "sectionType">[], action: NeedEditAction): MilestoneEventInsert[];
}

const NOTHING: NeedEdit = { events: () => [] };

const isMilestone = (doc: Pick<NeedDoc, "docType">): boolean => doc.docType === "milestone";

/** The `milestone/updated` key a section write on `doc` adds, or none (see the contract). */
export function needEditKeys(memexId: string, doc: NeedDoc): ChangeKey[] {
  if (!isMilestone(doc)) return [];
  return [
    {
      memexId,
      docId: doc.id,
      entity: "milestone",
      action: "updated",
      payload: { handle: doc.handle, changed: ["need"] },
      narrative: `edited the need of ${doc.handle}`,
    },
  ];
}

/** Lock the milestone, refuse an archived or Done one, and say what this write records. */
async function openNeedEdit(tx: Tx, memexId: string, doc: NeedDoc, ctx: RequestCtx): Promise<NeedEdit> {
  const ofThisMilestone = and(eq(milestones.memexId, memexId), eq(milestones.documentId, doc.id));
  // The lock first, alone; then a FRESH statement for the stage and the archive (see
  // ARCHIVE RACE in the header: a joined documents row is not re-read after a lock wait).
  const [locked] = await tx
    .select({ id: milestones.documentId })
    .from(milestones)
    .where(ofThisMilestone)
    .for("no key update");
  if (!locked) throw milestoneNotFound(doc.handle);
  const [m] = await tx
    .select({ id: milestones.documentId, handle: documents.handle, stage: milestones.stage, archivedAt: documents.archivedAt })
    .from(milestones)
    .innerJoin(documents, and(eq(documents.id, milestones.documentId), eq(documents.memexId, milestones.memexId)))
    .where(ofThisMilestone);
  if (!m) throw milestoneNotFound(doc.handle);
  if (m.archivedAt !== null) {
    throw new ValidationError(`${m.handle} is archived. Restore it to change it.`, MILESTONE_ARCHIVED_CODE);
  }
  assertNotDone(m, "its need");
  if (m.stage === "plan") return NOTHING;
  const actor: WriteActor = await resolveWriteActor(ctx);
  return {
    events: (sections, action) =>
      sections.map((s) =>
        eventRow(memexId, { id: m.id, handle: m.handle }, actor, "need_edited", {
          to: { sectionId: s.id, title: s.title ?? s.sectionType, action },
        }),
      ),
  };
}

/**
 * For a write that already runs in its own transaction (delete, split): the milestone's
 * lock and refusals in `tx`, called before the write's first statement. No query for a
 * document that is not a milestone.
 */
export async function needEditIn(tx: Tx, memexId: string, doc: NeedDoc, ctx: RequestCtx): Promise<NeedEdit> {
  return isMilestone(doc) ? openNeedEdit(tx, memexId, doc, ctx) : NOTHING;
}

/**
 * Run a single-statement section write on `doc` (see the contract above): on `db` for any
 * other document, as it always ran, and for a milestone in one transaction, behind its
 * lock and refusals.
 */
export async function inNeedEditScope<T>(
  memexId: string,
  doc: NeedDoc,
  ctx: RequestCtx,
  write: (conn: Db, need: NeedEdit) => Promise<T>,
): Promise<T> {
  if (!isMilestone(doc)) return write(db, NOTHING);
  return runWithMemexId(memexId, () =>
    db.transaction(async (tx) => write(tx, await openNeedEdit(tx, memexId, doc, ctx))),
  );
}
