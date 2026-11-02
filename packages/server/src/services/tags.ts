// spec-136 t-2 — tag service: create-or-pick + set-tags with per-scope mutual
// exclusivity. The bridge table is scope-blind (db/schema.ts); the "one value per
// scope on a Spec" rule lives here in the write path (dec-1).
//
// Vocabulary: a tag is structured {scope, value} (dec-1). The `scope::value` string
// convention maps onto that shape at this boundary (parseTagInput). A flat tag has
// scope = null and is multi-valued; a scoped tag is mutually exclusive within its
// scope on a given Spec.
//
// All writes go through mutate() per std-8. Tag-catalogue creates emit `tag` created;
// changes to a tag *on a Spec* emit `document` updated so the Spec's card refreshes.
//
// Attribution (spec-122 actor/channel contract, std-32): every mutate() call here
// receives the originating RequestCtx — REST passes restCtx(c), MCP and the in-app agent
// pass reqCtx(ctx) — so the bus ChangeEvent → activity_log row carries actor_user_id,
// actor_name and channel. When a surface supplies only the actor id, the write path
// resolves the display name (withActorName; spec-590 t-5). The denormalised bridge
// column mirrors doc_assignees: a
// single `added_by` FK to users (db/schema.ts) — passed here as `addedBy` (string|null),
// NOT the author_name/author_namespace_id stub the pre-develop reference carried.
//
// Locks and their order (spec-590 dec-13; std-39 cl-2, cl-8). Scoped-tag exclusivity
// is enforced here, not by a constraint, so two writers must never both act on a stale
// view of a Spec's scopes:
//   - an APPLY (setTagOnDoc) takes, in order: the Spec's documents row FOR NO KEY
//     UPDATE (lockSpecRow), then the Memex's tag-scope advisory lock SHARED, then,
//     through its insert's FK check, KEY SHARE on the applied tags row;
//   - a RENAME (renameTag) takes, in order: the Memex's tag-scope advisory lock
//     EXCLUSIVE, then the renamed tags row (its UPDATE). It never touches documents.
// Applies share the advisory lock, so they only queue behind each other on the same
// Spec's row. A rename excludes every apply in its Memex for the length of its short
// transaction, so its exclusivity guard counts against committed links and an apply's
// clear sees the tag scopes as committed. No cycle: an apply waits on a rename only for
// the advisory lock, which a rename holds before anything else; a rename waits on an
// apply only for the advisory lock too (it cannot hold it exclusively while any apply
// holds it shared, so it never reaches a tags row an apply has key-shared), and holds
// no documents row an apply could want. The tag path still holds exactly one documents
// row lock.
//   - a REMOVE (removeTagFromDoc) takes the same two locks as an apply, in the same
//     order (spec-590 t-8), so an apply and a removal on one Spec queue on its row and
//     each sees the links the other committed.
//   - spec-599: an APPLY reads the applied tags row FOR SHARE (committedTag), not just
//     the KEY SHARE its insert's FK check takes, because archiving is a non-key UPDATE
//     that KEY SHARE does not conflict with. So an apply and an archive of one tag queue
//     on that row, and an apply never links a tag archived under it.
//   - an ARCHIVE / RESTORE (archiveTag, restoreTag) takes, in order: the Memex's
//     tag-scope advisory lock SHARED (so it queues behind createMilestone binding the tag,
//     and renameTag, which hold it EXCLUSIVE), then the tags row FOR NO KEY UPDATE. It
//     never touches documents. An apply waits on it only for the tags row, which an
//     archive takes last; an archive waits on an apply only for that row too, and holds
//     no Spec row an apply could want: no cycle. The milestone's composed archive takes
//     the same row through services/tag-archive.ts, after its milestone row.
//   - a DELETE (deleteTag) takes the tags row FOR UPDATE first, then counts the links:
//     an apply in flight holds the row FOR SHARE, so the delete waits for it and then
//     counts its link; an apply that starts later waits for the delete and then finds no
//     tag. So a tag is never deleted out from under a link it was about to gain.
//
// Milestones (spec-590 t-8; dec-9, dec-12; Architecture § Tag service). A milestone's
// Specs are the Specs carrying its bound tag, so every link change here can be a Spec
// joining or leaving a milestone. This file reaches the milestone module through exactly
// three calls and knows nothing else about it (std-51, ac-44):
//   - boundMilestoneFor, BEFORE the write and outside its transaction, sizes the
//     mutate() key list: one milestone/spec_joined or spec_left key per milestone the
//     write is expected to touch, because mutate() emits a fixed list of keys. The plan
//     is read from the Spec's links as they stand just before the write; a concurrent
//     write to the same Spec in between can make the live signal name a milestone the
//     durable record does not (or miss one). milestone_events is the record; the bus
//     event only wakes the milestone page to refetch it.
//   - recordScopeChange, INSIDE the tag transaction after both locks, with only the
//     links actually inserted or deleted, writes the spec_joined / spec_left rows. Its
//     history inserts take only KEY SHARE (FK checks): on the Spec row this transaction
//     already holds, and on the milestone's documents and milestones rows, which the
//     milestone writes lock no stronger than FOR NO KEY UPDATE (compatible) and
//     placeSpecs never locks (it locks Spec rows only). So the tag path still takes
//     exactly one documents row lock of its own: the Spec's.
//   - assertTagChangeAllowed, inside deleteTag's / renameTag's / archiveTag's /
//     restoreTag's transaction, refuses deleting a bound tag, renaming it out of the
//     milestone tag group, or archiving or restoring it on its own (spec-599 s-2).
// None of it consults the Milestones switch: switching off hides milestones, it never
// unprotects them or stops recording their scope (Spec § Switched off, ac-30).
//
// Archived tags (spec-599 dec-1, dec-2, dec-3). An archived tag keeps its row, its name and
// its links: the Specs that carry it keep it (listDocTags / listDocTagsForDocs return it,
// flagged by archivedAt) and it can be removed from them, but it is never applied again
// (setTagOnDoc refuses it) and its name stays reserved (getOrCreateTag, createTag and
// renameTag refuse a case-insensitive match). Live reads (listMemexTags: the pickers and the
// board filter's options) leave it out on tags_memex_id_live_idx; the Manage-tags read
// (listMemexTagsWithCounts) lists it, flagged. A tag any document carries can't be deleted:
// archive it instead.
//
// Join placement (ac-35). A Spec that joins a milestone is placed directly after the
// milestone's last live, not-Done Spec (its order of work) with spec-455's placeSpecs,
// AFTER the tag transaction has committed, in placeSpecs' own transaction, behind
// afterCommit (std-53); joining an archived milestone places nothing. It never runs
// while the tag transaction is open, so the tag path's one Spec row lock and placeSpecs'
// locks — spec-455's per-Memex advisory lock (shared), then FOR NO KEY UPDATE over several
// Spec rows in id order — are never held together by one transaction: no lock-order
// cycle with placeSpecs, a phase change or another tag write (std-39 cl-2, cl-8). The
// join lands after the milestone's last Spec wherever the joiner started, including a
// new Spec that spec-455 t-9's insert trigger put at the top of its column. A failed placement leaves the join standing; the caller
// gets a success carrying a warning that names a callable `spec(verb: "place")` repair.

import { and, eq, isNotNull, isNull, inArray, ne, sql, type SQL } from "drizzle-orm";
import {
  compareBoardOrder,
  TAG_ARCHIVED_NAME_RESERVED_CODE,
  TAG_CARRIED_BY_SPECS_CODE,
  TAG_MILESTONE_BOUND_CODE,
  TAG_PART_MAX_LENGTH,
} from "@memex/shared";
import { db, runWithMemexId } from "../db/connection.js";
import { documents, tags, documentTags } from "../db/schema.js";
import type { Tag, DocumentTag } from "../db/schema.js";
import { NotFoundError, ValidationError } from "../types/errors.js";
import { mutate, forwardBrand, type Mutated, type RequestCtx } from "./mutate.js";
import { resolveActorColumns } from "./actor.js";
import type { ChangeKey } from "./mutate.js";
import { afterCommit } from "./after-commit.js";
import { placeSpecs } from "./board-placement.js";
import { archiveOrRestoreTagWithin, type TagArchiveAction } from "./tag-archive.js";
import { memexSlugsById } from "../mcp/refs.js";
// Never the milestones barrel: it imports modules that import this file (a cycle).
import {
  assertTagChangeAllowed,
  boundMilestoneFor,
  recordScopeChange,
  type BoundMilestone,
  type ScopeChangeRecorded,
} from "./milestones/tag-binding.js";

const SCOPE_SEPARATOR = "::";

// spec-418 t-2 (ac-37): the boundary bound on a tag scope/value. An impl detail, not
// a fork surface — chosen to comfortably hold any real `scope::value` while rejecting
// the pathological (a pasted paragraph, a mangled control-char blob). Both parts share
// the bound because they're the same kind of short human label. Read from @memex/shared
// so a client pre-check states the same number (spec-590, std-50).
const MAX_TAG_PART_LENGTH = TAG_PART_MAX_LENGTH;

// C0 controls (U+0000–U+001F) + DEL (U+007F). A tag is a short human label; a control
// char in it is always corruption (accidental paste, mangled encoding), never intent.
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/;

export interface ParsedTag {
  scope: string | null;
  value: string;
}

