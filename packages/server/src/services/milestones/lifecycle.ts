// spec-590 — a milestone's lifecycle writes: Start (S11; dec-1, dec-6, dec-9), rank
// (S13) and archive. Each is one transaction that writes its row(s) and its
// milestone_events row together (std-8, std-32), under the milestone's row lock.
//
// START records the ORIGINAL PLAN — the counted member Specs (ids + handles), the
// milestone ACs (ids + statements) and the target — in the same single UPDATE that
// sets stage and started_at. It is written once: the UPDATE only matches a milestone
// that has not started, no other write in this module sets started_at or
// original_plan, and there is no way back to Plan. milestones_original_plan_iff_started
// and milestones_target_date_once_started back it. Start is for people only: no MCP
// verb reaches it (t-12); the service itself does not know the surface.
//
// RANK writes exactly one milestones row: a new rank_key from keyBetween over the
// neighbours at the drop point (archived milestones included, so keys never collide).
// It never touches a Spec. The Memex's milestone-rank advisory lock is taken first, so
// two re-ranks (or a re-rank and a create) never read the same neighbours.
//
// ARCHIVE stamps the milestone's documents row (archived_at, reason, who), as archiveDoc
// does for any document, and records `archived`. Nothing is hard-deleted; the bound tag
// stays bound (dec-12: a deleted tag would erase an archived milestone's record).

import { and, asc, eq, sql } from "drizzle-orm";
import { keyBetween } from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import {
  documentTags,
  documents,
  milestoneAcs,
  milestoneEvents,
  milestones,
  type MilestoneOriginalPlan,
} from "../../db/schema.js";
import { NotFoundError, ValidationError } from "../../types/errors.js";
import { ARCHIVE_REASON_MAX_LENGTH } from "../archived-docs.js";
import { mutate, type Mutated, type RequestCtx } from "../mutate.js";
import { assertMilestonesEnabled } from "./switch.js";
import {
  eventRow,
  lockMilestone,
  lockMilestoneRank,
  milestoneNotFound,
  rankPositions,
  resolveWriteActor,
  type LockedMilestone,
  type Tx,
} from "./write-context.js";

// ── Start ───────────────────────────────────────────────────────────────────

// THE COUNTED-SPEC RULE, in one place (the reads apply the same rule; t-7). A member
// Spec counts toward the milestone unless it was Done before the milestone started.
// A Spec's Done time is documents.status_changed_at, which updateDocStatus stamps on
// every phase move, so for a Spec whose status is `done` it is when it (last) became
// Done. At Start, "before the milestone started" means before now: every member Spec
// that is Done now is left out of the original plan, and does not satisfy Start.
const START_NEEDS_SPEC = "Add at least one Spec";
const START_NEEDS_TARGET = "Set a target date";

function isDoneBeforeStart(status: string, doneAt: Date, startedAt: Date): boolean {
  return status === "done" && doneAt.getTime() < startedAt.getTime();
}

/** The member Specs that count at `startedAt`: live Specs carrying the tag, not Done before. */
async function countedSpecs(
  tx: Tx,
  memexId: string,
  tagId: string,
  startedAt: Date,
): Promise<Array<{ id: string; handle: string }>> {
  const rows = await tx
    .select({
      id: documents.id,
      handle: documents.handle,
      status: documents.status,
      statusChangedAt: documents.statusChangedAt,
    })
    .from(documentTags)
    .innerJoin(documents, and(eq(documents.id, documentTags.docId), eq(documents.memexId, documentTags.memexId)))
    .where(
      and(
        eq(documentTags.memexId, memexId),
        eq(documentTags.tagId, tagId),
        eq(documents.docType, "spec"),
        sql`${documents.archivedAt} IS NULL`,
      ),
    )
    .orderBy(asc(documents.handle));
  return rows
    .filter((r) => !isDoneBeforeStart(r.status, r.statusChangedAt, startedAt))
    .map((r) => ({ id: r.id, handle: r.handle }));
}

/** One line per missing condition, Spec first, then target — never an "and/or". */
function startRefusal(m: LockedMilestone, specCount: number): ValidationError | null {
  const missing = [
    ...(specCount === 0 ? [START_NEEDS_SPEC] : []),
    ...(m.targetDate === null ? [START_NEEDS_TARGET] : []),
  ];
  if (missing.length === 0) return null;
  return new ValidationError(`${m.handle} cannot start yet:\n${missing.map((line) => `- ${line}`).join("\n")}`);
}

