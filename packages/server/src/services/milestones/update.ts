// spec-590 — update a milestone: title, owner, assignees (the whole list), target and
// references (the whole list). Never the stage: Start, Sign off, Mark done and Reopen are
// a person's acts on the page (lifecycle.ts, stage.ts; no update path reaches them), and
// nothing moves a milestone back to Plan. Every field here stays editable while the
// milestone is Done: none of them changes its frozen record (spec-591 dec-9).
//
// Each changed field that history tracks writes its own milestone_events row with
// from / to values — target_changed, owner_changed, assignees_changed (dec-9) — in the
// same transaction as the change; an unchanged value writes nothing. Title and
// references have no history kind: their change is the `milestone/updated` bus event.
//
// Validation is hoisted (std-53): the patch's shape and every field are checked, and
// the owner and assignees proven org members, before the transaction opens. The one
// rule that needs the locked row — a started milestone's target can change but not be
// cleared (dec-6; milestones_target_date_once_started backs it) — is checked under the
// row lock, before any write.
//
// LOCKS: the milestones row FOR NO KEY UPDATE (lockMilestone), then, for a title change
// only, an UPDATE of the milestone's own documents row — one documents row, never a Spec.

import { and, asc, eq, inArray } from "drizzle-orm";
import { db, runWithMemexId } from "../../db/connection.js";
import {
  documents,
  milestoneAssignees,
  milestoneEvents,
  milestones,
  users,
  type MilestoneEventInsert,
  type MilestoneReference,
} from "../../db/schema.js";
import { ValidationError } from "../../types/errors.js";
import { actorName } from "../actor.js";
import { mutate, type Mutated, type RequestCtx } from "../mutate.js";
import { assertMilestonesEnabled } from "./switch.js";
import { assertMembers, normaliseOwner, normaliseUserIds, type PersonSnapshot } from "./people.js";
import { validateReferences, validateTargetDate, validateTitle } from "./input.js";
import { eventRow, lockMilestone, resolveWriteActor, type Tx, type WriteActor } from "./write-context.js";

export interface MilestoneUpdate {
  readonly title?: string;
  readonly ownerUserId?: string;
  readonly assigneeUserIds?: readonly string[];
  /** `YYYY-MM-DD`, or null to clear (refused once started). */
  readonly targetDate?: string | null;
  readonly references?: readonly MilestoneReference[];
}

export type MilestoneField = "title" | "owner" | "assignees" | "target" | "references";

export interface MilestoneUpdated {
  readonly id: string;
  readonly handle: string;
  readonly title: string;
  /** The fields whose value actually changed. */
  readonly changed: readonly MilestoneField[];
}

interface CleanPatch {
  readonly title?: string;
  readonly ownerIds?: string[];
  readonly assigneeIds?: string[];
  readonly targetDate?: string | null;
  readonly references?: MilestoneReference[];
}

const UPDATE_KEYS = new Set(["title", "ownerUserId", "assigneeUserIds", "targetDate", "references"]);

/** Shape-check the patch: known keys only, at least one, each valid. Throws; writes nothing. */
function cleanPatch(raw: unknown): CleanPatch {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("A milestone update takes an object of fields to change");
  }
  const keys = Object.keys(raw).filter((k) => (raw as Record<string, unknown>)[k] !== undefined);
  if (keys.includes("stage")) {
    throw new ValidationError(
      "A milestone's stage is not changed by update. Starting, signing off, marking done and reopening are done by a person, on its page.",
    );
  }
  const unknownKey = keys.find((k) => !UPDATE_KEYS.has(k));
  if (unknownKey) throw new ValidationError(`A milestone update does not take "${unknownKey}"`);
  if (keys.length === 0) throw new ValidationError("Nothing to update: name at least one field");
  const p = raw as MilestoneUpdate;
  return {
    ...(p.title !== undefined ? { title: validateTitle(p.title) } : {}),
    ...(p.ownerUserId !== undefined ? { ownerIds: normaliseOwner(p.ownerUserId) } : {}),
    ...(p.assigneeUserIds !== undefined ? { assigneeIds: normaliseUserIds(p.assigneeUserIds, "Assignees") } : {}),
    ...(p.targetDate !== undefined ? { targetDate: validateTargetDate(p.targetDate) } : {}),
    ...(p.references !== undefined ? { references: validateReferences(p.references) } : {}),
  };
}

async function personOf(tx: Tx, userId: string | null): Promise<PersonSnapshot | null> {
  if (!userId) return null;
  const [u] = await tx.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, userId));
  return u ? { userId, name: actorName(u) } : { userId, name: "a former member" };
}

