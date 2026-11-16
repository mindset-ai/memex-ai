// spec-590 — the milestone module's side of the tag service (Architecture, B1 module
// shape; dec-9, dec-12; std-51). services/tags.ts reaches milestones through EXACTLY
// these three functions and knows nothing else about them: no milestone table is
// queried from tags.ts, and there is no hook registry (a seam needs two adapters, and
// milestones would be the only one).
//
// THE CONTRACT, for t-8's call sites in services/tags.ts:
//
//   boundMilestoneFor(memexId, tagIds)
//     Before a tag write, outside its transaction: which of these tags is bound to a
//     milestone, and to which. setTagOnDoc asks about the tag it is adding and the
//     same-scope tags it may displace; removeTagFromDoc about the tag it removes. The
//     answer sizes the mutate() key list — one `milestone/spec_joined` or
//     `milestone/spec_left` key per affected milestone, docId = BoundMilestone.
//     milestoneId — because mutate() emits a fixed list of keys. Archived milestones
//     are included (their record still reads through the tag). listMemexTagsWithCounts
//     asks about the whole catalogue at once (t-37), so the Manage-tags page knows a
//     bound tag before anyone presses Delete: any number of ids, one query (std-39).
//
//   recordScopeChange(tx, change)
//     Inside the tag write's transaction, after lockSpecRow and the shared tag-scope
//     lock, once the link change is known: pass the tag actually linked (only when a
//     row was inserted — re-applying a tag is not a join) and the tags whose links were
//     actually deleted (the displaced same-scope tags, or the removed tag). It writes
//     the spec_joined / spec_left rows for whatever milestones those tags are bound to
//     AS COMMITTED NOW — re-read inside the transaction, so a milestone created between
//     the caller's boundMilestoneFor and its write is still recorded (see the lock note
//     below). Returns what it wrote. Runs whatever the Milestones switch says: switching
//     off hides milestones, it never stops recording their scope.
//     spec-591 dec-9: a join into a DONE milestone is refused here (a 409 with
//     MILESTONE_DONE_CODE, naming the Spec and the milestone), which rolls the tag write
//     back: a Done milestone's Specs are its frozen record. Every join route (the tag
//     picker, MCP, "Move here") reaches it. A Spec leaving a Done milestone is allowed
//     and recorded as ever.
//
//   assertTagChangeAllowed(tag, change, reader?)
//     Before deleteTag / renameTag / archiveTag / restoreTag write (each inside its
//     transaction, after its lock on the tag). Refuses deleting a bound tag (archived
//     milestones included), renaming a bound tag out of the Memex's milestone tag group,
//     and archiving or restoring a bound tag on its own (spec-599 s-2: a milestone's tag
//     is archived and restored WITH its milestone, through the milestone's own composed
//     archive, which never asks this), naming the milestone (dec-12). A rename within
//     the group, in any case, is allowed: the milestone follows the stable tag id. Also
//     runs whatever the switch says. ON DELETE RESTRICT on milestones.tag_id is the
//     backstop for delete.
//
// LOCKS (std-39 cl-2, cl-8). recordScopeChange takes no lock of its own: it reads the
// milestones bound to the given tags and the Spec's handle (a row its caller already
// holds FOR NO KEY UPDATE), and inserts milestone_events rows, whose FK checks take
// KEY SHARE on the milestones and documents rows — compatible with every lock the
// milestone writes take (FOR NO KEY UPDATE). So the tag path still holds exactly one
// documents row lock. createMilestone, which binds a tag that may already be on Specs,
// takes the Memex's tag-scope advisory lock EXCLUSIVE (lockTagScopeExclusive below)
// before it reads which Specs carry the tag: an apply already holding the lock shared
// commits first and its Spec is then read and recorded by the create; an apply that
// starts after waits for the create to commit and then records its own spec_joined,
// because recordScopeChange re-reads the binding inside its transaction. Either way the
// history has no gap. The advisory key MUST equal services/tags.ts's tagScopeLockKey
// (a test pins both sources to the same literal). tags.ts keeps its own copy because it
// reaches this module through exactly three functions (spec-590 ac-44); every milestone
// path that must queue with tag applies takes the lock through lockTagScopeShared /
// lockTagScopeExclusive below, never a copied literal (spec-591).

