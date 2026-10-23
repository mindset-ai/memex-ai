// spec-591 dec-7 (with dec-2's data side, dec-9) — a milestone AC's evidence: the Specs
// that cover it (milestone_ac_specs) and evidence notes (milestone_ac_evidence). One
// entry point, three optional parts, applied together in one transaction:
//
//   covers  REPLACES the AC's set of covering Specs (Spec handles; an empty list clears
//           it). Each Spec newly added must be a live Spec of this Memex (another
//           Memex's, an archived one or an absent handle is the same not-found, std-7)
//           that carries the milestone's bound tag — membership IS the tag (spec-590
//           S8), read under the milestone's row lock against the tag it is bound to, the
//           rule every milestone read applies — or it is refused with
//           COVERS_NOT_MEMBER_CODE, naming it. A Spec already linked keeps its link when
//           the set is re-sent, even after it has left the milestone (dec-7: shown as
//           "left the milestone"). The reply echoes the resulting set and the diff
//           ("+spec-12, −spec-9"), so a caller sees what a replace dropped. A kept link
//           keeps its original adder and time.
//   add     appends one plain-text note (≤ MILESTONE_AC_EVIDENCE_MAX), attributed to its
//           author (std-32). A note is never edited.
//   remove  soft-deletes one of THIS AC's notes, by id. Author-only, enforced here: the
//           caller's user id must equal the note's actor_user_id, else a 403 with
//           EVIDENCE_NOT_AUTHOR_CODE. It stamps removed_at and the remover; the row stays
//           in the database, and leaves the page and the record (the reads filter it).
//
// WHO (dec-5, dec-7): anyone with write access; each act names a person. `covers` and
// `add` are open to the agent channels (mcp, in_app_agent) as well as the page; `remove`
// is people-only, from the milestone page (`rest_ui`), refused in the service on any
// other channel. Refused while the milestone is Done (assertNotDone).
//
// HISTORY. dec-8 gives these acts no milestone_events kind, and ac-31 does not list them,
// so this writes no milestone_events row. A note's row carries its author's who, when and
// how (std-32), and a removed note keeps its remover, so notes need nothing more. Links
// are different: `covers` replaces the set (dec-7), so an unlinked Spec's row is
// hard-deleted, and who unlinked it, and when, survives only in the activity_log row
// mutate() writes for the edit (30-day retention), not in any durable milestone table.
//
// REFUSED, all before the first write (std-53): the edit's shape and every part are
// checked before the transaction opens; the milestone, the AC, Done, every covering Spec
// and the note to remove are checked under the row lock before anything is written.
//
// LOCKS: the milestones row FOR NO KEY UPDATE (lockMilestone), so two edits of one
// milestone's evidence queue. The inserts' FK checks take KEY SHARE on the milestone_acs
// row and the covering Specs' documents rows, compatible with every lock the Spec and
// tag paths take (FOR NO KEY UPDATE); no documents row is locked for update (std-39).

import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  COVERS_NOT_MEMBER_CODE,
  EVIDENCE_NOT_AUTHOR_CODE,
  MILESTONE_AC_COVERS_MAX,
  MILESTONE_AC_EVIDENCE_MAX,
} from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import { documentTags, documents, milestoneAcEvidence, milestoneAcSpecs } from "../../db/schema.js";
import { ForbiddenError, NotFoundError, ValidationError } from "../../types/errors.js";
import { mutate, type Mutated, type RequestCtx } from "../mutate.js";
import { assertMilestonesEnabled } from "./switch.js";
import { assertNotDone, lockMilestone, resolveWriteActor, type LockedMilestone, type Tx } from "./write-context.js";
import {
  assertAttributed,
  assertFromMilestonePage,
  cleanAcSeq,
  cleanAcText,
  findMilestoneAc,
} from "./ac-write-context.js";

const SPEC_HANDLE = /^spec-[1-9][0-9]*$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EDIT_KEYS = new Set(["covers", "add", "remove"]);