/**
 * Validate + normalise a structured {scope, value} at the curation write boundary
 * (createTag / renameTag), BEFORE any DB access (spec-418 ac-37). The sibling of
 * parseTagInput (which parses the `scope::value` STRING form); this one operates on
 * the already-split parts the admin surfaces send. Rules:
 *   - trim both parts; an empty-after-trim SCOPE collapses to null (a flat tag),
 *     mirroring parseTagInput's "empty scope ⇒ flat" rule;
 *   - an empty-after-trim VALUE is invalid (a tag must name something);
 *   - either part longer than MAX_TAG_PART_LENGTH is invalid;
 *   - a control char in either part is invalid.
 * Throws ValidationError (a plain human message) on any breach; returns the cleaned
 * {scope, value} otherwise. Callers use the returned values — never the raw inputs.
 */
export function validateTagInput(
  scope: string | null,
  value: string,
): { scope: string | null; value: string } {
  const trimmedValue = value.trim();
  if (!trimmedValue) throw new ValidationError("Tag value cannot be empty");
  if (trimmedValue.length > MAX_TAG_PART_LENGTH) {
    throw new ValidationError(
      `Tag value must be at most ${MAX_TAG_PART_LENGTH} characters`,
    );
  }
  if (CONTROL_CHARS.test(trimmedValue)) {
    throw new ValidationError("Tag value must not contain control characters");
  }

  const trimmedScope = scope === null ? null : scope.trim();
  const normScope = trimmedScope ? trimmedScope : null;
  if (normScope !== null) {
    if (normScope.length > MAX_TAG_PART_LENGTH) {
      throw new ValidationError(
        `Tag scope must be at most ${MAX_TAG_PART_LENGTH} characters`,
      );
    }
    if (CONTROL_CHARS.test(normScope)) {
      throw new ValidationError("Tag scope must not contain control characters");
    }
  }

  return { scope: normScope, value: trimmedValue };
}

/**
 * Parse a `scope::value` string into the structured {scope, value} shape.
 * - `priority::high` → { scope: "priority", value: "high" } (scoped)
 * - `bug`            → { scope: null, value: "bug" }        (flat)
 * - `::high` / ` ::high` → flat (empty scope is treated as no scope)
 * Only the FIRST `::` separates scope from value, so `a::b::c` → { "a", "b::c" }.
 * Throws ValidationError on an empty tag or an empty value.
 */
export function parseTagInput(raw: string): ParsedTag {
  const trimmed = raw.trim();
  if (!trimmed) throw new ValidationError("Tag cannot be empty");

  const idx = trimmed.indexOf(SCOPE_SEPARATOR);
  if (idx === -1) return { scope: null, value: trimmed };

  const scope = trimmed.slice(0, idx).trim();
  const value = trimmed.slice(idx + SCOPE_SEPARATOR.length).trim();
  if (!value) throw new ValidationError(`Tag "${raw}" has an empty value`);
  return { scope: scope || null, value };
}

/** Render a structured tag back to its `scope::value` (or flat) string form. */
export function formatTag(tag: Pick<Tag, "scope" | "value">): string {
  return tag.scope === null ? tag.value : `${tag.scope}${SCOPE_SEPARATOR}${tag.value}`;
}

// What the tag READS expose of an archived tag (spec-599). The archiver's user id never
// leaves the service: it exists for the FK (SET NULL with its user) and attribution, and
// a name or a flag answers every surface's question.
//   - TagView: a tag on a Spec, in the pickers and board filter. `archivedAt` is the flag
//     (null = live); who archived it is not a Spec's concern (dec-1: the chip is unchanged).
//   - CatalogueTag: a tag on Manage tags, and the result of archiving or renaming one. It
//     adds `archivedByName`, the archive line's "who".

/** A tag as the Spec and live-catalogue reads expose it: `archivedAt` flags an archived tag. */
export type TagView = Omit<Tag, "archivedByUserId" | "archivedByName">;

/** A tag as the Manage-tags surface sees it: TagView plus who archived it, by name. */
export type CatalogueTag = Omit<Tag, "archivedByUserId">;

// Built per call, never at import (as tag-binding.ts's bindingColumns): suites that mock
// the schema must still load this module.
const tagViewColumns = () => ({
  id: tags.id,
  memexId: tags.memexId,
  scope: tags.scope,
  value: tags.value,
  createdAt: tags.createdAt,
  archivedAt: tags.archivedAt,
});
const catalogueTagColumns = () => ({ ...tagViewColumns(), archivedByName: tags.archivedByName });

function toCatalogueTag({ archivedByUserId: _id, ...tag }: Tag): CatalogueTag {
  return tag;
}

/**
 * Find an existing tag by its canonical (memexId, scope, value), or create it.
 * Idempotent: the lower(scope), lower(value) expression unique index (spec-418 dec-8,
 * migration 0125) with NULLS NOT DISTINCT guarantees one row per canonical tag
 * CASE-INSENSITIVELY, so `priority::high` / `Priority::HIGH` resolve to one row and
 * `bug` / `BUG` (scope = null) never duplicate. Display keeps the first writer's casing.
 *
 * spec-599 dec-2: a name an ARCHIVED tag holds is reserved, so resolving to one is refused
 * (archivedTagNameReserved) rather than returned for applying: to the person typing it,
 * the picker offered no such tag, so this is the implicit creation of a reserved name.
 */
export async function getOrCreateTag(
  ctx: RequestCtx,
  memexId: string,
  scope: string | null,
  value: string,
): Promise<Tag> {
  const scopePred = scope === null ? isNull(tags.scope) : eq(tags.scope, scope);
  const matchTag = and(eq(tags.memexId, memexId), scopePred, eq(tags.value, value));

  const [existing] = await db.select().from(tags).where(matchTag).limit(1);
  if (existing) return liveOrReserved(existing);

  // Case-insensitive fallback (dec-8): match on lower(scope) AND lower(value), for
  // BOTH scoped and flat (scope IS NULL) tags, so a later case-variant resolves to the
  // existing row rather than minting a near-duplicate (e.g. "api" → "API",
  // "Deploy::Foo" → "DEPLOY::foo"). Flat tags can't use lower(scope)=lower(NULL) (that
  // is NULL, never true), so they match on `scope IS NULL` + lower(value). This is the
  // read side of the CI unique index (0125); the first-written casing is preserved
  // because we return the stored row and never rewrite it.
  const ciScopePred =
    scope === null ? isNull(tags.scope) : sql`lower(${tags.scope}) = lower(${scope})`;
  const ciMatch = and(
    eq(tags.memexId, memexId),
    ciScopePred,
    sql`lower(${tags.value}) = lower(${value})`,
  );
  const [ciExisting] = await db.select().from(tags).where(ciMatch).limit(1);
  if (ciExisting) return liveOrReserved(ciExisting);

  const created = await mutate(
    ctx,
    { memexId, entity: "tag", action: "created" },
    async () => {
      // onConflictDoNothing covers the race where a concurrent caller inserted the
      // same canonical tag (case-insensitively, per the 0125 index) between our
      // SELECT and INSERT.
      const [row] = await db
        .insert(tags)
        .values({ memexId, scope, value })
        .onConflictDoNothing()
        .returning();
      return row ?? null;
    },
  );
  if (created) return created;

  // Lost the create race. The winning row may be a CASE-VARIANT of what we tried to
  // insert (the CI index 0125 treats "api" and "API" as the same tag, so our INSERT
  // conflicted and returned null). Read back CASE-INSENSITIVELY — an exact (scope,
  // value) read would MISS a case-variant survivor and throw spuriously.
  const [row] = await db.select().from(tags).where(ciMatch).limit(1);
  if (!row) throw new Error("getOrCreateTag: tag missing after conflict");
  return liveOrReserved(row);
}

/** The words every reserved-name refusal uses (spec-599 dec-2, ac-12), exactly. */
const ARCHIVED_NAME_RESERVED = "An archived tag has this name: restore it or choose another.";

/**
 * spec-599 dec-2 (ac-12): the refusal for creating a tag whose scope and value match an
 * archived tag's, case-insensitively. One error for every creation path: createTag,
 * renameTag, the implicit creation in getOrCreateTag (applyTagString / applyTagStrings),
 * and a milestone created with a new tag (services/milestones/create.ts).
 */
export function archivedTagNameReserved(): ValidationError {
  return new ValidationError(ARCHIVED_NAME_RESERVED, TAG_ARCHIVED_NAME_RESERVED_CODE);
}

function liveOrReserved(tag: Tag): Tag {
  if (tag.archivedAt !== null) throw archivedTagNameReserved();
  return tag;
}

/**
 * Lookup-only sibling of getOrCreateTag: resolve an existing tag by its canonical
 * (memexId, scope, value), or return null. Used by the remove path (t-4) — removing
 * a tag that was never coined must not mint a catalogue row as a side effect. Archived
 * tags are found too (spec-599 dec-1): a Spec that carries one can still have it removed.
 */