export interface MilestoneStarted {
  readonly id: string;
  readonly handle: string;
  readonly startedAt: Date;
  readonly originalPlan: MilestoneOriginalPlan;
}

/**
 * Start a milestone in Plan: refused unless it has at least one counted Spec and a
 * target date, naming each missing condition. Records the original plan, once.
 */
export async function startMilestone(
  ctx: RequestCtx,
  memexId: string,
  handle: string,
): Promise<Mutated<MilestoneStarted>> {
  return runWithMemexId(memexId, async () => {
    await assertMilestonesEnabled(memexId);
    const actor = await resolveWriteActor(ctx);
    return mutate(
      ctx,
      (r: MilestoneStarted) => ({ memexId, docId: r.id, entity: "milestone", action: "started", payload: { handle: r.handle } }),
      () =>
        db.transaction(async (tx): Promise<MilestoneStarted> => {
          const m = await lockMilestone(tx, memexId, handle);
          if (m.startedAt !== null || m.stage !== "plan") {
            throw new ValidationError(`${m.handle} has already started; its original plan is recorded.`);
          }
          const startedAt = new Date();
          const specs = await countedSpecs(tx, memexId, m.tagId, startedAt);
          const refusal = startRefusal(m, specs.length);
          if (refusal) throw refusal;
          const acs = await tx
            .select({ id: milestoneAcs.id, statement: milestoneAcs.statement })
            .from(milestoneAcs)
            .where(eq(milestoneAcs.milestoneId, m.id))
            .orderBy(asc(milestoneAcs.seq));
          const originalPlan: MilestoneOriginalPlan = { targetDate: m.targetDate as string, specs, acs };

          const written = await tx
            .update(milestones)
            .set({ stage: "in_progress", startedAt, originalPlan })
            .where(
              and(
                eq(milestones.documentId, m.id),
                eq(milestones.memexId, memexId),
                sql`${milestones.startedAt} IS NULL`,
              ),
            )
            .returning({ id: milestones.documentId });
          if (written.length !== 1) throw new ValidationError(`${m.handle} has already started.`);
          await tx.insert(milestoneEvents).values(
            eventRow(memexId, m, actor, "started", {
              from: { stage: "plan" },
              to: { stage: "in_progress", specs: specs.length, acs: acs.length, targetDate: m.targetDate },
            }),
          );
          return { id: m.id, handle: m.handle, startedAt, originalPlan };
        }),
    );
  });
}

// ── Rank ────────────────────────────────────────────────────────────────────

/** Where a milestone goes in the rank: the top, or directly before / after another. */
export type RankTarget = { readonly top: true } | { readonly before: string } | { readonly after: string };

type Anchor = { readonly side: "top" } | { readonly side: "before" | "after"; readonly handle: string };

function anchorOf(where: RankTarget, self: string): Anchor {
  const w = (where ?? {}) as Partial<Record<"top" | "before" | "after", unknown>>;
  const given = (["top", "before", "after"] as const).filter((k) => w[k] !== undefined);
  if (given.length !== 1) throw new ValidationError("A rank takes exactly one of top, before or after");
  if (given[0] === "top") {
    if (w.top !== true) throw new ValidationError("top must be true");
    return { side: "top" };
  }
  const handle = w[given[0]];
  if (typeof handle !== "string" || handle.length === 0) {
    throw new ValidationError(`${given[0]} must name a milestone by handle`);
  }
  if (handle === self) throw new ValidationError(`${self} cannot be ranked relative to itself`);
  return { side: given[0], handle };
}

export interface MilestoneRanked {
  readonly id: string;
  readonly handle: string;
  readonly rankKey: string;
  /** 1-based positions among the Memex's live milestones, before and after. */
  readonly from: number;
  readonly to: number;
}