import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { TAG_MILESTONE_BOUND_CODE } from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import {
  documentTags,
  documents,
  memexes,
  milestoneEvents,
  milestones,
  users,
  type MilestoneStage,
  type Tag,
} from "../../db/schema.js";
import { ConflictError, ValidationError } from "../../types/errors.js";
import type { RequestCtx } from "../mutate.js";
import { MILESTONE_DONE_CODE } from "@memex/shared";
import { eventRow, milestoneArchived, type Tx, type WriteActor } from "./write-context.js";

/** A milestone a tag is bound to, as the tag service needs it. */
export interface BoundMilestone {
  readonly tagId: string;
  /** The milestone's documents.id — the docId of its bus keys. */
  readonly milestoneId: string;
  readonly handle: string;
  /** The milestone's title. Only a surface that has checked the switch may show it (ac-38). */
  readonly title: string;
  readonly archived: boolean;
  /** The milestone's stage (spec-598 dec-3: a Spec's orientation read names it). */
  readonly stage: MilestoneStage;
}

/** A Spec's link change, as the tag write made it. */
export interface ScopeChange {
  readonly memexId: string;
  readonly specId: string;
  /** The tag whose link was inserted, if any. */
  readonly joinedTagId?: string | null;
  /** The tags whose links were deleted (displaced same-scope tags, or the removed tag). */
  readonly leftTagIds?: readonly string[];
  /** The tag write's own ctx: its actor and channel attribute the rows (std-32). */
  readonly ctx: RequestCtx;
  /** Why, when the surface asked (spec-593 adds the asking). Blank is stored as none. */
  readonly reason?: string | null;
}

export interface ScopeChangeRecorded {
  readonly joined: BoundMilestone | null;
  readonly left: readonly BoundMilestone[];
}

/** The catalogue change the tag service is about to make. */
export type TagChange =
  | { readonly kind: "delete" }
  | { readonly kind: "rename"; readonly newScope: string | null }
  // spec-599 s-2: a standalone archive or restore of the tag (no reason, dec-4).
  | { readonly kind: "archive" }
  | { readonly kind: "restore" };

/** Anything that can run a SELECT: `db`, or the caller's transaction. */
export type BindingReader = Pick<Tx, "select">;

// THE BINDING RULE, stated once: a tag is bound to the milestone whose `milestones.tag_id`
// it is (UNIQUE), in the same Memex, named by that milestone's documents row (archived
// milestones included). Every read below selects these columns over this join and maps
// them through toBound; none spells the rule a second way. Built per call, never at import:
// the tag service imports this module, and suites that mock the schema without `milestones`
// (the llm streaming routes) must still load it.
const bindingColumns = () => ({
  tagId: milestones.tagId,
  milestoneId: milestones.documentId,
  handle: documents.handle,
  title: documents.title,
  archivedAt: documents.archivedAt,
  stage: milestones.stage,
});
const milestoneDocJoin = () => and(eq(documents.id, milestones.documentId), eq(documents.memexId, milestones.memexId));

function toBound(r: {
  tagId: string;
  milestoneId: string;
  handle: string;
  title: string;
  archivedAt: Date | null;
  stage: MilestoneStage;
}): BoundMilestone {
  return {
    tagId: r.tagId,
    milestoneId: r.milestoneId,
    handle: r.handle,
    title: r.title,
    archived: r.archivedAt !== null,
    stage: r.stage,
  };
}