export async function findTag(
  memexId: string,
  scope: string | null,
  value: string,
): Promise<TagView | null> {
  const scopePred = scope === null ? isNull(tags.scope) : eq(tags.scope, scope);
  const [existing] = await db
    .select(tagViewColumns())
    .from(tags)
    .where(and(eq(tags.memexId, memexId), scopePred, eq(tags.value, value)))
    .limit(1);
  return existing ?? null;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * std-32 cl-8: the activity row a tag write emits carries WHO as well as HOW. An entry
 * point that knows only the actor's id (the MCP surface: reqCtx leaves actorName for
 * the service to resolve) gets the denormalised display name here, once, before the
 * write — one PK lookup, skipped when the ctx already carries the name. An actor id
 * that names no user is DROPPED, as resolveActorColumns drops it: activity_log's
 * actor_user_id is an FK to users, so carrying it would fail the sink's insert and
 * lose the row. The write still goes through, unattributed, with its channel.
 */
async function withActorName(ctx: RequestCtx): Promise<RequestCtx> {
  if (!ctx.actorUserId || ctx.actorName !== undefined) return ctx;
  return attributedCtx(ctx, await resolveActorColumns(ctx));
}

/**
 * The ctx a tag write's bus event carries, given the actor columns already resolved for
 * it — the one home of withActorName's rule: an actor id that names no user is DROPPED;
 * a known actor gets the resolved display name unless the ctx already carries one.
 */
function attributedCtx(ctx: RequestCtx, actor: { actorUserId: string | null; actorName: string | null }): RequestCtx {
  if (!ctx.actorUserId) return ctx;
  if (actor.actorUserId === null) {
    const { actorUserId: _phantom, ...rest } = ctx;
    return rest;
  }
  return actor.actorName === null || ctx.actorName !== undefined ? ctx : { ...ctx, actorName: actor.actorName };
}

/**
 * The Memex-wide tag-scope advisory lock (see the lock order in the header). One key
 * per Memex, from a stable hash of a namespaced string, so it collides with no other
 * advisory lock in the codebase. Transaction-scoped: released at commit or rollback.
 */
function tagScopeLockKey(memexId: string): SQL {
  return sql`hashtextextended(${`memex-tag-scope:${memexId}`}, 0)`;
}

async function shareTagScopeLock(tx: Tx, memexId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(${tagScopeLockKey(memexId)})`);
}

async function excludeTagScopeLock(tx: Tx, memexId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${tagScopeLockKey(memexId)})`);
}

/** The applied tag as committed now. Read under the shared tag-scope lock, so a rename
 *  that moved its scope since the caller resolved the Tag is seen, and none can move it
 *  again before this transaction commits; and FOR SHARE (spec-599, the header's lock
 *  order), so an archive of the tag in flight is waited for and seen, and none can land
 *  before this transaction commits. */
async function committedTag(
  tx: Tx,
  memexId: string,
  tagId: string,
): Promise<{ scope: string | null; value: string; archived: boolean }> {
  const [row] = await tx
    .select({ scope: tags.scope, value: tags.value, archivedAt: tags.archivedAt })
    .from(tags)
    .where(and(eq(tags.id, tagId), eq(tags.memexId, memexId)))
    .for("share");
  if (!row) throw new NotFoundError(`Tag ${tagId} not found in this Memex`);
  return { scope: row.scope, value: row.value, archived: row.archivedAt !== null };
}

/** spec-599 dec-1 (ac-11): an archived tag stays on the Specs that carry it, but is never
 *  applied to one, by any route. The words point to restore. Same code as the reserved
 *  name: to the caller both mean "this tag is archived; restore it to use it". */
function archivedTagNotApplicable(tag: { scope: string | null; value: string }): ValidationError {
  return new ValidationError(
    `The tag "${formatTag(tag)}" is archived, so it can't be added to a Spec. Restore it to use it again.`,
    TAG_ARCHIVED_NAME_RESERVED_CODE,
  );
}

/** spec-599: an archived tag can't be bound to a new milestone (services/milestones/create.ts):
 *  bound, it could be neither restored on its own nor joined. Same code, restore-first words. */
export function archivedTagNotBindable(tag: { scope: string | null; value: string }): ValidationError {
  return new ValidationError(
    `The tag "${formatTag(tag)}" is archived, so a milestone can't take it. Restore it first, or choose another tag.`,
    TAG_ARCHIVED_NAME_RESERVED_CODE,
  );
}

/**
 * spec-590 dec-13: lock the Spec's documents row, and only that row, for the rest of
 * the tag transaction. FOR NO KEY UPDATE, not FOR UPDATE, so concurrent inserts that
 * merely reference the Spec (their FK check takes KEY SHARE) are not blocked; two tag
 * writes to the same Spec still queue behind each other. The tag path never takes a
 * second documents row lock, so it cannot form a lock-order cycle with placeSpecs or a
 * phase change (spec-590 Architecture, tag service bullet 6; std-39). The memex
 * predicate makes a Spec from another Memex a not-found, never a cross-tenant link.
 * Returns what the post-commit placement needs to know about the row, or null when it
 * is not in this Memex (the caller decides whether that is a not-found or a no-op).
 */
async function lockSpecRow(
  tx: Tx,
  memexId: string,
  docId: string,
  // spec-591 dec-16: removeAllTagsWithin alone asks for "update" (the lock move_doc takes).
  strength: "no key update" | "update" = "no key update",
): Promise<LockedSpec | null> {
  const [row] = await tx
    .select({ id: documents.id, handle: documents.handle, archivedAt: documents.archivedAt })
    .from(documents)
    .where(and(eq(documents.id, docId), eq(documents.memexId, memexId)))
    .for(strength);
  return row ? { id: row.id, handle: row.handle, archived: row.archivedAt !== null } : null;
}

interface LockedSpec {
  readonly id: string;
  readonly handle: string;
  readonly archived: boolean;
}

/** Optional context a tag write carries into the scope history. */
export interface TagWriteOpts {
  /** Why the Spec joined or left, when the surface asked (the milestone page's "Move
   *  here" does). Stored on the spec_joined / spec_left rows; blank is stored as none.
   *  Never required here — the surface that asks enforces it (spec-590 t-13 / t-16). */
  readonly reason?: string | null;
}

/** A link setTagOnDoc inserted, plus what became of the milestone join's placement. */
export type TagLinkWritten = DocumentTag & {
  /** null unless the Spec joined a milestone and could not be placed (std-53 warning). */
  readonly placementWarning: string | null;
};

/** A tag the attach orchestrators applied, with the same placement outcome (absent or
 *  null when there is nothing to say). */
export type AppliedTag = Tag & { readonly placementWarning?: string | null };

/** What a tag transaction hands back to its post-commit half. Internal: the public
 *  results are TagLinkWritten / { removed }. No top-level `handle` / `title` field, so
 *  mutate()'s composed document/updated narrative is unchanged. */
interface LinkWrite<T> {
  readonly value: T;
  readonly spec: LockedSpec | null;
  readonly recorded: ScopeChangeRecorded;
}

const NOTHING_RECORDED: ScopeChangeRecorded = { joined: null, left: [] };

/** The Spec's tag links (tag id + scope) as they stand before a write: what the bus
 *  keys are planned from. Only a Spec is ever a milestone member (recordScopeChange
 *  records nothing for another document type), so any other document — or one that is
 *  not in this Memex — plans no links and therefore no milestone key. One indexed read
 *  of a handful of rows. */
async function linksOf(memexId: string, docId: string): Promise<Array<{ tagId: string; scope: string | null }>> {
  return db
    .select({ tagId: documentTags.tagId, scope: tags.scope })
    .from(documentTags)
    .innerJoin(tags, eq(tags.id, documentTags.tagId))
    .innerJoin(documents, and(eq(documents.id, documentTags.docId), eq(documents.memexId, documentTags.memexId)))
    .where(and(eq(documentTags.memexId, memexId), eq(documentTags.docId, docId), eq(documents.docType, "spec")));
}

/** Whether `docId` is a Spec of this Memex: a join is only planned for one. */
async function isSpecOf(memexId: string, docId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.id, docId), eq(documents.memexId, memexId), eq(documents.docType, "spec")))
    .limit(1);
  return row !== undefined;
}

/**
 * The milestone keys a tag write emits beside document/updated (std-8, dec-9): one
 * spec_joined for the milestone the Spec is expected to join, one spec_left per
 * milestone it is expected to leave, docId = the milestone's document. Planned before
 * the write (see the header); the narrative uses the Spec's handle as locked.
 */
function scopeKeys<T>(
  memexId: string,
  docId: string,
  joining: BoundMilestone | null,
  leaving: readonly BoundMilestone[],
): Array<(w: LinkWrite<T>) => ChangeKey> {
  const key =
    (ms: BoundMilestone, action: "spec_joined" | "spec_left") =>
    (w: LinkWrite<T>): ChangeKey => {
      const spec = w.spec?.handle ?? null;
      return {
        memexId,
        docId: ms.milestoneId,
        entity: "milestone",
        action,
        payload: { milestone: ms.handle, specId: docId, spec },
        narrative: `${spec ?? "a Spec"} ${action === "spec_joined" ? "joined" : "left"} ${ms.handle}`,
      };
    };
  return [
    ...(joining ? [key(joining, "spec_joined")] : []),
    ...leaving.map((ms) => key(ms, "spec_left")),
  ];
}

/** Bound milestones of `tagIds`, in the order given. */
function boundIn(bound: ReadonlyMap<string, BoundMilestone>, tagIds: readonly string[]): BoundMilestone[] {
  return tagIds.flatMap((id) => {
    const ms = bound.get(id);
    return ms ? [ms] : [];
  });
}

