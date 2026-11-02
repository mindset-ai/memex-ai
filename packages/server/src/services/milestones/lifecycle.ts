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
// verb reaches it (t-12); the service itself does not know the surface. It takes the
// Memex's tag-scope lock EXCLUSIVE before its milestone row lock (the order
// createMilestone uses), so no tag apply can change the membership mid-Start.
//
// RANK writes exactly one milestones row: a new rank_key from keyBetween over the
// neighbours at the drop point (archived milestones included, so keys never collide).
// It never touches a Spec, and a move to where the milestone already sits writes nothing.
// A Done milestone is never re-ranked (spec-591 dec-9), on the no-op path too: it keeps its
// key while Done, so a reopen returns it to its place. The Memex's milestone-rank advisory
// lock is taken first, so no two of a re-rank, a create and a restore (spec-599) ever read
// the same neighbours.
//
// ARCHIVE (spec-599) stamps the milestone's documents row (archived_at, reason, who), as
// archiveDoc does for any document, archives its bound tag, and records `archived`, all in
// ONE transaction: the milestone and its tag change together or not at all (s-2). It is
// allowed from every stage and needs a reason (ac-10). Nothing is hard-deleted; the bound
// tag stays bound (spec-590 dec-12: a deleted tag would erase an archived milestone's
// record), it is only archived, so it is no longer offered or applied.
//
// RESTORE (spec-599 dec-5) is archive's inverse: it clears the documents row's archive
// columns, restores the bound tag, and places the milestone at the BOTTOM of the ranking the
// way createMilestone does (a new key below every milestone, under lockMilestoneRank), the
// move recorded as `rank_changed` beside the `restored` row, both carrying the reason. A
// restored Done milestone takes the bottom key too but has no place in Priorities (Done
// milestones are listed by done_at), so it records `restored` only: a rank_changed with no
// position on either side would say nothing. It never orders Specs (placeSpecs is std-55
// cl-10's order of work, not the ranking).
//
// LOCK ORDER (std-39 cl-2), stated once for both:
//   archive: the milestone row (lockMilestone), then the tag row (archiveOrRestoreTagWithin).
//   restore: the Memex's milestone-rank advisory lock, then the milestone row
//            (lockArchivedMilestone), then the tag row.
// The rank lock comes first, before any row, exactly as rankMilestone takes it, and after
// the tag-scope lock in the one writer that takes both (createMilestone); neither archive nor
// restore takes the tag-scope lock. The tag row comes last: a tag apply holds its row FOR
// SHARE and then only KEY SHARE on the milestones row (recordScopeChange's event FK), which
// FOR NO KEY UPDATE never blocks, so no cycle closes (tag-archive.ts's header).

import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import { ARCHIVE_REASON_MAX_LENGTH, MILESTONE_DONE_CODE, keyBetween } from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import {
  documentTags,
  documents,
  milestoneAcs,
  milestoneEvents,
  milestones,
  type MilestoneOriginalPlan,
} from "../../db/schema.js";
import { ConflictError, ValidationError } from "../../types/errors.js";
import { mutate, type ChangeKey, type Mutated, type RequestCtx } from "../mutate.js";
import { archiveOrRestoreTagWithin } from "../tag-archive.js";
import { requiredReason } from "./leftovers.js";
import { assertMilestonesEnabled } from "./switch.js";
import { specCountedSql } from "./reads.js";
import { milestoneStartBlockers } from "./text.js";
import { lockTagScopeExclusive } from "./tag-binding.js";
import {
  assertNotDone,
  eventRow,
  lockArchivedMilestone,
  lockMilestone,
  lockMilestoneRank,
  milestoneArchived,
  milestoneNotFound,
  resolveWriteActor,
  type LockedMilestone,
  type Tx,
} from "./write-context.js";

// ── Start ───────────────────────────────────────────────────────────────────

// THE COUNTED-SPEC RULE is the reads' own (t-7), used here verbatim so Start, the
// original plan and every progress read agree to the microsecond: specCountedSql with
// `now()` — the transaction's start time, which is also what started_at is set to — so
// a member Spec that is Done now is left out of the original plan and does not satisfy
// Start. The refusal lines are milestoneStartBlockers', so the Start box and the
// refusal read the same words.

/** The member Specs that count at Start: live Specs carrying the tag, not Done before now(). */
async function countedSpecs(tx: Tx, memexId: string, tagId: string): Promise<Array<{ id: string; handle: string }>> {
  return tx
    .select({ id: documents.id, handle: documents.handle })
    .from(documentTags)
    .innerJoin(documents, and(eq(documents.id, documentTags.docId), eq(documents.memexId, documentTags.memexId)))
    .where(
      and(
        eq(documentTags.memexId, memexId),
        eq(documentTags.tagId, tagId),
        eq(documents.docType, "spec"),
        sql`${documents.archivedAt} IS NULL`,
        specCountedSql(documents, sql`now()`),
      ),
    )
    .orderBy(asc(documents.handle));
}