export interface MilestoneAcEvidenceEdit {
  /** Spec handles (`spec-N`); replaces the AC's covering set. */
  readonly covers?: readonly string[];
  /** One evidence note to append. */
  readonly add?: string;
  /** The id of one of this AC's evidence notes to remove (its author only). */
  readonly remove?: string;
}

/** A covering Spec in the resulting set. */
export interface CoveringSpec {
  readonly id: string;
  readonly handle: string;
  readonly title: string;
  /** False when the Spec no longer carries the milestone's tag ("left the milestone"). */
  readonly member: boolean;
}

export interface CoversChange {
  /** The AC's covering Specs after the write, in handle order. */
  readonly specs: readonly CoveringSpec[];
  /** Handles linked by this write. */
  readonly added: readonly string[];
  /** Handles unlinked by this write. */
  readonly removed: readonly string[];
}

export interface EvidenceNoteAdded {
  readonly id: string;
  readonly body: string;
  /** The author's display snapshot. */
  readonly by: string;
  readonly at: Date;
}

export interface MilestoneAcEvidenceEdited {
  readonly milestoneId: string;
  readonly milestoneHandle: string;
  readonly acId: string;
  readonly seq: number;
  /** `ac-N`. */
  readonly handle: string;
  /** Present when the edit sent `covers`. */
  readonly covers: CoversChange | null;
  /** Present when the edit sent `add`. */
  readonly added: EvidenceNoteAdded | null;
  /** Present when the edit sent `remove`. */
  readonly removed: { readonly id: string } | null;
}

interface CleanEdit {
  readonly covers: readonly string[] | null;
  readonly add: string | null;
  readonly remove: string | null;
}

function cleanCovers(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) throw new ValidationError("'covers' must be a list of Spec handles (spec-N)");
  if (raw.length > MILESTONE_AC_COVERS_MAX) {
    throw new ValidationError(`'covers' can list at most ${MILESTONE_AC_COVERS_MAX} Specs (got ${raw.length})`);
  }
  const handles = raw.map((h) => (typeof h === "string" ? h.trim() : h));
  const bad = handles.find((h) => typeof h !== "string" || !SPEC_HANDLE.test(h));
  if (bad !== undefined) throw new ValidationError(`Name each covering Spec by its handle, spec-N (got ${JSON.stringify(bad)})`);
  return [...new Set(handles as string[])];
}

/** Shape-check the edit: known keys only, at least one part, each valid. Throws; writes nothing. */
function cleanEdit(raw: unknown): CleanEdit {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("An evidence edit takes an object of covers, add and remove");
  }
  const edit = raw as Record<string, unknown>;
  const keys = Object.keys(edit).filter((k) => edit[k] !== undefined);
  const unknownKey = keys.find((k) => !EDIT_KEYS.has(k));
  if (unknownKey) throw new ValidationError(`An evidence edit does not take "${unknownKey}"`);
  if (keys.length === 0) throw new ValidationError("Nothing to change: send covers, add or remove");
  const add = edit.add === undefined ? null : cleanAcText(edit.add, "An evidence note", MILESTONE_AC_EVIDENCE_MAX);
  if (edit.add !== undefined && add === null) throw new ValidationError("An evidence note cannot be empty");
  if (edit.remove !== undefined && (typeof edit.remove !== "string" || !UUID.test(edit.remove))) {
    throw new ValidationError("'remove' names an evidence note by its id");
  }
  return {
    covers: edit.covers === undefined ? null : cleanCovers(edit.covers),
    add,
    remove: edit.remove === undefined ? null : (edit.remove as string).toLowerCase(),
  };
}

const handleOrder = (a: { handle: string }, b: { handle: string }) =>
  Number(a.handle.slice("spec-".length)) - Number(b.handle.slice("spec-".length));

/** The Specs of this Memex named by `handles` (any archive state), and whether each carries `tagId`. */
async function specsByHandle(tx: Tx, memexId: string, tagId: string, handles: readonly string[]) {
  if (handles.length === 0) return [];
  return tx
    .select({
      id: documents.id,
      handle: documents.handle,
      title: documents.title,
      archivedAt: documents.archivedAt,
      member: sql<boolean>`${documentTags.tagId} IS NOT NULL`,
    })
    .from(documents)
    .leftJoin(
      documentTags,
      and(eq(documentTags.docId, documents.id), eq(documentTags.memexId, documents.memexId), eq(documentTags.tagId, tagId)),
    )
    .where(and(eq(documents.memexId, memexId), eq(documents.docType, "spec"), inArray(documents.handle, [...handles])));
}