/**
 * The Spec's OTHER links in `scope`, as a WHERE predicate for the clear. The scope
 * compares case-insensitively (spec-590 dec-13), matching the catalogue's own CI
 * identity (getOrCreateTag / findTagCI / renameTag), so `Milestone::b` displaces
 * `milestone::a`. A predicate, not a write: the DELETE itself stays lexically inside
 * setTagOnDoc's mutate() callback, where the std-8 static scan can see it.
 */
function sameScopeLinks(memexId: string, docId: string, scope: string, keepTagId: string): SQL {
  const sameScopeTagIds = db
    .select({ id: tags.id })
    .from(tags)
    .where(and(eq(tags.memexId, memexId), sql`lower(${tags.scope}) = lower(${scope})`));
  return and(
    // Explicit tenant predicate for consistency with removeTagFromDoc and the
    // "memex_id on every tag write" invariant. The sameScopeTagIds subquery already
    // scopes by memexId, so this is belt-and-suspenders.
    eq(documentTags.memexId, memexId),
    eq(documentTags.docId, docId),
    inArray(documentTags.tagId, sameScopeTagIds),
    ne(documentTags.tagId, keepTagId),
  ) as SQL;
}

/**
 * Attach a tag to a Spec. If the tag is scoped (non-null scope), first remove any
 * OTHER tag in that scope (compared case-insensitively) from this Spec — the
 * write-path enforcement of mutual exclusivity (dec-1). Flat tags are never displaced.
 * Idempotent on (document_id, tag_id): re-applying the same tag is a no-op that
 * returns null.
 *
 * spec-590 dec-13: the clear and the insert run in ONE transaction that first locks
 * the Spec's row (lockSpecRow), so two concurrent applies of different same-scope tags
 * queue instead of both landing; it then shares the Memex's tag-scope lock and clears
 * by the tag's scope as committed, so a concurrent renameTag cannot slip a second value
 * into the scope (lock order: the file header). Every attach route funnels through here:
 * applyTagString (MCP `spec update`, the in-app agent) and applyTagStrings (the REST
 * attach the TagPicker calls, and the e2e seeding surface).
 *
 * `addedBy` is the user the link is attributed to (doc_assignees.assigned_by parallel);
 * it is stored on the row (ON DELETE SET NULL). The actor (actorUserId / actorName)
 * and the channel ride the RequestCtx onto the bus event → activity_log (std-32).
 *
 * spec-590 t-8: a link change to a bound tag is a Spec joining or leaving a milestone.
 * The history rows commit with the links (recordScopeChange, inside the transaction);
 * the same mutate() emits milestone/spec_joined and spec_left beside document/updated;
 * then, after commit, a joining Spec is placed after the milestone's last Spec. Returns
 * null when the tag was already on the Spec (no new link, so no join to place).
 *
 * spec-599 dec-1: an archived tag is refused (TAG_ARCHIVED_NAME_RESERVED_CODE, pointing to
 * restore), read as committed inside the transaction, before anything is written.
 */
export async function setTagOnDoc(
  ctx: RequestCtx,
  memexId: string,
  docId: string,
  tag: Tag,
  addedBy?: string | null,
  opts: TagWriteOpts = {},
): Promise<Mutated<TagLinkWritten | null>> {
  const actorCtx = await withActorName(ctx);
  return runWithMemexId(memexId, async () => {
    // Plan the milestone keys from the links as they stand (see the header).
    const links = await linksOf(memexId, docId);
    const alreadyLinked = links.some((l) => l.tagId === tag.id);
    const scope = tag.scope?.toLowerCase() ?? null;
    const displacing = scope === null
      ? []
      : links.filter((l) => l.tagId !== tag.id && l.scope?.toLowerCase() === scope).map((l) => l.tagId);
    const joinable = !alreadyLinked && (links.length > 0 || (await isSpecOf(memexId, docId)));
    const bound = await boundMilestoneFor(memexId, joinable ? [tag.id, ...displacing] : displacing);
    const joining = joinable ? (bound.get(tag.id) ?? null) : null;

    const written = await mutate(
      actorCtx,
      [
        { memexId, docId, entity: "document", action: "updated" },
        ...scopeKeys<DocumentTag | null>(memexId, docId, joining, boundIn(bound, displacing)),
      ],
      () =>
        db.transaction(async (tx): Promise<LinkWrite<DocumentTag | null>> => {
          const spec = await lockSpecRow(tx, memexId, docId);
          if (!spec) throw new NotFoundError(`Document ${docId} not found in this Memex`);
          await shareTagScopeLock(tx, memexId);
          const committed = await committedTag(tx, memexId, tag.id);
          if (committed.archived) throw archivedTagNotApplicable(committed);
          const committedScope = committed.scope;
          const displaced =
            committedScope === null
              ? []
              : await tx
                  .delete(documentTags)
                  .where(sameScopeLinks(memexId, docId, committedScope, tag.id))
                  .returning({ tagId: documentTags.tagId });
          const [row] = await tx
            .insert(documentTags)
            .values({
              memexId,
              docId,
              tagId: tag.id,
              addedBy: addedBy ?? null,
            })
            .onConflictDoNothing()
            .returning();
          // Only the links this write actually made or removed: a re-apply is no join.
          const recorded = await recordScopeChange(tx, {
            memexId,
            specId: docId,
            joinedTagId: row ? tag.id : null,
            leftTagIds: displaced.map((d) => d.tagId),
            ctx: actorCtx,
            reason: opts.reason,
          });
          return { value: row ?? null, spec, recorded };
        }),
    );

    // The tag transaction has committed: placement runs in its own (ac-35, std-53).
    const placementWarning =
      written.recorded.joined && written.spec
        ? await placeJoiningSpec(actorCtx, memexId, written.spec, written.recorded.joined)
        : null;
    return forwardBrand(written, written.value ? { ...written.value, placementWarning } : null);
  });
}

/** Remove a single tag link from a Spec. Returns how many links were removed (0 or 1).
 *  The DELETE is tenant-scoped by `memexId` (spec-125): docId/tagId arrive from the
 *  request, so without this predicate a caller in memex A could delete a link in
 *  memex B by passing a foreign (docId, tagId) — a cross-tenant write. The memexId
 *  clause makes a foreign link simply not match (no-op), upholding the same-tenant
 *  invariant in the write path for every caller, not just the guarded routes.
 *
 *  spec-590 t-8: one transaction, locked like an apply (the Spec's row FOR NO KEY
 *  UPDATE, then the tag-scope lock shared), so removing a bound tag writes its
 *  spec_left row with the delete, and the same mutate() emits milestone/spec_left. A
 *  Spec that is not in this Memex is still a no-op, never an error. */
export async function removeTagFromDoc(
  ctx: RequestCtx,
  memexId: string,
  docId: string,
  tagId: string,
  opts: TagWriteOpts = {},
): Promise<Mutated<{ removed: number }>> {
  const actorCtx = await withActorName(ctx);
  return runWithMemexId(memexId, async () => {
    const linked = (await linksOf(memexId, docId)).some((l) => l.tagId === tagId);
    const bound = await boundMilestoneFor(memexId, linked ? [tagId] : []);

    const written = await mutate(
      actorCtx,
      [
        { memexId, docId, entity: "document", action: "updated" },
        ...scopeKeys<{ removed: number }>(memexId, docId, null, boundIn(bound, [tagId])),
      ],
      () =>
        db.transaction(async (tx): Promise<LinkWrite<{ removed: number }>> => {
          const spec = await lockSpecRow(tx, memexId, docId);
          if (!spec) return { value: { removed: 0 }, spec: null, recorded: NOTHING_RECORDED };
          await shareTagScopeLock(tx, memexId);
          const deleted = await tx
            .delete(documentTags)
            .where(
              and(
                eq(documentTags.memexId, memexId),
                eq(documentTags.docId, docId),
                eq(documentTags.tagId, tagId),
              ),
            )
            .returning({ tagId: documentTags.tagId });
          const recorded = await recordScopeChange(tx, {
            memexId,
            specId: docId,
            leftTagIds: deleted.map((d) => d.tagId),
            ctx: actorCtx,
            reason: opts.reason,
          });
          return { value: { removed: deleted.length }, spec, recorded };
        }),
    );
    return forwardBrand(written, written.value);
  });
}