/** Every milestone of the Memex in rank order (archived included: they hold keys too). */
async function rankOrder(tx: Tx, memexId: string) {
  return (await tx.execute(sql`
    SELECT m.document_id AS id, m.rank_key AS "rankKey", d.handle, d.archived_at IS NOT NULL AS archived
      FROM milestones m
      JOIN documents d ON d.id = m.document_id AND d.memex_id = m.memex_id
     WHERE m.memex_id = ${memexId}::uuid
     ORDER BY m.rank_key COLLATE "C", m.document_id`)) as unknown as Array<{
    id: string;
    rankKey: string;
    handle: string;
    archived: boolean;
  }>;
}

/** Move a milestone to the top, or before / after another. Writes one milestones row. */
export async function rankMilestone(
  ctx: RequestCtx,
  memexId: string,
  handle: string,
  where: RankTarget,
): Promise<Mutated<MilestoneRanked>> {
  const anchor = anchorOf(where, handle);
  return runWithMemexId(memexId, async () => {
    await assertMilestonesEnabled(memexId);
    const actor = await resolveWriteActor(ctx);
    return mutate(
      ctx,
      (r: MilestoneRanked) => ({
        memexId,
        docId: r.id,
        entity: "milestone",
        action: "ranked",
        payload: { handle: r.handle, from: r.from, to: r.to },
      }),
      () =>
        db.transaction(async (tx): Promise<MilestoneRanked> => {
          await lockMilestoneRank(tx, memexId);
          const m = await lockMilestone(tx, memexId, handle);
          const before = await rankPositions(tx, memexId);
          const rest = (await rankOrder(tx, memexId)).filter((r) => r.id !== m.id);
          let at = 0;
          if (anchor.side !== "top") {
            const i = rest.findIndex((r) => r.handle === anchor.handle && !r.archived);
            if (i < 0) throw milestoneNotFound(anchor.handle);
            at = anchor.side === "after" ? i + 1 : i;
          }
          const rankKey = keyBetween(rest[at - 1]?.rankKey ?? null, rest[at]?.rankKey ?? null);
          await tx
            .update(milestones)
            .set({ rankKey })
            .where(and(eq(milestones.documentId, m.id), eq(milestones.memexId, memexId)));
          const after = await rankPositions(tx, memexId);
          const from = before.get(m.id) as number;
          const to = after.get(m.id) as number;
          await tx
            .insert(milestoneEvents)
            .values(eventRow(memexId, m, actor, "rank_changed", { from: { position: from }, to: { position: to } }));
          return { id: m.id, handle: m.handle, rankKey, from, to };
        }),
    );
  });
}

// ── Archive ─────────────────────────────────────────────────────────────────

export interface MilestoneArchived {
  readonly id: string;
  readonly handle: string;
  readonly archivedAt: Date;
}

/** Archive a live milestone (never a hard delete), with an optional reason. */
export async function archiveMilestone(
  ctx: RequestCtx,
  memexId: string,
  handle: string,
  reason?: string,
): Promise<Mutated<MilestoneArchived>> {
  const why = reason?.trim() || null;
  if (why && why.length > ARCHIVE_REASON_MAX_LENGTH) {
    throw new ValidationError(`An archive reason must be ${ARCHIVE_REASON_MAX_LENGTH} characters or fewer.`);
  }
  return runWithMemexId(memexId, async () => {
    await assertMilestonesEnabled(memexId);
    const actor = await resolveWriteActor(ctx);
    return mutate(
      ctx,
      (r: MilestoneArchived) => ({ memexId, docId: r.id, entity: "milestone", action: "archived", payload: { handle: r.handle } }),
      () =>
        db.transaction(async (tx): Promise<MilestoneArchived> => {
          const m = await lockMilestone(tx, memexId, handle);
          const archivedAt = new Date();
          const [row] = await tx
            .update(documents)
            .set({
              archivedAt,
              archiveReason: why,
              archivedByUserId: actor.actorUserId,
              archivedByName: actor.actorName,
            })
            .where(and(eq(documents.id, m.id), eq(documents.memexId, memexId), sql`${documents.archivedAt} IS NULL`))
            .returning({ id: documents.id });
          if (!row) throw new NotFoundError(`Milestone ${m.handle} not found`);
          await tx.insert(milestoneEvents).values(eventRow(memexId, m, actor, "archived", { to: { archivedAt }, reason: why }));
          return { id: m.id, handle: m.handle, archivedAt };
        }),
    );
  });
}