/** One line per missing condition, Spec first, then target — never an "and/or". */
function startRefusal(m: LockedMilestone, countedSpecCount: number): ValidationError | null {
  const missing = milestoneStartBlockers({ countedSpecs: countedSpecCount, targetDate: m.targetDate });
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
          // The tag-scope lock first, EXCLUSIVE, as createMilestone takes it: an apply of
          // the milestone's tag in flight commits before the count, and none can land
          // between the count and this commit, so the original plan is the membership
          // as it stood at Start.
          await lockTagScopeExclusive(tx, memexId);
          const m = await lockMilestone(tx, memexId, handle);
          if (m.startedAt !== null || m.stage !== "plan") {
            throw new ValidationError(`${m.handle} has already started; its original plan is recorded.`);
          }
          const specs = await countedSpecs(tx, memexId, m.tagId);
          const refusal = startRefusal(m, specs.length);
          if (refusal) throw refusal;
          const acs = await tx
            .select({ id: milestoneAcs.id, statement: milestoneAcs.statement })
            .from(milestoneAcs)
            // spec-608 dec-2: an AC removed in Plan is not part of the plan Start records.
            .where(and(eq(milestoneAcs.milestoneId, m.id), eq(milestoneAcs.status, "active")))
            .orderBy(asc(milestoneAcs.seq));
          const originalPlan: MilestoneOriginalPlan = { targetDate: m.targetDate as string, specs, acs };

          // started_at = now(): the same instant the counted-Spec rule just used.
          const written = await tx
            .update(milestones)
            .set({ stage: "in_progress", startedAt: sql`now()`, originalPlan })
            .where(
              and(
                eq(milestones.documentId, m.id),
                eq(milestones.memexId, memexId),
                sql`${milestones.startedAt} IS NULL`,
              ),
            )
            .returning({ id: milestones.documentId, startedAt: milestones.startedAt });
          if (written.length !== 1) throw new ValidationError(`${m.handle} has already started.`);
          const startedAt = written[0].startedAt as Date;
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
  /** 1-based positions in Priorities (live milestones not Done), before and after. */
  readonly from: number;
  readonly to: number;
}

interface RankRow {
  readonly id: string;
  readonly rankKey: string;
  readonly handle: string;
  readonly archived: boolean;
  readonly stage: LockedMilestone["stage"];
}

/** Every milestone of the Memex in rank order (archived included: they hold keys too). */
async function rankOrder(reader: Pick<Tx, "execute">, memexId: string): Promise<RankRow[]> {
  return (await reader.execute(sql`
    SELECT m.document_id AS id, m.rank_key AS "rankKey", d.handle, d.archived_at IS NOT NULL AS archived, m.stage
      FROM milestones m
      JOIN documents d ON d.id = m.document_id AND d.memex_id = m.memex_id
     WHERE m.memex_id = ${memexId}::uuid
     ORDER BY m.rank_key COLLATE "C", m.document_id`)) as unknown as RankRow[];
}

type RankPlan =
  | { readonly moves: true; readonly rankKey: string; readonly from: number; readonly to: number }
  | { readonly moves: false; readonly rankKey: string; readonly from: number };

/**
 * Where the move lands. Positions count the milestones Priorities lists (live and not Done,
 * spec-591 dec-10: what the page shows); the key is computed against every milestone,
 * archived and Done ones included, so it never collides and a reopened milestone returns
 * to its place. A move that leaves the milestone at the same position does not move it. A
 * Done milestone is not in the list, so it is refused as an anchor.
 */
function planRank(order: readonly RankRow[], self: RankRow, anchor: Anchor): RankPlan {
  const live = order.filter((r) => !r.archived && r.stage !== "done");
  const from = live.findIndex((r) => r.id === self.id) + 1;
  const liveRest = live.filter((r) => r.id !== self.id);
  const rest = order.filter((r) => r.id !== self.id);
  let liveAt = 0;
  let at = 0;
  if (anchor.side !== "top") {
    const liveIdx = liveRest.findIndex((r) => r.handle === anchor.handle);
    if (liveIdx < 0) throw anchorRefusal(order, anchor.handle);
    const idx = rest.findIndex((r) => r.id === liveRest[liveIdx].id);
    liveAt = anchor.side === "after" ? liveIdx + 1 : liveIdx;
    at = anchor.side === "after" ? idx + 1 : idx;
  }
  const to = liveAt + 1;
  if (to === from) return { moves: false, rankKey: self.rankKey, from };
  return { moves: true, rankKey: keyBetween(rest[at - 1]?.rankKey ?? null, rest[at]?.rankKey ?? null), from, to };
}