/**
 * spec-591 dec-16 (ac-39, ac-40): take EVERY tag off a Spec, then run `within` in the same
 * transaction: the cross-Memex move (services/doc-move.ts), whose own writes must commit or
 * roll back with the removal. A Spec leaves all its tags behind when it moves, because tags
 * belong to one Memex. Removing them here, not in move_doc, keeps the milestone contract
 * (std-55 cl-2, cl-4): a removed bound tag writes its spec_left row (recordScopeChange, with
 * `opts.reason` and the ctx's actor and channel) in the move's transaction, and the same
 * mutate() emits milestone/spec_left beside the caller's `keys`. If `within` throws (move_doc
 * refuses the move), the removal and its history roll back with it.
 *
 * Every link goes, not only the bound ones: which tags are bound is the milestone module's
 * to answer, and recordScopeChange answers it for exactly the links deleted, inside the
 * transaction, so a milestone created since the keys were planned still gets its row.
 *
 * Locks (std-39), in this order, and NOT removeTagFromDoc's:
 *   1. the Memex's tag-scope advisory lock, SHARED;
 *   2. the Spec's documents row FOR UPDATE, the strength move_doc takes, so move_doc's own
 *      SELECT … FOR UPDATE re-locks a row this transaction already holds and never upgrades.
 * Why not the tag path's order (row FOR NO KEY UPDATE, then the advisory lock, then
 * move_doc's FOR UPDATE): that upgrade waits on every KEY SHARE holder of the row, and a
 * holder may then want the row itself. cutVersion / restoreVersion (versioning.ts) do
 * exactly that: an insert into document_versions takes KEY SHARE through its FK, then an
 * UPDATE of the documents row waits on our NO KEY UPDATE while our upgrade waits on its KEY
 * SHARE, a deadlock (pinned by doc-move-milestone.spec-591's lock test). Taking FOR UPDATE
 * outright means this transaction holds nothing on the row until every KEY SHARE holder has
 * finished. Why the advisory lock FIRST: createMilestone and Start hold it EXCLUSIVE while
 * they insert milestone_events rows, whose FK takes KEY SHARE on member Specs; had we taken
 * FOR UPDATE first, we would hold the row it needs while waiting on the lock it holds.
 * Taken first, we wait for it to commit and hold nothing it wants. A tag apply on this Spec
 * holds its row FOR NO KEY UPDATE and then asks for the lock SHARED, which ours never
 * refuses, so it finishes and we then take the row.
 * Cost (L3): the source Memex's tag-scope lock is held shared for the whole move, including
 * move_doc, so createMilestone, Start, Mark done, renameTag and the milestone settings
 * write (all EXCLUSIVE holders) queue behind it. Accepted: moves are rare, deliberate acts,
 * and move_doc is bounded by the one Spec's rows.
 * Runs whatever the Milestones switch says, as every tag write does. A document that is not
 * in this Memex removes nothing and still runs `within` (move_doc answers it with MX001).
 */
export async function removeAllTagsWithin<T>(
  ctx: RequestCtx,
  memexId: string,
  docId: string,
  opts: TagWriteOpts & { readonly keys: readonly ChangeKey[] },
  within: (tx: Tx) => Promise<T>,
): Promise<Mutated<T>> {
  const actorCtx = await withActorName(ctx);
  return runWithMemexId(memexId, async () => {
    const links = await linksOf(memexId, docId);
    const linkedIds = links.map((l) => l.tagId);
    const bound = await boundMilestoneFor(memexId, linkedIds);

    const written = await mutate(
      actorCtx,
      [...opts.keys, ...scopeKeys<T>(memexId, docId, null, boundIn(bound, linkedIds))],
      () =>
        db.transaction(async (tx): Promise<LinkWrite<T>> => {
          await shareTagScopeLock(tx, memexId);
          const spec = await lockSpecRow(tx, memexId, docId, "update");
          if (!spec) return { value: await within(tx), spec: null, recorded: NOTHING_RECORDED };
          const deleted = await tx
            .delete(documentTags)
            .where(and(eq(documentTags.memexId, memexId), eq(documentTags.docId, docId)))
            .returning({ tagId: documentTags.tagId });
          const recorded = await recordScopeChange(tx, {
            memexId,
            specId: docId,
            leftTagIds: deleted.map((d) => d.tagId),
            ctx: actorCtx,
            reason: opts.reason,
          });
          return { value: await within(tx), spec, recorded };
        }),
    );
    return forwardBrand(written, written.value);
  });
}

// ─── Join placement (spec-590 ac-35) ──────────────────────────────────────────

/**
 * The milestone's last Spec in board order, other than `specId`: the Specs that carry
 * its tag, neither archived nor Done, sorted by compareBoardOrder (the board's own
 * order). Done Specs are left out because the board orders them by date and ignores
 * their key (spec-455 dec-2) — the same set as the milestone's order of work. Null when
 * there is none. One indexed read (document_tags by memex + tag), bounded by the
 * milestone's size.
 */
async function lastMilestoneSpec(memexId: string, tagId: string, specId: string): Promise<string | null> {
  const rows = await db
    .select({ id: documents.id, handle: documents.handle, boardKey: documents.boardKey })
    .from(documentTags)
    .innerJoin(documents, and(eq(documents.id, documentTags.docId), eq(documents.memexId, documentTags.memexId)))
    .where(
      and(
        eq(documentTags.memexId, memexId),
        eq(documentTags.tagId, tagId),
        eq(documents.docType, "spec"),
        isNull(documents.archivedAt),
        ne(documents.status, "done"),
        isNotNull(documents.boardKey),
        ne(documents.id, specId),
      ),
    );
  const ordered = rows
    .map((r) => ({ id: r.id, handle: r.handle, boardKey: r.boardKey as string }))
    .sort(compareBoardOrder);
  return ordered.length > 0 ? ordered[ordered.length - 1].handle : null;
}

/**
 * The std-53 warning for a join whose placement failed: the outcome first, then the
 * negative retry instruction, then the repair as a call the caller can make as written
 * — `spec(verb: "place")` with canonical refs, since it refuses bare handles (std-10) —
 * or a drag on the board for a person (std-34: never an MCP-only step). `home` is the
 * Memex's `<namespace>/<memex>`; `after` is the anchor's handle, null when the read that
 * finds it failed. Only reached on the failure path, so its one lookup costs nothing on
 * a clean join.
 */
function placementWarning(home: string, spec: string, milestone: string, after: string | null): string {
  const ref = (handle: string) => `"${home}/specs/${handle}"`;
  const outcome =
    `Tagged: ${spec} joined milestone ${milestone}, but it could not be placed after ` +
    `${after ?? `${milestone}'s last Spec`} on the board, so it keeps its old place there. ` +
    "⚠️ The tag and the join are saved — do not apply the tag again. ";
  return after
    ? `${outcome}To fix the order, call spec(verb: "place", ref: ${ref(spec)}, after: ${ref(after)}), ` +
        `or drag ${spec} below ${after} on the board.`
    : `${outcome}To fix the order, find ${milestone}'s last Spec in its order of work and call ` +
        `spec(verb: "place", ref: ${ref(spec)}, after: "<that Spec's ref>"), or drag ${spec} below it on the board.`;
}

/** The warning with the Memex's canonical prefix, looked up behind afterCommit; if that
 *  lookup fails too, a placeholder prefix the caller fills in (still never a throw). */
async function joinWarning(memexId: string, spec: string, milestone: string, after: string | null): Promise<string> {
  const slugs = await afterCommit("milestone join: memex slugs for the repair", () => memexSlugsById(memexId));
  const home = slugs.ok && slugs.value ? `${slugs.value.namespace}/${slugs.value.memex}` : "<namespace>/<memex>";
  return placementWarning(home, spec, milestone, after);
}

/**
 * After the tag transaction commits: place a Spec that joined a milestone directly
 * after the milestone's last not-Done Spec. With no such Spec it keeps its place, as
 * does an archived Spec (it has no live place to move) and a Spec joining an archived
 * milestone (the milestone has no order of work to join; no warning either). Never
 * throws: every step runs behind afterCommit, which logs the error object, and a failure
 * returns the warning — the join stands either way (std-53 cl-1..5, cl-8). Returns null
 * when nothing needs saying.
 */
async function placeJoiningSpec(
  ctx: RequestCtx,
  memexId: string,
  spec: LockedSpec,
  milestone: BoundMilestone,
): Promise<string | null> {
  if (spec.archived || milestone.archived) return null;
  const last = await afterCommit(`milestone join: ${milestone.handle}'s last Spec`, () =>
    lastMilestoneSpec(memexId, milestone.tagId, spec.id),
  );
  if (!last.ok) return joinWarning(memexId, spec.handle, milestone.handle, null);
  if (last.value === null) return null;
  const anchor = last.value;
  const placed = await afterCommit(`milestone join: place ${spec.handle} after ${anchor}`, () =>
    placeSpecs(ctx, memexId, [spec.handle], { after: anchor }),
  );
  return placed.ok ? null : joinWarning(memexId, spec.handle, milestone.handle, anchor);
}

/**
 * The Memex's LIVE tag catalogue, ordered scope-then-value. Feeds the REST `/tags`
 * type-ahead (t-4) and the board's tag filter: the picker offers every `scope::value`
 * already coined in this Memex so users converge on a shared vocabulary instead of
 * minting near-duplicates. Catalogue-wide (every live row in `tags` for the Memex),
 * independent of which Specs currently carry them.
 *
 * spec-599 (dec-1, ac-20): archived tags are left out — never offered or suggested. The
 * predicate is exactly tags_memex_id_live_idx's (`memex_id = $1 AND archived_at IS NULL`),
 * so the read touches live rows only however large the archived set grows (std-39);
 * pinned by EXPLAIN in tags-archive.spec-599.
 */
export async function listMemexTags(memexId: string): Promise<TagView[]> {
  return db
    .select(tagViewColumns())
    .from(tags)
    .where(and(eq(tags.memexId, memexId), isNull(tags.archivedAt)))
    .orderBy(tags.scope, tags.value);
}

// ─── Tag curation (spec-418 t-2): create / rename / delete ───────────────────
// The catalogue-admin mutation set is EXACTLY {create, rename, delete} — no merge,
// ever (dec-2, ac-11/ac-12). These differ from the create-or-pick attach path above:
// createTag BLOCKS on a duplicate (getOrCreateTag silently returns the existing);
// renameTag/deleteTag operate on the catalogue row and fan an event out per affected
// Spec. Every write goes through mutate() with the caller's RequestCtx so channel
// attribution is correct (std-8/std-32, ac-19).

