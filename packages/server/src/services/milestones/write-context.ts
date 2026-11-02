// spec-590 t-6 — what every milestone write shares, inside the module only: the
// attribution it stamps (std-32), the milestone row it acts on (found by handle in the
// named Memex and locked), and the shape of the milestone_events row it records (dec-9).
//
// Nothing here writes. Every INSERT / UPDATE stays lexically inside its writer's
// mutate() callback, where the std-8 static scan can see it.

import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "../../db/connection.js";
import {
  documents,
  milestones,
  type MilestoneEventInsert,
  type MilestoneEventKind,
  type MilestoneStage,
} from "../../db/schema.js";
import { MILESTONE_DONE_CODE } from "@memex/shared";
import { ConflictError, NotFoundError } from "../../types/errors.js";
import type { RequestCtx } from "../mutate.js";
import { resolveActorColumns } from "../actor.js";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type Channel = NonNullable<RequestCtx["channel"]>;

/** WHO + HOW, resolved once before the write and stamped on every row it records. */
export interface WriteActor {
  readonly actorUserId: string | null;
  readonly actorName: string | null;
  readonly channel: Channel;
}

/**
 * std-32: a milestone write records who and through which surface. The display name is
 * denormalised here (one PK lookup when the ctx did not carry it); an actor id that
 * names no user degrades to unattributed rather than failing the write. A missing
 * channel is a caller defect, never a silent 'server': refused before anything runs.
 */
export async function resolveWriteActor(ctx: RequestCtx): Promise<WriteActor> {
  if (!ctx.channel) {
    throw new Error("A milestone write needs the RequestCtx channel (std-32); none was threaded.");
  }
  const cols = await resolveActorColumns(ctx);
  return { actorUserId: cols.actorUserId, actorName: cols.actorName, channel: ctx.channel };
}

/** The milestone a write acts on, as read under its row lock. */
export interface LockedMilestone {
  readonly id: string;
  readonly handle: string;
  readonly title: string;
  readonly tagId: string;
  readonly ownerUserId: string | null;
  readonly targetDate: string | null;
  readonly stage: MilestoneStage;
  readonly rankKey: string;
  readonly startedAt: Date | null;
  /** spec-603 dec-1: read under the lock, so update.ts's expectedRevision check is exact. */
  readonly revision: number;
}

/** One message for every handle that does not resolve, so nothing about why leaks (std-7). */
export function milestoneNotFound(handle: string): NotFoundError {
  return new NotFoundError(`Milestone ${handle} not found`);
}

/**
 * The one rule for "the live (not archived) milestone `handle` names in this Memex", over
 * milestones joined to its documents row. lockMilestone and readMilestoneStage share it, so
 * the locked and the unlocked read can never disagree about which milestone that is.
 */
function liveMilestoneByHandle(memexId: string, handle: string) {
  return and(milestoneByHandle(memexId, handle), isNull(documents.archivedAt));
}

/** The milestone `handle` names in this Memex, archived or not: what lockMilestone locks. */
function milestoneByHandle(memexId: string, handle: string) {
  return and(eq(milestones.memexId, memexId), eq(documents.docType, "milestone"), eq(documents.handle, handle));
}

const milestoneDocJoin = and(eq(documents.id, milestones.documentId), eq(documents.memexId, milestones.memexId));

/**
 * The live milestone's handle and stage, read WITHOUT a lock, under the caller's tenant
 * context: for a refusal a write hoists above its transaction (std-53) that depends on the
 * stage. The write re-checks under lockMilestone, which the stage may have changed since.
 * Absent, archived and another Memex's milestones are the same not-found (std-7).
 */
export async function readMilestoneStage(
  memexId: string,
  handle: string,
): Promise<Pick<LockedMilestone, "handle" | "stage">> {
  const [row] = await db
    .select({ handle: documents.handle, stage: milestones.stage })
    .from(milestones)
    .innerJoin(documents, milestoneDocJoin)
    .where(liveMilestoneByHandle(memexId, handle))
    .limit(1);
  if (!row) throw milestoneNotFound(handle);
  return row;
}

