// spec-590 — create a milestone (S5, S6, S8; dec-11, dec-12).
//
// ONE transaction writes: the `documents` row (doc_type 'milestone', handle ms-N, the
// title — and NO sections: the need starts empty and the page's chips offer them), the
// bound tag when it is new, the 1:1 `milestones` row (rank at the bottom), the
// assignees, the `created` event and one `spec_joined` event per Spec already carrying
// the tag. createDocDraft is deliberately not used: it runs outside any transaction
// (its own mutate()), mints a generic "Purpose" first section for every non-Spec type,
// and seeds the creator as a Spec editor — none of which fits a milestone, and a
// milestone row whose documents row committed alone would be a document with no
// milestone. nextMilestoneHandle is called on the transaction instead, and the handle
// race is retried around the whole transaction (withSeqRetry, as createDocDraft does).
//
// THE TAG (dec-12). Either a new value in the Memex's milestone tag group (refused if
// that value already exists there, case-insensitively — choose it as an existing tag),
// or an existing tag in the group that no other milestone holds. Anything else is
// refused. milestones_tag_id_unique backs "one milestone per tag".
//
// LOCKS (std-39). The transaction first takes the Memex's tag-scope advisory lock
// EXCLUSIVE (see tag-binding.ts), so reading "which Specs carry this tag" cannot race
// a concurrent apply of it, and the group is read as committed; then the milestone-rank
// lock, so the bottom key is computed from a stable last key. It locks no documents
// row: it inserts a new one, and the event FK checks take only KEY SHARE on the Specs.
// Holding the tag-scope lock blocks tag applies in this Memex for the length of one
// short transaction (a handful of indexed statements).
//
// BUS (std-8). A `milestone/created` key, docId = the new milestone, plus `tag/created`
// when the tag is new. The spec_joined rows written at creation are counted in its
// payload (`joinedSpecCount`) rather than given keys of their own: mutate() emits a
// fixed key list, the count is only known inside the transaction, and nothing can be
// subscribed to a milestone that did not exist yet.

import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { keyBetween } from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import {
  documentTags,
  documents,
  memexes,
  milestoneAssignees,
  milestoneEvents,
  milestones,
  tags,
} from "../../db/schema.js";
import { NotFoundError, ValidationError } from "../../types/errors.js";
import { mutate, type Mutated, type RequestCtx } from "../mutate.js";
import { nextMilestoneHandle } from "../documents.js";
import { withSeqRetry } from "../shared/sequence.js";
import { pgError } from "../shared/pg-error.js";
import { isUuid } from "../shared/identifiers.js";
import { assertMilestonesEnabled } from "./switch.js";
import { assertMembers, normaliseOwner, normaliseUserIds } from "./people.js";
import { validateTargetDate, validateTitle } from "./input.js";
import { archivedTagNameReserved, archivedTagNotBindable, validateTagInput } from "../tags.js";
import { lockTagScopeExclusive } from "./tag-binding.js";
import { eventRow, lockMilestoneRank, resolveWriteActor, type Tx } from "./write-context.js";

/** The tag a new milestone binds: a new value in the group, or an existing tag in it. */
export type MilestoneTagChoice =
  | { readonly kind: "new"; readonly value: string }
  | { readonly kind: "existing"; readonly tagId: string };

export interface CreateMilestoneInput {
  readonly title: string;
  readonly ownerUserId: string;
  readonly assigneeUserIds?: readonly string[];
  /** `YYYY-MM-DD` (GMT, dec-6); optional until Start. */
  readonly targetDate?: string | null;
  readonly tag: MilestoneTagChoice;
}

export interface CreatedMilestone {
  readonly id: string;
  readonly memexId: string;
  readonly handle: string;
  readonly title: string;
  readonly tag: { readonly id: string; readonly scope: string; readonly value: string };
  readonly rankKey: string;
  /** The Specs that already carried the tag, each recorded as spec_joined. */
  readonly joinedSpecHandles: readonly string[];
}

interface BoundTag {
  readonly id: string;
  readonly scope: string;
  readonly value: string;
}

function validateTagChoice(raw: unknown): MilestoneTagChoice {
  const choice = raw as Partial<Record<string, unknown>> | null;
  if (choice?.kind === "new" && typeof choice.value === "string") {
    // tags.ts's own rules for a tag value (spec-418 ac-37); the scope is the group.
    return { kind: "new", value: validateTagInput("milestone", choice.value).value };
  }
  if (choice?.kind === "existing" && typeof choice.tagId === "string" && isUuid(choice.tagId)) {
    return { kind: "existing", tagId: choice.tagId };
  }
  throw new ValidationError('A milestone binds a tag: { kind: "new", value } or { kind: "existing", tagId }');
}