/**
 * The milestone a catalogue tag is bound to, as the Manage-tags page may see it
 * (spec-590 t-37). With Milestones on it names the milestone; with it off the tag is
 * still bound and still undeletable (ac-30), so the page is told THAT it is bound and
 * nothing that identifies the milestone (ac-38).
 */
export type TagMilestone =
  | { readonly handle: string; readonly title: string; readonly archived: boolean }
  | { readonly bound: true };

/** A catalogue tag plus how many Specs currently carry it. Feeds the admin list (t-5).
 *  spec-599: archived tags are included, flagged by `archivedAt` / `archivedByName`. */
export interface TagWithCount extends CatalogueTag {
  assignedCount: number;
  /** The milestone bound to the tag, or null when none is (t-37). */
  milestone: TagMilestone | null;
}

export interface TagCatalogueOpts {
  /** Whether Milestones is switched on for the Memex — the caller reads the switch, which
   *  this file cannot (ac-44). Off: a bound tag carries only `{ bound: true }`. */
  readonly milestonesVisible: boolean;
  /** spec-599 t-3: only the archived tags (GET /docs/tags?archived=true), filtered in the
   *  query, so the live rows' counts are never computed for it (std-39). */
  readonly archivedOnly?: boolean;
}

function catalogueMilestone(bound: BoundMilestone | undefined, visible: boolean): TagMilestone | null {
  if (!bound) return null;
  return visible ? { handle: bound.handle, title: bound.title, archived: bound.archived } : { bound: true };
}

/** The plain-reason DUPLICATE block, shared by createTag, renameTag's pre-check, and
 *  the renameTag race-mapping (ac-13/ac-38) so every path surfaces one message shape
 *  that NAMES the colliding tag. */
function duplicateBlock(existingLabel: string): ValidationError {
  return new ValidationError(`A tag named "${existingLabel}" already exists`);
}

/** True when a driver error is a Postgres unique-violation (SQLSTATE 23505). drizzle
 *  wraps the driver error, so the code can ride either on the error itself or `.cause`
 *  (see the t-1 CI-index test). */
function isUniqueViolation(err: unknown): boolean {
  const code =
    (err as { code?: string } | null)?.code ??
    (err as { cause?: { code?: string } } | null)?.cause?.code;
  return code === "23505";
}

/** Find a tag in this Memex whose (scope, value) matches CASE-INSENSITIVELY, or null.
 *  The read side of the 0125 CI unique index — used by the duplicate guards so a
 *  case-variant collision is caught before the write, not only at the index. Also the
 *  resolver the MCP tag(rename)/tag_delete string path uses to honour dec-8 (an agent
 *  names a tag from memory in arbitrary casing; the case-sensitive findTag would 404 a
 *  tag that demonstrably exists as a single canonical row). */
export async function findTagCI(
  memexId: string,
  scope: string | null,
  value: string,
): Promise<TagView | null> {
  const ciScopePred =
    scope === null ? isNull(tags.scope) : sql`lower(${tags.scope}) = lower(${scope})`;
  const [row] = await db
    .select(tagViewColumns())
    .from(tags)
    .where(
      and(eq(tags.memexId, memexId), ciScopePred, sql`lower(${tags.value}) = lower(${value})`),
    )
    .limit(1);
  return row ?? null;
}

/** The Spec ids currently carrying a tag (tenant-scoped). Computed BEFORE a rename or
 *  delete so the mutate() key list can fan one `document` updated event per affected
 *  Spec while the underlying data change stays a single set-based statement (ac-16). */
async function docIdsCarryingTag(memexId: string, tagId: string): Promise<string[]> {
  const rows = await db
    .select({ docId: documentTags.docId })
    .from(documentTags)
    .where(and(eq(documentTags.memexId, memexId), eq(documentTags.tagId, tagId)));
  return rows.map((r) => r.docId);
}

/** Build the mutate() key list for a curation mutation that touches the tag row AND
 *  N Specs: one `tag` event (created/updated/deleted) + one `document` updated per
 *  affected Spec (ac-16/ac-39 — a single mutate() emits the whole fan-out atomically). */
function curationKeys(
  memexId: string,
  tagAction: "updated" | "deleted",
  affectedDocIds: string[],
): ChangeKey[] {
  return [
    { memexId, entity: "tag", action: tagAction },
    ...affectedDocIds.map(
      (docId): ChangeKey => ({ memexId, docId, entity: "document", action: "updated" }),
    ),
  ];
}

/**
 * Mint a NEW catalogue tag. Unlike getOrCreateTag (which silently returns an existing
 * row), createTag BLOCKS on a duplicate: it is the admin "add a tag" action, so a
 * collision is a user error to surface, not a silent no-op (ac-27). Validation runs at
 * the boundary before any write (ac-37). The ONLY block is the duplicate-name guard
 * (an archived tag's name is reserved, spec-599 dec-2, and refused with its own words) —
 * a brand-new catalogue tag is on no Spec, so the per-scope exclusivity rule can never
 * apply here (ac-29). Emits a single {entity:'tag', action:'created'} via mutate().
 */
export async function createTag(
  ctx: RequestCtx,
  memexId: string,
  scope: string | null,
  value: string,
): Promise<Mutated<Tag>> {
  const clean = validateTagInput(scope, value);

  const existing = await findTagCI(memexId, clean.scope, clean.value);
  if (existing) throw nameTaken(existing);

  return mutate(ctx, { memexId, entity: "tag", action: "created" }, async () => {
    try {
      const [row] = await db
        .insert(tags)
        .values({ memexId, scope: clean.scope, value: clean.value })
        .returning();
      return row;
    } catch (err) {
      // Lost the check-then-write race to a concurrent create: refuse as the pre-check
      // would have, naming the winner (or the reservation, if it was archived since).
      if (!isUniqueViolation(err)) throw err;
      const winner = await findTagCI(memexId, clean.scope, clean.value);
      throw winner ? nameTaken(winner) : duplicateBlock(formatTag(clean));
    }
  });
}

/** The refusal for a name another tag holds: archived (spec-599 dec-2) or live. */
function nameTaken(holder: TagView): ValidationError {
  return holder.archivedAt !== null ? archivedTagNameReserved() : duplicateBlock(formatTag(holder));
}

/**
 * Rename a catalogue tag's (scope, value). Validates at the boundary (ac-37), then runs
 * two guards BEFORE any write, each a plain-reason block that changes NO row:
 *   (a) DUPLICATE (ac-13): a DIFFERENT tag already holds the target (scope, value)
 *       case-insensitively → block, naming the existing tag.
 *   (b) SCOPE-EXCLUSIVITY (ac-14): only when the new scope is non-null. If any Spec
 *       carries THIS tag AND some OTHER tag already in the new scope (a different
 *       value), the rename would leave that Spec with two values in one scope. Block
 *       with a reason that names the scope and SUMMARISES the count of affected Specs
 *       (never an enumeration). A single COUNT query.
 * The rename itself is a SINGLE set-based UPDATE inside ONE mutate() whose keys fan one
 * `document` updated event per affected Spec plus one `tag` updated event (ac-16/ac-39).
 * The UPDATE is wrapped so a lost check-then-write race (unique index, SQLSTATE 23505)
 * is re-thrown as the SAME duplicate block — never a raw DB error (ac-38).
 */
export async function renameTag(
  ctx: RequestCtx,
  memexId: string,
  tagId: string,
  newScope: string | null,
  newValue: string,
): Promise<Mutated<CatalogueTag>> {
  const clean = validateTagInput(newScope, newValue);

  // spec-590 t-8: under the Memex's tenant context, so the milestone guard reads the
  // bindings through renameTag's own transaction under the restricted role too.
  return runWithMemexId(memexId, async () => {
    // Fan-out targets computed BEFORE the write; the data change is one set-based UPDATE.
    const affectedDocIds = await docIdsCarryingTag(memexId, tagId);
    return mutate(ctx, curationKeys(memexId, "updated", affectedDocIds), () =>
      // spec-590 t-5: the guards and the UPDATE run in ONE transaction behind the Memex's
      // tag-scope lock, held EXCLUSIVE, so no apply can land between the guard's count
      // and the rename (lock order: the file header).
      db.transaction(async (tx) => {
        await excludeTagScopeLock(tx, memexId);
        await assertRenameAllowed(tx, memexId, tagId, clean);
        try {
          const [row] = await tx
            .update(tags)
            .set({ scope: clean.scope, value: clean.value })
            .where(and(eq(tags.id, tagId), eq(tags.memexId, memexId)))
            .returning(catalogueTagColumns());
          return row;
        } catch (err) {
          // Lost the check-then-write race: a concurrent writer took (scope, value) between
          // our duplicate pre-check and this UPDATE. Map the CI-index violation to the SAME
          // duplicate block so the caller never sees a raw 23505 (ac-38).
          if (isUniqueViolation(err)) throw duplicateBlock(formatTag(clean));
          throw err;
        }
      }),
    );
  });
}

/** renameTag's guards, read inside its transaction: the tag exists here, no OTHER tag
 *  already holds the target (scope, value) case-insensitively, and no Spec would end
 *  up with two values in the destination scope. Throws; writes nothing. */