async function readBindings(
  reader: BindingReader,
  memexId: string,
  tagIds: readonly string[],
): Promise<Map<string, BoundMilestone>> {
  if (tagIds.length === 0) return new Map();
  // Growth (std-39): one bind parameter per distinct id. The tag writes pass a handful;
  // listMemexTagsWithCounts passes the whole catalogue (t-37), which stays far below
  // Postgres's 65,535-parameter limit for any realistic Memex. A catalogue that could
  // approach it should move to a join on tags.memex_id instead of an id list.
  const rows = await reader
    .select(bindingColumns())
    .from(milestones)
    .innerJoin(documents, milestoneDocJoin())
    .where(and(eq(milestones.memexId, memexId), inArray(milestones.tagId, [...new Set(tagIds)])));
  return new Map(rows.map((r) => [r.tagId, toBound(r)]));
}

/**
 * The bindings of the tags a Spec carries, in ONE indexed statement: document_tags by
 * (memex_id, doc_id), then the binding join. `enabledOnly` also joins the Memex's
 * Milestones switch, so a switched-off Memex reads as no bindings in the same statement.
 */
async function readSpecBindings(
  reader: BindingReader,
  memexId: string,
  specId: string,
  enabledOnly: boolean,
): Promise<BoundMilestone[]> {
  const base = reader
    .select(bindingColumns())
    .from(documentTags)
    .innerJoin(milestones, and(eq(milestones.memexId, documentTags.memexId), eq(milestones.tagId, documentTags.tagId)))
    .innerJoin(documents, milestoneDocJoin())
    .$dynamic();
  const scoped = enabledOnly
    ? base.innerJoin(memexes, and(eq(memexes.id, documentTags.memexId), eq(memexes.milestonesEnabled, true)))
    : base;
  const rows = await scoped.where(and(eq(documentTags.memexId, memexId), eq(documentTags.docId, specId)));
  return rows.map(toBound);
}

/**
 * The milestones a Spec belongs to now: the bindings of the tags it carries (archived
 * milestones included), as boundMilestoneFor reports them. One indexed statement through
 * `reader`, so a caller inside a transaction reads what it will commit against
 * (spec-591: the archive / restore history hook finds its milestone this way). Never
 * consults the Milestones switch.
 */
export async function bindingsOfSpec(
  reader: BindingReader,
  memexId: string,
  specId: string,
): Promise<BoundMilestone[]> {
  return readSpecBindings(reader, memexId, specId, false);
}

/**
 * bindingsOfSpec, but empty while the Memex has Milestones switched off (std-55 cl-11),
 * in the same one statement: for milestone-aware code that must behave as if milestones
 * did not exist when off (spec-592 dec-4: a Spec's phase history, phase-history.ts).
 */
export async function bindingsOfSpecWhenEnabled(
  reader: BindingReader,
  memexId: string,
  specId: string,
): Promise<BoundMilestone[]> {
  return readSpecBindings(reader, memexId, specId, true);
}

/** Which of `tagIds` are bound to a milestone in this Memex, keyed by tag id. One query. */
export async function boundMilestoneFor(
  memexId: string,
  tagIds: readonly string[],
): Promise<ReadonlyMap<string, BoundMilestone>> {
  return runWithMemexId(memexId, () => readBindings(db, memexId, tagIds));
}

/** The actor columns for the history rows, read through the caller's transaction. */
async function actorFor(tx: Tx, ctx: RequestCtx): Promise<WriteActor> {
  if (!ctx.channel) {
    throw new Error("recordScopeChange needs the tag write's RequestCtx channel (std-32); none was threaded.");
  }
  if (!ctx.actorUserId) return { actorUserId: null, actorName: ctx.actorName ?? null, channel: ctx.channel };
  const [user] = await tx
    .select({ name: users.name, email: users.email })
    .from(users)
    .where(eq(users.id, ctx.actorUserId))
    .limit(1);
  if (!user) return { actorUserId: null, actorName: ctx.actorName ?? null, channel: ctx.channel };
  const name = ctx.actorName ?? (user.name?.trim() ? user.name.trim() : user.email);
  return { actorUserId: ctx.actorUserId, actorName: name, channel: ctx.channel };
}