async function currentAssignees(tx: Tx, milestoneId: string): Promise<PersonSnapshot[]> {
  const rows = await tx
    .select({ userId: milestoneAssignees.userId, name: users.name, email: users.email })
    .from(milestoneAssignees)
    .innerJoin(users, eq(users.id, milestoneAssignees.userId))
    .where(eq(milestoneAssignees.milestoneId, milestoneId))
    .orderBy(asc(milestoneAssignees.addedAt), asc(milestoneAssignees.userId));
  return rows.map((r) => ({ userId: r.userId, name: actorName(r) }));
}

const sameIds = (a: readonly PersonSnapshot[], b: readonly PersonSnapshot[]) =>
  a.length === b.length && [...a.map((p) => p.userId)].sort().join() === [...b.map((p) => p.userId)].sort().join();

/**
 * Change any of a milestone's title, owner, assignees, target or references. Refused
 * (nothing written) when Milestones is off, the patch names a stage or an unknown field,
 * a field is invalid, a person is not an org member, the milestone is not a live one in
 * this Memex, or the update would clear a started milestone's target.
 */
export async function updateMilestone(
  ctx: RequestCtx,
  memexId: string,
  handle: string,
  patch: MilestoneUpdate,
): Promise<Mutated<MilestoneUpdated>> {
  const clean = cleanPatch(patch);
  return runWithMemexId(memexId, async () => {
    await assertMilestonesEnabled(memexId);
    const owner = clean.ownerIds ? (await assertMembers(memexId, clean.ownerIds))[0] : undefined;
    const assignees = clean.assigneeIds ? await assertMembers(memexId, clean.assigneeIds) : undefined;
    const actor: WriteActor = await resolveWriteActor(ctx);

    return mutate(
      ctx,
      (r: MilestoneUpdated) => ({
        memexId,
        docId: r.id,
        entity: "milestone",
        action: "updated",
        payload: { handle: r.handle, changed: [...r.changed] },
      }),
      () =>
        db.transaction(async (tx): Promise<MilestoneUpdated> => {
          const m = await lockMilestone(tx, memexId, handle);
          if (clean.targetDate === null && m.startedAt !== null) {
            throw new ValidationError(
              `${m.handle} has started, so its target date can be changed but cannot be cleared.`,
            );
          }
          const ref = { id: m.id, handle: m.handle };
          const changed: MilestoneField[] = [];
          const events: MilestoneEventInsert[] = [];
          const set: Partial<typeof milestones.$inferInsert> = {};

          if (clean.title !== undefined && clean.title !== m.title) {
            await tx
              .update(documents)
              .set({ title: clean.title })
              .where(and(eq(documents.id, m.id), eq(documents.memexId, memexId)));
            changed.push("title");
          }
          if (owner && owner.userId !== m.ownerUserId) {
            set.ownerUserId = owner.userId;
            events.push(eventRow(memexId, ref, actor, "owner_changed", { from: await personOf(tx, m.ownerUserId), to: owner }));
            changed.push("owner");
          }
          if (clean.targetDate !== undefined && clean.targetDate !== m.targetDate) {
            set.targetDate = clean.targetDate;
            events.push(eventRow(memexId, ref, actor, "target_changed", { from: m.targetDate, to: clean.targetDate }));
            changed.push("target");
          }
          if (clean.references !== undefined) {
            set.references = clean.references;
            changed.push("references");
          }
          if (Object.keys(set).length > 0) {
            await tx.update(milestones).set(set).where(and(eq(milestones.documentId, m.id), eq(milestones.memexId, memexId)));
          }
          if (assignees) {
            const before = await currentAssignees(tx, m.id);
            if (!sameIds(before, assignees)) {
              // Only the difference is written: those who stay keep their row, and so
              // their added_at and their place in the order.
              const keep = new Set(assignees.map((a) => a.userId));
              const had = new Set(before.map((a) => a.userId));
              const removed = before.filter((a) => !keep.has(a.userId)).map((a) => a.userId);
              const added = assignees.filter((a) => !had.has(a.userId));
              if (removed.length > 0) {
                await tx
                  .delete(milestoneAssignees)
                  .where(and(eq(milestoneAssignees.milestoneId, m.id), inArray(milestoneAssignees.userId, removed)));
              }
              if (added.length > 0) {
                await tx
                  .insert(milestoneAssignees)
                  .values(added.map((a) => ({ milestoneId: m.id, memexId, userId: a.userId })));
              }
              events.push(eventRow(memexId, ref, actor, "assignees_changed", { from: before, to: assignees }));
              changed.push("assignees");
            }
          }
          if (events.length > 0) await tx.insert(milestoneEvents).values(events);
          return { id: m.id, handle: m.handle, title: clean.title ?? m.title, changed };
        }),
    );
  });
}
