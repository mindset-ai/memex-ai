// spec-591 t-4 — settling a leftover Spec at sign-off (dec-12): won't do, or a move to
// another milestone. A leftover is a live member Spec that is not Done, of a milestone
// in Sign off (s-2 "Specs left").
//
// NO NEW WRITE LOGIC. Each act is an existing write path, called with the caller's
// RequestCtx (std-8, std-32):
// - Won't do is an archive (archiveDoc), with the reason it requires here. The archive
//   records spec_archived in the milestone's history itself, marked `via: 'wont_do'`
//   (dec-8, t-5's hook), so nothing here writes milestone_events.
// - Move is "Move here" (addSpecToMilestone): its required reason goes on the spec_left /
//   spec_joined rows the tag service writes, and the join's placement follows after
//   commit with the tag service's own std-53 warning, passed back as sent.
//
// Every input and every refusal is checked BEFORE the write (std-53 cl-9: hoisted,
// never wrapped): the reason, the milestone's stage, the Spec's membership and phase,
// and the destination (not Done, not archived, not this one). t-2's tag binding also
// refuses a join to a Done milestone; the check here is the readable, hoisted one.
//
// Anyone with write access to the Memex settles leftovers (dec-5): there is no owner
// check, and the history names whoever did it. A paused Spec settles like any other and
// its pause is left as it is (dec-11). The helpers below are shared with settle-issue.ts
// (the module's other leftover entry point) and exported for that use only.

import { and, eq, isNull } from "drizzle-orm";
import {
  ARCHIVE_REASON_MAX_LENGTH,
  MILESTONE_DONE_CODE,
  milestoneStageLabel,
  type MilestoneStage,
} from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import { documentTags, documents, milestones } from "../../db/schema.js";
import { ConflictError, NotFoundError, ValidationError } from "../../types/errors.js";
import type { RequestCtx } from "../mutate.js";
import { archiveDoc } from "../documents.js";
import { PLAIN_TEXT_CONTROL_CHARS } from "../issues.js";
import { addSpecToMilestone, cleanMoveReason, findMilestone, type MilestoneHead } from "./membership.js";
import { assertFromMilestonePage } from "./ac-write-context.js";
import { assertMilestonesEnabled } from "./switch.js";
import { milestoneArchived, resolveWriteActor } from "./write-context.js";

/** A trimmed, non-blank, plain-text reason of at most `max` characters; refused otherwise. */
export function requiredReason(raw: unknown, what: string, max: number): string {
  if (raw !== undefined && raw !== null && typeof raw !== "string") {
    throw new ValidationError(`${what} must be text`);
  }
  const reason = typeof raw === "string" ? raw.trim() : "";
  if (reason.length === 0) throw new ValidationError(`${what} needs a reason: say why.`);
  if (reason.length > max) {
    throw new ValidationError(`${what}'s reason must be ${max} characters or fewer (got ${reason.length})`);
  }
  if (PLAIN_TEXT_CONTROL_CHARS.test(reason)) throw new ValidationError(`${what}'s reason must be plain text`);
  return reason;
}

/** The one key of `act` that names the act, refused unless exactly one of `keys` is given. */
export function actKey<K extends string>(act: unknown, keys: readonly K[], what: string): K {
  const fields = act !== null && typeof act === "object" ? (act as Record<string, unknown>) : {};
  const given = keys.filter((k) => fields[k] !== undefined);
  if (given.length !== 1) throw new ValidationError(`${what} takes exactly one of ${keys.join(", ")}`);
  return given[0];
}

/** The fields of the act `key` names, as an object (refused when it is not one). */
export function actFields(act: unknown, key: string): Record<string, unknown> {
  const fields = (act as Record<string, unknown>)[key];
  if (fields === null || typeof fields !== "object" || Array.isArray(fields)) {
    throw new ValidationError(`'${key}' must be an object`);
  }
  return fields as Record<string, unknown>;
}