/** The AC's current covering Specs, with whether each still carries the milestone's tag. */
async function currentCovers(tx: Tx, memexId: string, acId: string, tagId: string): Promise<CoveringSpec[]> {
  return tx
    .select({
      id: documents.id,
      handle: documents.handle,
      title: documents.title,
      member: sql<boolean>`${documentTags.tagId} IS NOT NULL`,
    })
    .from(milestoneAcSpecs)
    .innerJoin(documents, and(eq(documents.id, milestoneAcSpecs.specId), eq(documents.memexId, milestoneAcSpecs.memexId)))
    .leftJoin(
      documentTags,
      and(eq(documentTags.docId, documents.id), eq(documentTags.memexId, documents.memexId), eq(documentTags.tagId, tagId)),
    )
    .where(and(eq(milestoneAcSpecs.milestoneAcId, acId), eq(milestoneAcSpecs.memexId, memexId)));
}

interface CoversPlan {
  readonly current: readonly CoveringSpec[];
  readonly toAdd: readonly CoveringSpec[];
  readonly toRemove: readonly CoveringSpec[];
}

/** Read and check the requested set against what is linked now. Throws; writes nothing. */
async function planCovers(
  tx: Tx,
  memexId: string,
  m: LockedMilestone,
  acId: string,
  requested: readonly string[],
): Promise<CoversPlan> {
  const current = await currentCovers(tx, memexId, acId, m.tagId);
  const linked = new Set(current.map((s) => s.handle));
  const fresh = requested.filter((h) => !linked.has(h));
  const found = new Map((await specsByHandle(tx, memexId, m.tagId, fresh)).map((s) => [s.handle, s]));
  const toAdd: CoveringSpec[] = [];
  for (const handle of fresh) {
    const spec = found.get(handle);
    if (!spec || spec.archivedAt !== null) throw new NotFoundError(`Spec ${handle} not found`);
    if (!spec.member) {
      throw new ValidationError(
        `${handle} doesn't carry ${m.handle}'s tag, so it isn't one of ${m.handle}'s Specs and can't cover its ACs. ` +
          `Add it to ${m.handle} first.`,
        COVERS_NOT_MEMBER_CODE,
      );
    }
    toAdd.push({ id: spec.id, handle: spec.handle, title: spec.title, member: true });
  }
  const keep = new Set(requested);
  return { current, toAdd, toRemove: current.filter((s) => !keep.has(s.handle)) };
}

/** The note `id` on this AC, not yet removed, that the caller may remove. Throws; writes nothing. */
async function checkRemovable(tx: Tx, memexId: string, acId: string, acHandle: string, id: string, userId: string) {
  const [note] = await tx
    .select({ id: milestoneAcEvidence.id, actorUserId: milestoneAcEvidence.actorUserId })
    .from(milestoneAcEvidence)
    .where(
      and(
        eq(milestoneAcEvidence.id, id),
        eq(milestoneAcEvidence.milestoneAcId, acId),
        eq(milestoneAcEvidence.memexId, memexId),
        isNull(milestoneAcEvidence.removedAt),
      ),
    )
    .limit(1);
  if (!note) throw new NotFoundError(`Evidence note not found on ${acHandle}`);
  if (note.actorUserId !== userId) {
    throw new ForbiddenError("Only the person who added an evidence note can remove it.", EVIDENCE_NOT_AUTHOR_CODE);
  }
}

/**
 * Link covering Specs, add an evidence note and/or remove one, on milestone `handle`'s
 * `ac-<seq>`. See the header for what is written and what is refused.
 */