/** A Done anchor is refused by name (dec-9); an absent or archived one is not found (std-7). */
function anchorRefusal(order: readonly RankRow[], handle: string): Error {
  const done = order.find((r) => r.handle === handle && !r.archived && r.stage === "done");
  if (!done) return milestoneNotFound(handle);
  return new ConflictError(
    `${handle} is Done, so it is not in the ranked list to move beside. Reopen the milestone to change this.`,
    MILESTONE_DONE_CODE,
  );
}

/** The milestone being ranked: not found when absent, the archived refusal when archived (ac-17). */
function liveRow(order: readonly RankRow[], handle: string): RankRow {
  const row = order.find((r) => r.handle === handle);
  if (!row) throw milestoneNotFound(handle);
  if (row.archived) throw milestoneArchived(row.handle);
  return row;
}

/**
 * Move a milestone to the top, or before / after another. Writes one milestones row and
 * one rank_changed event — or nothing at all when the milestone is already there (the
 * reply is then silent on the bus, as archiveDoc's idempotent path is).
 */
export async function rankMilestone(
  ctx: RequestCtx,
  memexId: string,
  handle: string,
  where: RankTarget,
): Promise<Mutated<MilestoneRanked>> {
  const anchor = anchorOf(where, handle);
  return runWithMemexId(memexId, async () => {
    await assertMilestonesEnabled(memexId);
    const key = (r: MilestoneRanked) => ({
      memexId,
      docId: r.id,
      entity: "milestone" as const,
      action: "ranked" as const,
      payload: { handle: r.handle, from: r.from, to: r.to },
    });

    // The common no-op (a drop where it already sits) is answered from a plain read,
    // with no lock, no write and no bus event.
    const seen = await rankOrder(db, memexId);
    const self = liveRow(seen, handle);
    assertNotDone(self, "its rank");
    const preview = planRank(seen, self, anchor);
    if (!preview.moves) {
      const unchanged = { id: self.id, handle, rankKey: preview.rankKey, from: preview.from, to: preview.from };
      return mutate(ctx, key, async () => unchanged, { silent: true });
    }

    const actor = await resolveWriteActor(ctx);
    return mutate(ctx, key, () =>
      db.transaction(async (tx): Promise<MilestoneRanked> => {
        await lockMilestoneRank(tx, memexId);
        const m = await lockMilestone(tx, memexId, handle);
        assertNotDone(m, "its rank");
        const order = await rankOrder(tx, memexId);
        const plan = planRank(order, liveRow(order, m.handle), anchor);
        // Moved into place by a concurrent re-rank since the read above: nothing to write.
        if (!plan.moves) return { id: m.id, handle: m.handle, rankKey: plan.rankKey, from: plan.from, to: plan.from };
        await tx
          .update(milestones)
          .set({ rankKey: plan.rankKey })
          .where(and(eq(milestones.documentId, m.id), eq(milestones.memexId, memexId)));
        await tx.insert(milestoneEvents).values(
          eventRow(memexId, m, actor, "rank_changed", { from: { position: plan.from }, to: { position: plan.to } }),
        );
        return { id: m.id, handle: m.handle, rankKey: plan.rankKey, from: plan.from, to: plan.to };
      }),
    );
  });
}

// ── Archive and restore ─────────────────────────────────────────────────────

export interface MilestoneArchived {
  readonly id: string;
  readonly handle: string;
  readonly archivedAt: Date;
  /** The bound tag, archived with it in the same transaction. */
  readonly tagId: string;
}

export interface MilestoneRestored {
  readonly id: string;
  readonly handle: string;
  /** The stage it comes back in: the one it was archived in. */
  readonly stage: LockedMilestone["stage"];
  /** Its new key, below every other milestone (dec-5). */
  readonly rankKey: string;
  /** 1-based position in Priorities, the bottom; null for a Done milestone (not in Priorities). */
  readonly position: number | null;
  /** The bound tag, restored with it in the same transaction. */
  readonly tagId: string;
}

/** The tag catalogue's key for a tag whose archive state changed (tags.ts's tagArchiveKey shape). */
function tagKey(memexId: string, tagId: string, archived: boolean): ChangeKey {
  return { memexId, entity: "tag", action: "updated", payload: { tagId, archived } };
}

/**
 * Archive a live milestone at any stage (never a hard delete), with a required reason, and
 * its bound tag with it, in one transaction (see ARCHIVE and LOCK ORDER above).
 */
