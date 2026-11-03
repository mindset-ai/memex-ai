// spec-599 s-2 ("Archive and restore are one transaction") — the ONE step that archives or
// restores a tags row inside a CALLER'S transaction. Two callers, both inside their own
// mutate() callback:
//   - services/tags.ts archiveTag / restoreTag, the standalone tag archive, after its
//     tag-scope lock and assertTagChangeAllowed (a milestone's tag is refused there);
//   - the milestone's composed archive and restore (spec-599 t-2), which archive or
//     restore the milestone's tag in the milestone's transaction, so the two change
//     together or not at all. That path is the legitimate way a milestone's tag is
//     archived, so this step never asks assertTagChangeAllowed.
//
// Why a module of its own: the step takes the caller's `tx` and must NOT open a
// transaction or call mutate() (a mutate() here would double-emit and let the tag commit
// while the milestone rolled back). Its raw write therefore sits outside a lexical
// mutate() callback, and the std-8 static scan's allowlist is file-granular: an entry on
// services/tags.ts would blunt the guard for every writer in it. Same isolation as
// spec-pause.ts and ac-supersession.ts. This module writes `tags` only, never
// `document_tags`, so std-55 cl-2's rule on tag writes is untouched.
//
// LOCK (std-39 cl-2). Exactly one: the tags row, FOR NO KEY UPDATE (the UPDATE's own row
// lock, or the fallback SELECT's when the row is already in the asked-for state), held to
// the caller's commit. No other row, no advisory lock. A caller keeps its order by taking
// its own locks first: the milestone path locks the milestone row, then calls this (the
// milestone row, then the tag row). A tag apply (services/tags.ts setTagOnDoc) reads the
// row FOR SHARE, so an apply and an archive of one tag queue on this row and the apply
// sees the committed state: it never links a tag archived under it.
// A caller that also takes the Memex's tag-scope advisory lock (lockTagScopeShared /
// lockTagScopeExclusive) must take it BEFORE calling this, never after: a tag apply holds
// that lock while it waits for this row, so asking for the lock while holding the row
// would close a cycle.

import { and, eq, isNotNull, isNull } from "drizzle-orm";
import type { db } from "../db/connection.js";
import { tags, type Tag } from "../db/schema.js";
import { NotFoundError } from "../types/errors.js";
import type { ChangeKey } from "./mutate.js";

/**
 * The one `tag` updated key a tag's archive or restore emits, whoever archives it: the tag
 * service (archiveTag / restoreTag, with its narrative) and a milestone's archive and restore
 * (lifecycle.ts, the tag riding the milestone's own keys). One shape, so the catalogue and the
 * pickers refetch the same way after either.
 */
export function tagArchiveChangeKey(memexId: string, tagId: string, archived: boolean, narrative?: string): ChangeKey {
  return { memexId, entity: "tag", action: "updated", payload: { tagId, archived }, ...(narrative ? { narrative } : {}) };
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type TagArchiveAction = "archive" | "restore";

/** Who archives (std-32): resolved by the caller from its RequestCtx, never a request body. */
export interface TagArchiver {
  readonly actorUserId: string | null;
  readonly actorName: string | null;
}

export interface TagArchiveResult {
  /** The tags row as this transaction leaves it. */
  readonly tag: Tag;
  /** False when the tag was already archived (archive) or already live (restore). */
  readonly changed: boolean;
}

/**
 * Archive or restore one tag of `memexId` inside the caller's transaction. Archive stamps
 * archived_at / archived_by_user_id / archived_by_name from `actor`; restore clears all
 * three. Idempotent: archiving an archived tag (or restoring a live one) changes nothing,
 * keeps the first archive's stamps, and returns `changed: false`. A tag that is not in this
 * Memex is a NotFoundError (std-7). Takes the tags row lock described in the header.
 */
export async function archiveOrRestoreTagWithin(
  tx: Tx,
  memexId: string,
  tagId: string,
  actor: TagArchiver,
  action: TagArchiveAction,
): Promise<TagArchiveResult> {
  const archive = action === "archive";
  const [row] = await tx
    .update(tags)
    .set(
      archive
        ? { archivedAt: new Date(), archivedByUserId: actor.actorUserId, archivedByName: actor.actorName }
        : { archivedAt: null, archivedByUserId: null, archivedByName: null },
    )
    .where(
      and(
        eq(tags.id, tagId),
        eq(tags.memexId, memexId),
        archive ? isNull(tags.archivedAt) : isNotNull(tags.archivedAt),
      ),
    )
    .returning();
  if (row) return { tag: row, changed: true };

  const [current] = await tx
    .select()
    .from(tags)
    .where(and(eq(tags.id, tagId), eq(tags.memexId, memexId)))
    .for("no key update");
  if (!current) throw new NotFoundError(`Tag ${tagId} not found in this Memex`);
  return { tag: current, changed: false };
}