async function stageOf(memexId: string, milestoneId: string): Promise<MilestoneStage> {
  const [row] = await db
    .select({ stage: milestones.stage })
    .from(milestones)
    .where(and(eq(milestones.memexId, memexId), eq(milestones.documentId, milestoneId)))
    .limit(1);
  if (!row) throw new NotFoundError("Milestone not found");
  return row.stage;
}

/**
 * The live milestone `handle` names, refused unless it is in Sign off. An archived one is
 * refused as archived (spec-599 ac-17); an absent or other-Memex one is not found (std-7).
 */
export async function signOffMilestone(memexId: string, handle: string): Promise<MilestoneHead> {
  const milestone = await findMilestone(memexId, handle, { includeArchived: true });
  if (milestone.archived) throw milestoneArchived(milestone.handle);
  const stage = await stageOf(memexId, milestone.id);
  if (stage !== "sign_off") {
    throw new ConflictError(
      `${milestone.handle} is in ${milestoneStageLabel(stage)}. Leftovers are settled in Sign off.`,
    );
  }
  return milestone;
}

/**
 * A milestone a Spec may be sent to (a move, or a new Spec's tag): in this Memex, not
 * archived and not Done. Refused with a reason a person can act on.
 */
export async function openDestination(memexId: string, handle: unknown): Promise<MilestoneHead> {
  if (typeof handle !== "string" || handle.length === 0) {
    throw new ValidationError("Name the destination milestone by its handle, ms-N");
  }
  const milestone = await findMilestone(memexId, handle, { includeArchived: true });
  if (milestone.archived) {
    throw new ValidationError(`${milestone.handle} is archived. Choose a milestone that isn't.`);
  }
  if ((await stageOf(memexId, milestone.id)) === "done") {
    throw new ConflictError(
      `${milestone.handle} is Done, so Specs can't join it. Choose another milestone, or reopen it first.`,
      MILESTONE_DONE_CODE,
    );
  }
  return milestone;
}

/** A live member Spec of a milestone, as the sign-off acts read it. */
export interface MemberSpec {
  readonly id: string;
  readonly handle: string;
  readonly title: string;
  readonly status: string;
  readonly pausedAt: Date | null;
}

/** The live Spec `specHandle` names that carries `milestone`'s tag; not found otherwise (std-7). */
export async function memberSpec(memexId: string, milestone: MilestoneHead, specHandle: unknown): Promise<MemberSpec> {
  if (typeof specHandle !== "string" || !/^spec-[1-9][0-9]*$/.test(specHandle)) {
    throw new ValidationError("Name the Spec by its handle, spec-N");
  }
  const [row] = await db
    .select({
      id: documents.id,
      handle: documents.handle,
      title: documents.title,
      status: documents.status,
      pausedAt: documents.pausedAt,
    })
    .from(documents)
    .innerJoin(
      documentTags,
      and(eq(documentTags.docId, documents.id), eq(documentTags.memexId, documents.memexId)),
    )
    .where(
      and(
        eq(documents.memexId, memexId),
        eq(documents.docType, "spec"),
        eq(documents.handle, specHandle),
        isNull(documents.archivedAt),
        eq(documentTags.tagId, milestone.tag.id),
      ),
    )
    .limit(1);
  if (!row) throw new NotFoundError(`${specHandle} is not a Spec in ${milestone.handle}`);
  return row;
}

/** Won't do (an archive with its required reason), or a move with its required reason. */
export type LeftoverSpecAct =
  | { readonly wontDo: { readonly reason: string } }
  | { readonly moveTo: { readonly milestone: string; readonly reason: string } };

export interface LeftoverSpecSettled {
  readonly outcome: "wont_do" | "move";
  /** The milestone being signed off. */
  readonly milestone: string;
  readonly spec: { readonly handle: string; readonly title: string };
  /** The destination of a move; null for won't do. */
  readonly movedTo: string | null;
  /** std-53: the move stands, but its placement on the destination failed (the tag service's words). */
  readonly warnings?: readonly string[];
}

type ParsedAct =
  | { readonly kind: "wont_do"; readonly reason: string }
  | { readonly kind: "move"; readonly milestone: unknown; readonly reason: string };