async function assertRenameAllowed(
  tx: Tx,
  memexId: string,
  tagId: string,
  clean: ParsedTag,
): Promise<void> {
  const [tag] = await tx
    .select()
    .from(tags)
    .where(and(eq(tags.id, tagId), eq(tags.memexId, memexId)))
    .limit(1);
  if (!tag) throw new NotFoundError(`Tag ${tagId} not found in this Memex`);

  // spec-590 dec-12: a tag bound to a milestone (archived ones included) may be renamed
  // within the milestone tag group — the milestone follows its stable id — but never out
  // of it. Read through this transaction, after its exclusive tag-scope lock, whatever
  // the Milestones switch says.
  await assertTagChangeAllowed(tag, { kind: "rename", newScope: clean.scope }, tx);

  // (a) DUPLICATE — a DIFFERENT tag already holds the target (scope, value) CI.
  const dupScopePred =
    clean.scope === null
      ? isNull(tags.scope)
      : sql`lower(${tags.scope}) = lower(${clean.scope})`;
  const [dup] = await tx
    .select()
    .from(tags)
    .where(
      and(
        eq(tags.memexId, memexId),
        dupScopePred,
        sql`lower(${tags.value}) = lower(${clean.value})`,
        ne(tags.id, tagId),
      ),
    )
    .limit(1);
  if (dup) throw nameTaken(dup);

  // (b) SCOPE-EXCLUSIVITY — only meaningful when moving INTO a scope. Count DISTINCT
  // Specs that carry THIS tag and ALSO carry some other tag already in the new scope
  // (a different value): those would end up with two values in one scope. One query.
  if (clean.scope === null) return;
  const [{ n }] = (await tx.execute(sql`
    SELECT count(DISTINCT dt1.document_id)::int AS n
    FROM document_tags dt1
    JOIN document_tags dt2
      ON dt2.document_id = dt1.document_id AND dt2.memex_id = dt1.memex_id
    JOIN tags t2 ON t2.id = dt2.tag_id
    WHERE dt1.memex_id = ${memexId}
      AND dt1.tag_id = ${tagId}
      AND t2.id <> ${tagId}
      AND lower(t2.scope) = lower(${clean.scope})
      AND lower(t2.value) <> lower(${clean.value})
  `)) as unknown as Array<{ n: number }>;
  if (n > 0) {
    throw new ValidationError(
      `Renaming into the "${clean.scope}" scope would put two "${clean.scope}" ` +
        `values on ${n} Spec${n === 1 ? "" : "s"} that already use it. ` +
        `Resolve those first.`,
    );
  }
}

/**
 * Delete a catalogue tag. Only a typo-like tag can go (spec-599 dec-3): one on no document
 * and bound to no milestone. Two refusals, in this order, each a ValidationError with its
 * own code so the Manage-tags page can say why and offer the way forward:
 *   1. a tag bound to a milestone (spec-590 dec-12, ac-30; archived milestones included,
 *      whatever the Milestones switch says): TAG_MILESTONE_BOUND_CODE, naming the
 *      milestone. ON DELETE RESTRICT on milestones.tag_id backs it; a binding the guard
 *      missed is mapped to the same refusal.
 *   2. a tag any document carries (spec-599 dec-3, ac-8): TAG_CARRIED_BY_SPECS_CODE, with
 *      how many carry it and the way forward, archive, which keeps it on them. Deleting it
 *      would silently strip it from their record.
 * Locks (the header): the tags row FOR UPDATE, then the guards read under it, so a link an
 * apply was making when the delete began is counted, and a later apply finds no tag. The
 * single DELETE then drops the row; it carries no link, so the FK cascade on
 * document_tags.tag_id has nothing left to remove. Emits one `tag` deleted event. The
 * result keeps its spec-418 shape; affectedDocIds is always empty now that a carried tag
 * is refused.
 */
export async function deleteTag(
  ctx: RequestCtx,
  memexId: string,
  tagId: string,
): Promise<Mutated<{ removed: number; affectedDocIds: string[] }>> {
  // spec-590 t-8: under the Memex's tenant context, so the guards' reads hold under the
  // restricted role too.
  return runWithMemexId(memexId, async () =>
    mutate(ctx, curationKeys(memexId, "deleted", []), () =>
      db.transaction(async (tx) => {
        const [tag] = await tx
          .select()
          .from(tags)
          .where(and(eq(tags.id, tagId), eq(tags.memexId, memexId)))
          .for("update");
        if (!tag) throw new NotFoundError(`Tag ${tagId} not found in this Memex`);
        await assertTagChangeAllowed(tag, { kind: "delete" }, tx);
        const carriers = await countCarriers(tx, memexId, tagId);
        if (carriers > 0) throw carriedTagRefusal(tag, carriers);
        try {
          const deleted = await tx
            .delete(tags)
            .where(and(eq(tags.id, tagId), eq(tags.memexId, memexId)))
            .returning({ id: tags.id });
          return { removed: deleted.length, affectedDocIds: [] as string[] };
        } catch (err) {
          // A milestone the guard did not see holds the tag: the RESTRICT FK refused the
          // DELETE. This transaction is now aborted, so re-run the guard outside it (its
          // own read under the Memex context) for the refusal naming the milestone, never
          // a raw 23503. Should the re-read still miss the binding, refuse anyway with
          // the same code (t-37), so the page treats it as the binding it is.
          if (isMilestoneBindingViolation(err)) {
            await assertTagChangeAllowed(tag, { kind: "delete" });
            throw new ValidationError(
              `The tag "${formatTag(tag)}" cannot be deleted: a milestone is bound to it.`,
              TAG_MILESTONE_BOUND_CODE,
            );
          }
          throw err;
        }
      }),
    ),
  );
}

/** How many documents carry the tag: one count over document_tags_memex_tag_idx. */
async function countCarriers(tx: Tx, memexId: string, tagId: string): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(documentTags)
    .where(and(eq(documentTags.memexId, memexId), eq(documentTags.tagId, tagId)));
  return row?.n ?? 0;
}

/** spec-599 dec-3 (ac-8): the refusal to delete a tag Specs carry, pointing to archive. */
function carriedTagRefusal(tag: Pick<Tag, "scope" | "value">, carriers: number): ValidationError {
  const many = carriers === 1 ? "1 Spec carries it" : `${carriers} Specs carry it`;
  return new ValidationError(
    `The tag "${formatTag(tag)}" can't be deleted: ${many}. Archive it instead: those Specs keep it.`,
    TAG_CARRIED_BY_SPECS_CODE,
  );
}

// ─── Archive / restore (spec-599 dec-1, s-2) ──────────────────────────────────

/** What archiveTag / restoreTag hand back: the tag as Manage tags sees it. */
export interface TagArchived {
  readonly tag: CatalogueTag;
  /** False when the tag was already archived (archive) or already live (restore). */
  readonly changed: boolean;
}

/**
 * Archive a tag (no reason, spec-599 dec-4): it leaves the pickers and the board filter,
 * stays on the Specs that carry it, and keeps its name reserved. Stamped with who from the
 * request context (std-32), never from a request body; the channel rides the bus event.
 * A milestone's tag is refused (TAG_MILESTONE_BOUND_CODE, naming the milestone), whatever
 * the Milestones switch says (spec-590 dec-12): it is archived with its milestone.
 * Idempotent: archiving an archived tag changes nothing (changed: false).
 */
export async function archiveTag(
  ctx: RequestCtx,
  memexId: string,
  tagId: string,
): Promise<Mutated<TagArchived>> {
  return changeTagArchive(ctx, memexId, tagId, "archive");
}

/** Restore an archived tag: it is offered again, and its archive stamps are cleared. The
 *  same refusal for a milestone's tag, the same idempotence, as archiveTag. */
export async function restoreTag(
  ctx: RequestCtx,
  memexId: string,
  tagId: string,
): Promise<Mutated<TagArchived>> {
  return changeTagArchive(ctx, memexId, tagId, "restore");
}

/**
 * archiveTag / restoreTag. Locks, in order (the header): the Memex's tag-scope lock
 * SHARED, then the tags row FOR NO KEY UPDATE, read here and held by the archive step.
 * The binding guard reads under both, so a milestone created over this tag commits first
 * and is refused, or starts after and binds a tag whose state is settled. One `tag`
 * updated event carries the tag id and its new state; the Specs carrying the tag are not
 * fanned out, as their chips don't change (dec-1) and their number is unbounded (std-39).
 */