/**
 * Record a Spec joining and/or leaving milestones, in the tag write's own transaction
 * (see the contract above). Writes nothing when no tag involved is bound, or when the
 * document is not a Spec (only Specs are members).
 */
export async function recordScopeChange(tx: Tx, change: ScopeChange): Promise<ScopeChangeRecorded> {
  const left = change.leftTagIds ?? [];
  const joinedTagId = change.joinedTagId ?? null;
  const bindings = await readBindings(tx, change.memexId, joinedTagId ? [joinedTagId, ...left] : left);
  const joined = joinedTagId ? (bindings.get(joinedTagId) ?? null) : null;
  const leftMilestones = left.flatMap((id) => (bindings.has(id) ? [bindings.get(id) as BoundMilestone] : []));
  if (!joined && leftMilestones.length === 0) return { joined: null, left: [] };

  const [row] = await tx
    .select({
      id: documents.id,
      handle: documents.handle,
      title: documents.title,
      status: documents.status,
      statusChangedAt: documents.statusChangedAt,
    })
    .from(documents)
    .where(and(eq(documents.id, change.specId), eq(documents.memexId, change.memexId), eq(documents.docType, "spec")))
    .limit(1);
  if (!row) return { joined: null, left: [] };
  const spec = { id: row.id, handle: row.handle };
  // spec-599 (ac-17, dec-1): an archived milestone takes no new Spec, whatever route tagged
  // it. The tag service already refuses applying an archived tag (and archiving a milestone
  // archives its tag, migration 0178 backfilling the ones archived before); this backstops
  // that refusal here, where every join is recorded. Leaving one stays allowed (dec-1).
  if (joined?.archived) throw milestoneArchived(joined.handle);
  if (joined) await refuseJoiningDone(tx, joined, spec.handle);

  const actor = await actorFor(tx, change.ctx);
  const reason = change.reason?.trim() ? change.reason.trim() : null;
  const asRef = (m: BoundMilestone) => ({ id: m.milestoneId, handle: m.handle });
  const rows = [
    // spec-591 dec-16: a spec_left row keeps the Spec as it was when it left (from_value), so
    // the Done record can still name it, and tell whether it was Done before Start, once its
    // documents row is out of reach: a Spec moved to another Memex (done-record.ts readLeft).
    ...leftMilestones.map((m) =>
      eventRow(change.memexId, asRef(m), actor, "spec_left", {
        spec,
        reason,
        from: { title: row.title, status: row.status, statusChangedAt: row.statusChangedAt },
      }),
    ),
    ...(joined ? [eventRow(change.memexId, asRef(joined), actor, "spec_joined", { spec, reason })] : []),
  ];
  await tx.insert(milestoneEvents).values(rows);
  return { joined, left: leftMilestones };
}

/**
 * spec-591 dec-9: refuse a Spec joining a Done milestone, before anything is recorded.
 * The stage is read through the tag write's transaction, under its shared tag-scope lock,
 * which Mark done takes EXCLUSIVE: so a join and a Mark done never interleave, and the
 * stage read here is the committed one.
 */
async function refuseJoiningDone(tx: Tx, milestone: BoundMilestone, specHandle: string): Promise<void> {
  const [row] = await tx
    .select({ stage: milestones.stage })
    .from(milestones)
    .where(eq(milestones.documentId, milestone.milestoneId))
    .limit(1);
  if (row?.stage !== "done") return;
  throw new ConflictError(
    `${specHandle} can't join ${milestone.handle}: ${milestone.handle} is Done, so no Spec can join it. ` +
      "Reopen the milestone to change this.",
    MILESTONE_DONE_CODE,
  );
}