async function tagGroupOf(tx: Tx, memexId: string): Promise<string> {
  const [row] = await tx
    .select({ group: memexes.milestoneTagGroup })
    .from(memexes)
    .where(eq(memexes.id, memexId))
    .limit(1);
  if (!row) throw new NotFoundError("Memex not found");
  return row.group;
}

/** An existing tag a new milestone may bind: in this Memex, in the group, live, unbound.
 *  spec-599: an archived tag is refused (restore it first). Bound to a live milestone it
 *  could never be restored (a milestone's tag is restored only with its milestone) nor
 *  joined (an archived tag is never applied). Read under createMilestone's EXCLUSIVE
 *  tag-scope lock, which a standalone archive or restore takes SHARED: no race. */
async function bindableTag(tx: Tx, memexId: string, group: string, tagId: string): Promise<BoundTag> {
  const [tag] = await tx
    .select({ id: tags.id, scope: tags.scope, value: tags.value, archivedAt: tags.archivedAt })
    .from(tags)
    .where(and(eq(tags.id, tagId), eq(tags.memexId, memexId)))
    .limit(1);
  if (!tag) throw new NotFoundError("Tag not found in this Memex");
  if (tag.archivedAt) throw archivedTagNotBindable(tag);
  if (tag.scope === null || tag.scope.toLowerCase() !== group.toLowerCase()) {
    throw new ValidationError(
      `A milestone binds a tag in the milestone tag group "${group}"; "${tag.scope ? `${tag.scope}::` : ""}${tag.value}" is not in it.`,
    );
  }
  const [held] = await tx
    .select({ handle: documents.handle })
    .from(milestones)
    .innerJoin(documents, eq(documents.id, milestones.documentId))
    .where(eq(milestones.tagId, tag.id))
    .limit(1);
  if (held) throw new ValidationError(`The tag "${tag.scope}::${tag.value}" is already bound to ${held.handle}.`);
  return { id: tag.id, scope: tag.scope, value: tag.value };
}

/** Refuse a "new" value the group already has, case-insensitively (dec-8's CI identity).
 *  An archived tag's name is reserved (spec-599 dec-2): the tag service's own refusal. */
async function assertNewValueFree(tx: Tx, memexId: string, group: string, value: string): Promise<void> {
  const [existing] = await tx
    .select({ scope: tags.scope, value: tags.value, archivedAt: tags.archivedAt })
    .from(tags)
    .where(
      and(
        eq(tags.memexId, memexId),
        sql`lower(${tags.scope}) = lower(${group})`,
        sql`lower(${tags.value}) = lower(${value})`,
      ),
    )
    .limit(1);
  if (existing?.archivedAt) throw archivedTagNameReserved();
  if (existing) {
    throw new ValidationError(
      `The tag "${existing.scope}::${existing.value}" already exists. Choose it as an existing tag instead.`,
    );
  }
}

/** The key below every milestone of the Memex (archived ones too, so keys never collide). */
async function bottomRankKey(tx: Tx, memexId: string): Promise<string> {
  const [last] = await tx
    .select({ key: milestones.rankKey })
    .from(milestones)
    .where(eq(milestones.memexId, memexId))
    .orderBy(desc(sql`${milestones.rankKey} COLLATE "C"`))
    .limit(1);
  return keyBetween(last?.key ?? null, null);
}

/** The live Specs carrying the tag — the milestone's members at creation. */
async function specsCarrying(tx: Tx, memexId: string, tagId: string): Promise<Array<{ id: string; handle: string }>> {
  return tx
    .select({ id: documents.id, handle: documents.handle })
    .from(documentTags)
    .innerJoin(documents, and(eq(documents.id, documentTags.docId), eq(documents.memexId, documentTags.memexId)))
    .where(
      and(
        eq(documentTags.memexId, memexId),
        eq(documentTags.tagId, tagId),
        eq(documents.docType, "spec"),
        isNull(documents.archivedAt),
      ),
    )
    .orderBy(documents.handle);
}

/** A unique violation that slipped past the checks above, as the refusal it stands for. */
function mapConflict(err: unknown): never {
  const e = pgError(err);
  if (e?.code === "23505" && e.constraint_name === "milestones_tag_id_unique") {
    throw new ValidationError("That tag is already bound to another milestone.");
  }
  if (e?.code === "23505" && e.constraint_name === "tags_memex_scope_value_ci_unique") {
    throw new ValidationError("That tag already exists. Choose it as an existing tag instead.");
  }
  throw err;
}