/**
 * Find a live (not archived) milestone by handle in the named Memex and lock its
 * `milestones` row FOR NO KEY UPDATE for the rest of the transaction, so two writes to
 * one milestone queue rather than act on a stale view. Only the milestones row is
 * locked — never its documents row — so no milestone write ever holds a documents row
 * lock it did not need (std-39 cl-2). Absent, archived and another Memex's milestones
 * are the same not-found.
 *
 * TWO STATEMENTS, ON PURPOSE (spec-608 review). The lock is taken first, by handle, archived
 * or not; everything else is read AFTER it, in a fresh statement. A write queued behind
 * another milestone write resumes once that one commits, but Postgres re-checks only the
 * LOCKED row (EvalPlanQual), never the joined documents row, which keeps the waiting
 * statement's old snapshot. archiveMilestone locks the milestones row and updates only
 * documents.archived_at, so a single locking statement filtering on archived_at would let
 * the queued write through onto a milestone archived a moment ago. Under READ COMMITTED
 * the second statement sees everything committed before it, archived_at and title included.
 */
export async function lockMilestone(tx: Tx, memexId: string, handle: string): Promise<LockedMilestone> {
  const [locked] = await tx
    .select({ id: milestones.documentId })
    .from(milestones)
    .innerJoin(documents, milestoneDocJoin)
    .where(milestoneByHandle(memexId, handle))
    .for("no key update", { of: milestones });
  if (!locked) throw milestoneNotFound(handle);
  const [row] = await tx
    .select({
      id: milestones.documentId,
      handle: documents.handle,
      title: documents.title,
      tagId: milestones.tagId,
      ownerUserId: milestones.ownerUserId,
      targetDate: milestones.targetDate,
      stage: milestones.stage,
      rankKey: milestones.rankKey,
      startedAt: milestones.startedAt,
      revision: milestones.revision,
    })
    .from(milestones)
    .innerJoin(documents, milestoneDocJoin)
    .where(and(eq(milestones.memexId, memexId), eq(milestones.documentId, locked.id), isNull(documents.archivedAt)));
  if (!row) throw milestoneNotFound(handle);
  return row;
}

/**
 * spec-591 dec-9: refuse a write that would make a Done milestone's frozen record untrue
 * (its ACs and acceptance, evidence, Specs joining, stage, rank, order). Called on the
 * milestone as read under its row lock, before the first write (std-53: hoisted). `what`
 * names what can't change, e.g. "its ACs". A 409 with MILESTONE_DONE_CODE, so every
 * surface maps it by code; the title, people and target stay editable (dec-9). The need
 * does NOT: spec-608 dec-4 narrows dec-9, and need-edits.ts refuses every section write on
 * a Done milestone's need through this same check ("its need"), on every route.
 */
export function assertNotDone(
  milestone: Pick<LockedMilestone, "handle" | "stage">,
  what: string,
): void {
  if (milestone.stage !== "done") return;
  throw new ConflictError(
    `${milestone.handle} is Done, so ${what} can't change. Reopen the milestone to change this.`,
    MILESTONE_DONE_CODE,
  );
}

/** A milestone_events row (dec-9) for `milestone`, attributed to `actor`. */
export function eventRow(
  memexId: string,
  milestone: { readonly id: string; readonly handle: string },
  actor: WriteActor,
  kind: MilestoneEventKind,
  detail: {
    from?: unknown;
    to?: unknown;
    reason?: string | null;
    spec?: { readonly id: string; readonly handle: string };
  } = {},
): MilestoneEventInsert {
  return {
    memexId,
    milestoneId: milestone.id,
    milestoneHandle: milestone.handle,
    specId: detail.spec?.id ?? null,
    specHandle: detail.spec?.handle ?? null,
    kind,
    fromValue: detail.from ?? null,
    toValue: detail.to ?? null,
    reason: detail.reason ?? null,
    actorUserId: actor.actorUserId,
    actorName: actor.actorName,
    channel: actor.channel,
  };
}

/**
 * The Memex's milestone-rank advisory lock (transaction-scoped). Every write that
 * computes a rank_key from its neighbours — create (bottom) and rank — takes it first,
 * so two of them never read the same neighbours and mint the same key. It is the only
 * lock a rank takes before its one row; a create takes it after the tag-scope lock.
 * Nothing else takes it, so it forms no cycle (std-39 cl-2).
 */
export async function lockMilestoneRank(tx: Tx, memexId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`memex-milestone-rank:${memexId}`}, 0))`);
}