function parseLeftoverAct(act: unknown): ParsedAct {
  const key = actKey(act, ["wontDo", "moveTo"] as const, "Settling a leftover Spec");
  const fields = actFields(act, key);
  if (key === "wontDo") {
    return { kind: "wont_do", reason: requiredReason(fields.reason, "Won't do", ARCHIVE_REASON_MAX_LENGTH) };
  }
  const reason = cleanMoveReason(fields.reason);
  if (reason === null) throw new ValidationError("Moving a Spec to another milestone needs a reason: say why.");
  return { kind: "move", milestone: fields.milestone, reason };
}

/**
 * Settle one leftover Spec of milestone `handle`, in Sign off: mark it won't do (it is
 * archived, with the reason) or move it to another milestone (with the reason). Every
 * refusal comes before the write. The reply says what was done; a move whose placement
 * on the destination failed carries the tag service's warning.
 *
 * Unbranded (no Mutated<T>), like addSpecToMilestone, which the move wraps: a caller that
 * keeps working after this returns must still treat it as a commit (std-53).
 */
export async function settleLeftoverSpec(
  ctx: RequestCtx,
  memexId: string,
  handle: string,
  specHandle: string,
  act: LeftoverSpecAct,
): Promise<LeftoverSpecSettled> {
  const parsed = parseLeftoverAct(act);
  return runWithMemexId(memexId, async () => {
    await assertMilestonesEnabled(memexId);
    // std-32: a missing channel is refused here, before either write path runs; the name
    // resolved once is carried on, as settleIssue does.
    const actor = await resolveWriteActor(ctx);
    // People only (s-3): no MCP path settles a leftover, and the service refuses any
    // channel but the milestone page's too, before either write path runs.
    assertFromMilestonePage(actor, "Settling a leftover Spec");
    const actorCtx: RequestCtx = actor.actorName !== null ? { ...ctx, actorName: actor.actorName } : ctx;
    // ARCHIVE RACE (spec-599 ac-17). This read is unlocked, so an archive of the milestone can
    // commit before the write below. Each act's own history step closes what is left:
    //   - won't do: recordSpecArchiveChange (archive-history.ts) locks the milestone's tag row
    //     FOR SHARE, the row archiveMilestone writes in its transaction, and refuses a
    //     `wont_do` archive of a Spec whose milestone is archived (milestoneArchived), so the
    //     Spec's archive rolls back with it;
    //   - move: nothing to close. The move takes the Spec out of this milestone, which is
    //     exactly what removing an archived milestone's tag from a Spec does on any route, and
    //     that removal is allowed and recorded as spec_left (spec-599 dec-1), as leaving a Done
    //     milestone is (spec-591 dec-9). The destination is re-checked by the tag service.
    const milestone = await signOffMilestone(memexId, handle);
    const spec = await memberSpec(memexId, milestone, specHandle);
    if (spec.status === "done") {
      throw new ValidationError(`${spec.handle} is Done, so it isn't a leftover of ${milestone.handle}.`);
    }
    const base = { milestone: milestone.handle, spec: { handle: spec.handle, title: spec.title } };

    if (parsed.kind === "wont_do") {
      await archiveDoc(memexId, spec.id, actorCtx, parsed.reason, { via: "wont_do" });
      return { ...base, outcome: "wont_do", movedTo: null };
    }

    // Hoisted: the destination is checked before the tag service is asked to write.
    const destination = await openDestination(memexId, parsed.milestone);
    if (destination.id === milestone.id) {
      throw new ValidationError(`${spec.handle} is already in ${milestone.handle}. Choose another milestone.`);
    }
    const moved = await addSpecToMilestone(
      actorCtx,
      memexId,
      destination,
      spec.handle,
      parsed.reason,
      ctx.actorUserId ?? null,
    );
    return {
      ...base,
      outcome: "move",
      movedTo: destination.handle,
      ...(moved.warnings ? { warnings: moved.warnings } : {}),
    };
  });
}