/**
 * Create a milestone in Plan, bound to its tag, ranked last. Refused (nothing written)
 * when Milestones is off, the title / target / tag choice is invalid, the owner or an
 * assignee is not a member of the Memex's org, or the tag cannot be bound (dec-12).
 */
export async function createMilestone(
  ctx: RequestCtx,
  memexId: string,
  input: CreateMilestoneInput,
): Promise<Mutated<CreatedMilestone>> {
  const title = validateTitle(input.title);
  const targetDate = input.targetDate === undefined ? null : validateTargetDate(input.targetDate);
  const choice = validateTagChoice(input.tag);
  const ownerIds = normaliseOwner(input.ownerUserId);
  const assigneeIds = normaliseUserIds(input.assigneeUserIds ?? [], "Assignees");

  return runWithMemexId(memexId, async () => {
    await assertMilestonesEnabled(memexId);
    const [owner] = await assertMembers(memexId, ownerIds);
    const assignees = await assertMembers(memexId, assigneeIds);
    const actor = await resolveWriteActor(ctx);

    return mutate(
      ctx,
      [
        (created: CreatedMilestone) => ({
          memexId,
          docId: created.id,
          entity: "milestone",
          action: "created",
          // A count, not the handles: the payload reaches activity_log and analytics,
          // so it stays bounded (std-35). The handles are in the function's result.
          payload: { handle: created.handle, tagId: created.tag.id, joinedSpecCount: created.joinedSpecHandles.length },
        }),
        // A new tag is a catalogue write like any other (std-8): the tag catalogue and
        // TagPicker streams wake on it, as they do for tags.ts's createTag.
        ...(choice.kind === "new" ? [{ memexId, entity: "tag" as const, action: "created" as const }] : []),
      ],
      () =>
        withSeqRetry(
          () =>
            db
              .transaction(async (tx): Promise<CreatedMilestone> => {
                await lockTagScopeExclusive(tx, memexId);
                await lockMilestoneRank(tx, memexId);
                const group = await tagGroupOf(tx, memexId);
                let tag: BoundTag;
                if (choice.kind === "existing") {
                  tag = await bindableTag(tx, memexId, group, choice.tagId);
                } else {
                  await assertNewValueFree(tx, memexId, group, choice.value);
                  const [row] = await tx
                    .insert(tags)
                    .values({ memexId, scope: group, value: choice.value })
                    .returning({ id: tags.id, value: tags.value });
                  tag = { id: row.id, scope: group, value: row.value };
                }

                const handle = await nextMilestoneHandle(memexId, tx);
                const [doc] = await tx
                  .insert(documents)
                  .values({ memexId, handle, title, docType: "milestone", createdByUserId: actor.actorUserId })
                  .returning({ id: documents.id });
                const rankKey = await bottomRankKey(tx, memexId);
                await tx.insert(milestones).values({
                  documentId: doc.id,
                  memexId,
                  tagId: tag.id,
                  ownerUserId: owner.userId,
                  targetDate,
                  rankKey,
                });
                if (assignees.length > 0) {
                  await tx
                    .insert(milestoneAssignees)
                    .values(assignees.map((a) => ({ milestoneId: doc.id, memexId, userId: a.userId })));
                }

                const members = await specsCarrying(tx, memexId, tag.id);
                const ref = { id: doc.id, handle };
                await tx.insert(milestoneEvents).values([
                  eventRow(memexId, ref, actor, "created", {
                    to: { title, tag: `${tag.scope}::${tag.value}`, owner, assignees, targetDate },
                  }),
                  ...members.map((spec) => eventRow(memexId, ref, actor, "spec_joined", { spec })),
                ]);
                return {
                  id: doc.id,
                  memexId,
                  handle,
                  title,
                  tag,
                  rankKey,
                  joinedSpecHandles: members.map((m) => m.handle),
                };
              })
              .catch(mapConflictUnlessHandle),
          "documents_memex_id_handle_unique",
        ),
    );
  });
}

/** Let the handle race reach withSeqRetry; turn every other unique violation into its refusal. */
function mapConflictUnlessHandle(err: unknown): never {
  if (pgError(err)?.constraint_name === "documents_memex_id_handle_unique") throw err;
  return mapConflict(err);
}