export async function editMilestoneAcEvidence(
  ctx: RequestCtx,
  memexId: string,
  handle: string,
  seq: number,
  edit: MilestoneAcEvidenceEdit,
): Promise<Mutated<MilestoneAcEvidenceEdited>> {
  const clean = cleanEdit(edit);
  const acSeq = cleanAcSeq(seq);
  return runWithMemexId(memexId, async () => {
    await assertMilestonesEnabled(memexId);
    const actor = await resolveWriteActor(ctx);
    assertAttributed(actor, "Changing a milestone AC's evidence");
    if (clean.remove) assertFromMilestonePage(actor, "Removing an evidence note");
    const userId = actor.actorUserId as string;
    return mutate(
      ctx,
      (r: MilestoneAcEvidenceEdited) => ({
        memexId,
        docId: r.milestoneId,
        entity: "milestone_ac",
        action: "updated",
        payload: {
          milestone: r.milestoneHandle,
          ac: r.handle,
          ...(r.covers ? { covers: { added: [...r.covers.added], removed: [...r.covers.removed] } } : {}),
          ...(r.added ? { evidence_added: 1 } : {}),
          ...(r.removed ? { evidence_removed: 1 } : {}),
        },
      }),
      () =>
        db.transaction(async (tx): Promise<MilestoneAcEvidenceEdited> => {
          const m = await lockMilestone(tx, memexId, handle);
          const ac = await findMilestoneAc(tx, memexId, m, acSeq);
          const acHandle = `ac-${ac.seq}`;
          assertNotDone(m, "its ACs' evidence");
          // Every check before the first write (std-53).
          const plan = clean.covers ? await planCovers(tx, memexId, m, ac.id, clean.covers) : null;
          if (clean.remove) await checkRemovable(tx, memexId, ac.id, acHandle, clean.remove, userId);

          const stamp = { actorUserId: actor.actorUserId, actorName: actor.actorName, channel: actor.channel };
          let covers: CoversChange | null = null;
          if (plan) {
            if (plan.toRemove.length > 0) {
              await tx.delete(milestoneAcSpecs).where(
                and(
                  eq(milestoneAcSpecs.milestoneAcId, ac.id),
                  eq(milestoneAcSpecs.memexId, memexId),
                  inArray(milestoneAcSpecs.specId, plan.toRemove.map((s) => s.id)),
                ),
              );
            }
            if (plan.toAdd.length > 0) {
              await tx
                .insert(milestoneAcSpecs)
                .values(plan.toAdd.map((s) => ({ memexId, milestoneAcId: ac.id, specId: s.id, ...stamp })));
            }
            const removedIds = new Set(plan.toRemove.map((s) => s.id));
            covers = {
              specs: [...plan.current.filter((s) => !removedIds.has(s.id)), ...plan.toAdd].sort(handleOrder),
              added: plan.toAdd.map((s) => s.handle).sort((a, b) => handleOrder({ handle: a }, { handle: b })),
              removed: plan.toRemove.map((s) => s.handle).sort((a, b) => handleOrder({ handle: a }, { handle: b })),
            };
          }

          let added: EvidenceNoteAdded | null = null;
          if (clean.add) {
            const [note] = await tx
              .insert(milestoneAcEvidence)
              .values({ memexId, milestoneAcId: ac.id, body: clean.add, ...stamp })
              .returning();
            added = { id: note.id, body: note.body, by: note.actorName as string, at: note.createdAt };
          }

          let removed: { id: string } | null = null;
          if (clean.remove) {
            await tx
              .update(milestoneAcEvidence)
              .set({ removedAt: sql`now()`, removedByUserId: actor.actorUserId, removedByName: actor.actorName })
              .where(
                and(
                  eq(milestoneAcEvidence.id, clean.remove),
                  eq(milestoneAcEvidence.milestoneAcId, ac.id),
                  eq(milestoneAcEvidence.memexId, memexId),
                  isNull(milestoneAcEvidence.removedAt),
                ),
              );
            removed = { id: clean.remove };
          }

          return { milestoneId: m.id, milestoneHandle: m.handle, acId: ac.id, seq: ac.seq, handle: acHandle, covers, added, removed };
        }),
    );
  });
}