async function changeTagArchive(
  ctx: RequestCtx,
  memexId: string,
  tagId: string,
  action: TagArchiveAction,
): Promise<Mutated<TagArchived>> {
  const actor = await resolveActorColumns(ctx);
  const actorCtx = attributedCtx(ctx, actor);
  return runWithMemexId(memexId, async () => {
    // Already in the asked-for state: nothing to write, nothing to emit (archiveDoc's
    // idempotence). The bound refusal still comes first, so re-archiving a milestone's
    // tag on its own is refused, never a silent success.
    const [current] = await db
      .select()
      .from(tags)
      .where(and(eq(tags.id, tagId), eq(tags.memexId, memexId)))
      .limit(1);
    if (!current) throw new NotFoundError(`Tag ${tagId} not found in this Memex`);
    await assertTagChangeAllowed(current, { kind: action });
    if ((current.archivedAt !== null) === (action === "archive")) {
      const unchanged: TagArchived = { tag: toCatalogueTag(current), changed: false };
      return mutate(actorCtx, tagArchiveKey(memexId, action), async () => unchanged, { silent: true });
    }
    // The transaction re-reads under its locks: a concurrent archive that committed first
    // makes this one a no-op that still emits its key (mutate() can't turn silent
    // mid-flight) — a redundant refetch, accepted as archiveDoc accepts it.
    return mutate(
      actorCtx,
      tagArchiveKey(memexId, action),
      () =>
        db.transaction(async (tx) => {
          await shareTagScopeLock(tx, memexId);
          const [tag] = await tx
            .select()
            .from(tags)
            .where(and(eq(tags.id, tagId), eq(tags.memexId, memexId)))
            .for("no key update");
          if (!tag) throw new NotFoundError(`Tag ${tagId} not found in this Memex`);
          await assertTagChangeAllowed(tag, { kind: action }, tx);
          const done = await archiveOrRestoreTagWithin(tx, memexId, tagId, actor, action);
          return { tag: toCatalogueTag(done.tag), changed: done.changed };
        }),
    );
  });
}

/** The one `tag` updated event an archive or restore emits: the tag and its new state. */
function tagArchiveKey(memexId: string, action: TagArchiveAction): (r: TagArchived) => ChangeKey {
  return (r) => ({
    memexId,
    entity: "tag",
    action: "updated",
    payload: { tagId: r.tag.id, archived: r.tag.archivedAt !== null },
    narrative: `${action === "archive" ? "archived" : "restored"} tag ${formatTag(r.tag)}`,
  });
}

/** True when a driver error is the milestones.tag_id RESTRICT FK refusing a delete. */
function isMilestoneBindingViolation(err: unknown): boolean {
  const e = (err as { code?: string; constraint_name?: string; cause?: unknown } | null) ?? null;
  const cause = (e?.cause as { code?: string; constraint_name?: string } | undefined) ?? undefined;
  const code = e?.code ?? cause?.code;
  const constraint = e?.constraint_name ?? cause?.constraint_name;
  return code === "23503" && constraint === "milestones_tag_id_tags_id_fk";
}

/**
 * The tag catalogue for a Memex with each tag's assigned-Spec count, computed in a
 * SINGLE aggregate query (LEFT JOIN document_tags GROUP BY tag) — never N per-tag
 * counts (ac-18/std-39). Orphan tags (on no Spec) report assignedCount 0. Ordered
 * scope-then-value for stable rendering. Feeds the admin catalogue view (t-5).
 *
 * spec-590 t-37: each tag also carries its milestone binding, so the page can refuse a
 * bound tag's Delete before it is pressed. One more read, boundMilestoneFor over every
 * tag id at once — two queries however large the catalogue (std-39).
 */
export async function listMemexTagsWithCounts(
  memexId: string,
  opts: TagCatalogueOpts,
): Promise<TagWithCount[]> {
  const rows = await db
    .select({
      ...catalogueTagColumns(),
      assignedCount: sql<number>`count(${documentTags.docId})::int`,
    })
    .from(tags)
    .leftJoin(documentTags, eq(documentTags.tagId, tags.id))
    .where(opts.archivedOnly ? and(eq(tags.memexId, memexId), isNotNull(tags.archivedAt)) : eq(tags.memexId, memexId))
    .groupBy(tags.id)
    .orderBy(tags.scope, tags.value);
  const bound = await boundMilestoneFor(memexId, rows.map((r) => r.id));
  return rows.map((r) => ({ ...r, milestone: catalogueMilestone(bound.get(r.id), opts.milestonesVisible) }));
}

/** The tags currently on a Spec, ordered scope-then-value for stable rendering. An
 *  archived tag is kept, flagged by `archivedAt` (spec-599 dec-1). */
export async function listDocTags(memexId: string, docId: string): Promise<TagView[]> {
  return db
    .select(tagViewColumns())
    .from(documentTags)
    .innerJoin(tags, eq(tags.id, documentTags.tagId))
    .where(and(eq(documentTags.memexId, memexId), eq(documentTags.docId, docId)))
    .orderBy(tags.scope, tags.value);
}

/**
 * Batch sibling of listDocTags (t-4): the tags on each of many Specs in ONE
 * round-trip, keyed by docId. Feeds the REST list endpoint so the Specs board
 * can render every card's tags without an N+1 fan-out — mirrors the single-query
 * attach pattern used by listDocs's includeAssignees. Docs with no tags are
 * absent from the map (callers default to []). Ordered scope-then-value within
 * each doc for stable rendering.
 */
export async function listDocTagsForDocs(
  memexId: string,
  docIds: string[],
): Promise<Map<string, TagView[]>> {
  const byDoc = new Map<string, TagView[]>();
  if (docIds.length === 0) return byDoc;

  const rows = await db
    .select({ docId: documentTags.docId, ...tagViewColumns() })
    .from(documentTags)
    .innerJoin(tags, eq(tags.id, documentTags.tagId))
    .where(and(eq(documentTags.memexId, memexId), inArray(documentTags.docId, docIds)))
    .orderBy(tags.scope, tags.value);

  for (const { docId, ...tag } of rows) {
    const list = byDoc.get(docId) ?? [];
    list.push(tag);
    byDoc.set(docId, list);
  }
  return byDoc;
}

/**
 * High-level entry point used by the MCP doc-update path (t-4): apply a
 * `scope::value`/flat tag string to a Spec, creating the tag if it's new and
 * honouring per-scope mutual exclusivity. Validates the Spec belongs to the Memex
 * (the same-tenant invariant) before writing.
 */
export async function applyTagString(
  ctx: RequestCtx,
  memexId: string,
  docId: string,
  raw: string,
  addedBy?: string | null,
): Promise<Mutated<AppliedTag>> {
  await assertDocInMemex(memexId, docId);
  const { scope, value } = parseTagInput(raw);
  const actorCtx = await withActorName(ctx);
  const tag = await getOrCreateTag(actorCtx, memexId, scope, value);
  // setTagOnDoc is the observable write (emits `document` updated) and returns the
  // Mutated brand. Forward that brand onto the resolved tag so the compile-time
  // guarantee survives this orchestrator boundary (spec-156 ac-20) — no second emit.
  // spec-590 t-8: the tag carries the join's placement warning, if any, to the reply.
  const link = await setTagOnDoc(actorCtx, memexId, docId, tag, addedBy);
  return forwardBrand(link, { ...tag, placementWarning: link?.placementWarning ?? null });
}

/**
 * Batch form of applyTagString (t-4 cleanup): validate the Spec belongs to the
 * Memex ONCE, then apply each `scope::value`/flat string in order (create-or-pick +
 * per-scope mutual exclusivity), returning the resolved tags. This is the entry point
 * the REST set route uses, so a picker sending N tags pays one tenant check rather
 * than N. NOTE: not a single transaction — each apply still emits its own change event
 * and a mid-batch invalid entry leaves earlier applies committed; adequate for the
 * small N a picker sends, and documented so larger callers know the semantics.
 */
export async function applyTagStrings(
  ctx: RequestCtx,
  memexId: string,
  docId: string,
  raws: string[],
  addedBy?: string | null,
  opts: TagWriteOpts = {},
): Promise<AppliedTag[]> {
  await assertDocInMemex(memexId, docId);
  // Resolve the actor's name once for the batch, not once per tag.
  const actorCtx = await withActorName(ctx);
  const applied: AppliedTag[] = [];
  for (const raw of raws) {
    const { scope, value } = parseTagInput(raw);
    const tag = await getOrCreateTag(actorCtx, memexId, scope, value);
    const link = await setTagOnDoc(actorCtx, memexId, docId, tag, addedBy, opts);
    applied.push({ ...tag, placementWarning: link?.placementWarning ?? null });
  }
  return applied;
}

/**
 * High-level remove counterpart to applyTagString (t-4): take a `scope::value`/flat
 * string, resolve it to an existing catalogue tag, and drop its link from the Spec.
 * Returns the resolved tag when a link was actually removed, or null when the tag
 * doesn't exist in this Memex or wasn't on the Spec (idempotent no-op). Never creates
 * a catalogue row — a remove of an unknown tag is silently a no-op.
 */
export async function removeTagString(
  ctx: RequestCtx,
  memexId: string,
  docId: string,
  raw: string,
): Promise<Mutated<TagView> | null> {
  await assertDocInMemex(memexId, docId);
  const { scope, value } = parseTagInput(raw);
  const tag = await findTag(memexId, scope, value);
  if (!tag) return null;
  // removeTagFromDoc is the observable write (emits `document` updated) and returns
  // the Mutated brand. Forward that brand onto the resolved tag so the compile-time
  // guarantee survives this orchestrator boundary (spec-156 ac-20). When nothing was
  // actually linked we return a plain null — a true no-op with no write to brand.
  const result = await removeTagFromDoc(ctx, memexId, docId, tag.id);
  return result.removed > 0 ? forwardBrand(result, tag) : null;
}

/** Guard the same-tenant invariant: the Spec must exist in this Memex. */
async function assertDocInMemex(memexId: string, docId: string): Promise<void> {
  const [doc] = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.id, docId), eq(documents.memexId, memexId)))
    .limit(1);
  if (!doc) throw new NotFoundError(`Document ${docId} not found in this Memex`);
}