/**
 * Refuse deleting a bound tag, renaming one out of the Memex's milestone tag group
 * (dec-12), or archiving or restoring one on its own (spec-599 s-2). Throws
 * ValidationError naming the milestone; returns when the change is allowed. Never
 * consults the Milestones switch (spec-590 dec-12). `reader` is the caller's transaction
 * when it has one (renameTag, deleteTag, archiveTag, restoreTag, under their locks), so
 * the check reads what that transaction will commit against; without it, a plain read
 * under the tag's Memex context.
 */
export async function assertTagChangeAllowed(
  tag: Pick<Tag, "id" | "memexId" | "scope" | "value">,
  change: TagChange,
  reader?: BindingReader,
): Promise<void> {
  const check = (r: BindingReader) => tagChangeRefusal(r, tag, change);
  const refusal = reader ? await check(reader) : await runWithMemexId(tag.memexId, () => check(db));
  if (refusal) throw refusal;
}

async function tagChangeRefusal(
  reader: BindingReader,
  tag: Pick<Tag, "id" | "memexId" | "scope" | "value">,
  change: TagChange,
): Promise<ValidationError | null> {
  const binding = (await readBindings(reader, tag.memexId, [tag.id])).get(tag.id);
  if (!binding) return null;
  // Formatted here, not with tags.ts's formatTag: tags.ts imports this module (t-8), so
  // importing it back would make the two a cycle.
  const label = `"${tag.scope === null ? tag.value : `${tag.scope}::${tag.value}`}"`;
  if (change.kind === "delete") {
    return new ValidationError(
      `The tag ${label} cannot be deleted: milestone ${binding.handle} is bound to it, and its Specs are ` +
        "the Specs that carry it.",
      TAG_MILESTONE_BOUND_CODE,
    );
  }
  if (change.kind === "archive" || change.kind === "restore") {
    const verb = change.kind === "archive" ? "archived" : "restored";
    return new ValidationError(
      `The tag ${label} is ${binding.handle}'s tag. A milestone's tag is archived and restored with its ` +
        `milestone, and can't be ${verb} on its own: ${change.kind} ${binding.handle} instead.`,
      TAG_MILESTONE_BOUND_CODE,
    );
  }
  const [memex] = await reader
    .select({ group: memexes.milestoneTagGroup })
    .from(memexes)
    .where(eq(memexes.id, tag.memexId))
    .limit(1);
  const group = memex?.group ?? "milestone";
  if (change.newScope !== null && change.newScope.trim().toLowerCase() === group.toLowerCase()) return null;
  return new ValidationError(
    `The tag ${label} cannot be renamed out of the milestone tag group "${group}": milestone ` +
      `${binding.handle} is bound to it. Rename it within "${group}" instead.`,
    TAG_MILESTONE_BOUND_CODE,
  );
}

/**
 * The Memex-wide tag-scope advisory lock's key: one per Memex, from a stable hash of a
 * namespaced string, so it collides with no other advisory lock in the codebase. It is
 * services/tags.ts's tagScopeLockKey, character for character (see LOCKS above); the
 * milestone module's one copy, used by both helpers below.
 */
function tagScopeLockKey(memexId: string): SQL {
  return sql`hashtextextended(${`memex-tag-scope:${memexId}`}, 0)`;
}

/**
 * The Memex's tag-scope advisory lock, EXCLUSIVE (transaction-scoped): createMilestone,
 * Start and Mark done (see LOCKS above). services/tags.ts's renameTag takes the same lock.
 */
export async function lockTagScopeExclusive(tx: Tx, memexId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${tagScopeLockKey(memexId)})`);
}

/**
 * The same lock SHARED (transaction-scoped), as every tag apply and removal in
 * services/tags.ts takes it: for a milestone path that must queue behind an exclusive
 * holder (the archive / restore history hook).
 */
export async function lockTagScopeShared(tx: Tx, memexId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(${tagScopeLockKey(memexId)})`);
}