export async function archiveMilestone(
  ctx: RequestCtx,
  memexId: string,
  handle: string,
  reason: string | null | undefined,
): Promise<Mutated<MilestoneArchived>> {
  const why = requiredReason(reason, "Archiving a milestone", ARCHIVE_REASON_MAX_LENGTH);
  return runWithMemexId(memexId, async () => {
    await assertMilestonesEnabled(memexId);
    const actor = await resolveWriteActor(ctx);
    return mutate(
      ctx,
      [
        (r: MilestoneArchived) => ({ memexId, docId: r.id, entity: "milestone", action: "archived", payload: { handle: r.handle } }),
        (r: MilestoneArchived) => tagKey(memexId, r.tagId, true),
      ],
      () =>
        db.transaction(async (tx): Promise<MilestoneArchived> => {
          // The milestone row first (an archived one is refused here), then the tag row.
          const m = await lockMilestone(tx, memexId, handle);
          // The database clock (now(), the transaction's start), the same instant the
          // `archived` row's created_at defaults to, so the page's banner (archived_at) and
          // the burn-up's Archived line (the event) always name the same day.
          const [row] = await tx
            .update(documents)
            .set({
              archivedAt: sql`now()`,
              archiveReason: why,
              archivedByUserId: actor.actorUserId,
              archivedByName: actor.actorName,
            })
            .where(and(eq(documents.id, m.id), eq(documents.memexId, memexId), sql`${documents.archivedAt} IS NULL`))
            .returning({ id: documents.id, archivedAt: documents.archivedAt });
          if (!row) throw milestoneArchived(m.handle);
          const archivedAt = row.archivedAt as Date;
          await archiveOrRestoreTagWithin(tx, memexId, m.tagId, actor, "archive");
          await tx.insert(milestoneEvents).values(eventRow(memexId, m, actor, "archived", { to: { archivedAt }, reason: why }));
          return { id: m.id, handle: m.handle, archivedAt, tagId: m.tagId };
        }),
    );
  });
}

/** The key below every OTHER milestone of the Memex (archived ones too, so keys never collide). */
async function keyBelowOthers(tx: Tx, memexId: string, milestoneId: string): Promise<string> {
  const [last] = await tx
    .select({ key: milestones.rankKey })
    .from(milestones)
    .where(and(eq(milestones.memexId, memexId), ne(milestones.documentId, milestoneId)))
    .orderBy(desc(sql`${milestones.rankKey} COLLATE "C"`))
    .limit(1);
  return keyBetween(last?.key ?? null, null);
}

/**
 * Restore an archived milestone of this Memex, with a required reason: it comes back in the
 * stage it was archived in, at the bottom of the ranking, with its tag (dec-5). A live,
 * absent or other-Memex handle is not found (std-7). See RESTORE and LOCK ORDER above.
 */
export async function restoreMilestone(
  ctx: RequestCtx,
  memexId: string,
  handle: string,
  reason: string | null | undefined,
): Promise<Mutated<MilestoneRestored>> {
  const why = requiredReason(reason, "Restoring a milestone", ARCHIVE_REASON_MAX_LENGTH);
  return runWithMemexId(memexId, async () => {
    await assertMilestonesEnabled(memexId);
    const actor = await resolveWriteActor(ctx);
    return mutate(
      ctx,
      [
        (r: MilestoneRestored) => ({
          memexId,
          docId: r.id,
          entity: "milestone",
          action: "updated",
          payload: { handle: r.handle, changed: ["archive", "rank"], restored: true },
          narrative: `restored ${r.handle}`,
        }),
        (r: MilestoneRestored) => tagKey(memexId, r.tagId, false),
      ],
      () =>
        db.transaction(async (tx): Promise<MilestoneRestored> => {
          await lockMilestoneRank(tx, memexId);
          const m = await lockArchivedMilestone(tx, memexId, handle);
          const [row] = await tx
            .update(documents)
            .set({ archivedAt: null, archiveReason: null, archivedByUserId: null, archivedByName: null })
            .where(and(eq(documents.id, m.id), eq(documents.memexId, memexId), sql`${documents.archivedAt} IS NOT NULL`))
            .returning({ id: documents.id });
          if (!row) throw milestoneNotFound(handle);
          await archiveOrRestoreTagWithin(tx, memexId, m.tagId, actor, "restore");
          const rankKey = await keyBelowOthers(tx, memexId, m.id);
          await tx
            .update(milestones)
            .set({ rankKey })
            .where(and(eq(milestones.documentId, m.id), eq(milestones.memexId, memexId)));
          const live = (await rankOrder(tx, memexId)).filter((r) => !r.archived && r.stage !== "done");
          const at = live.findIndex((r) => r.id === m.id);
          const position = at < 0 ? null : at + 1;
          await tx.insert(milestoneEvents).values([
            eventRow(memexId, m, actor, "restored", { from: { archived: true }, to: { stage: m.stage }, reason: why }),
            ...(position === null
              ? []
              : [eventRow(memexId, m, actor, "rank_changed", { from: { position: null }, to: { position }, reason: why })]),
          ]);
          return { id: m.id, handle: m.handle, stage: m.stage, rankKey, position, tagId: m.tagId };
        }),
    );
  });
}
