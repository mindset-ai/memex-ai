// spec-455 t-3 — the placement write: the ONE function a board drag (REST) and the
// MCP verb `spec place` both call to give Specs a place in their Memex's board order.
//
// The board order is `board_key, id` over every Spec row of the Memex (archived rows
// included: they keep their keys, so they still sit between live neighbours and a key
// computed without them could collide with one). A placement names Specs by handle and
// a drop point relative to ONE anchor Spec (after / before it) or the top; it never
// takes a position or a key.
//
// WHAT IS WRITTEN. Normally exactly one row per placed Spec (ac-13): the placed Specs
// get consecutive keys from `keysBetween(lo, hi, n)`, where lo / hi are the keys either
// side of the drop point once the placed Specs are lifted out. No other Spec moves.
//
// THE dec-4 EXCEPTION. When the gap is a tie between equal keys, or too long for the
// generator, neighbours are re-keyed together with the placed Specs so the drop lands
// exactly where it was dropped; a placement is NEVER refused because of keys. The policy
// (which side widens, the headroom rule, the whole-board fallback) lives in the pure
// board-placement-plan.ts. Re-keyed neighbours change `board_key` only; their placed_*
// attribution is left as it was (nobody placed them).
//
// TENANCY (std-7, std-36). Every handle — placed and anchor — is resolved inside the
// named Memex only, under its RLS context (`runWithMemexId`), and every statement also
// filters on memex_id explicitly so the owner connection (which bypasses RLS) is scoped
// the same way. A handle that is not an existing, non-archived Spec there raises the
// same NotFoundError whether it is absent, archived, a non-Spec doc, or another
// Memex's: the message names only the handle the caller supplied.
//
// ATOMICITY AND LOCKING. The read of the order and every write commit in one
// transaction. Before the read, the transaction holds the Memex's advisory lock SHARED
// (`board_key_lock_id`, 0165): placements and Spec inserts share it and never block each
// other, while an insert's compaction (which rewrites every key of the Memex) takes it
// EXCLUSIVE, so a placement waits at most for one compacting transaction and never plans
// from keys a compaction is about to replace. The advisory lock is taken FIRST, while the
// transaction holds nothing, so that wait can never close a cycle. Before writing, the
// rows about to change — placed and re-keyed together — are locked with
// SELECT … ORDER BY id FOR NO KEY UPDATE, so two placements touching the same Specs always
// lock them in the same order and cannot deadlock, whatever order their callers named them
// in. 0165's re-seed and board_key_compact lock the same way.
// The mode is NO KEY UPDATE, not FOR UPDATE (spec-590 t-24, ac-49; spec-455 t-9 reached
// the same mode): the UPDATE writes board_key and placed_* only, no key column, so it
// needs no more. It still conflicts with itself, so placements and spec-590's
// `milestone order` (which locks the same way) still queue on shared rows. (`milestone
// order` takes no advisory lock: it mints no key and reads the keys it writes only after
// locking those rows, so a compaction cannot interleave with it — see its header.) It does NOT
// conflict with the KEY SHARE a foreign-key check takes, and FOR UPDATE would: with it,
// "placement holds A and waits for B; a tag apply holds B and waits for the tag-scope
// advisory lock; createMilestone holds that lock and waits for KEY SHARE on A
// (milestone_events.spec_id)" is a deadlock cycle.
// There is deliberately no board-wide lock or queue: the order is read before those
// row locks, so last write wins. A concurrent placement can leave a tie
// (the next placement into that gap separates it), and a placement computed from a stale
// read can land a Spec next to where a neighbour USED to be — e.g. T1 moves C while T2
// places D after C's old position. That is the accepted cost of never blocking a drag.
// The UPDATE re-asserts memex_id / doc_type, and archived_at for the placed rows, and
// must touch every placed Spec, or the whole placement rolls back as not-found (a Spec
// moved away or archived between the read and the write).
//
// BUS (std-8). One `spec_placement / updated` event per call through mutate(), however
// many rows were written: Memex-scoped, no docId, `payload: { handles }`.
//
// COST (std-39). One indexed read of the Memex's Spec rows (id, handle, key, archived_at
// — bounded by that Memex's Spec count, served by documents_spec_board_key_idx's
// memex_id prefix), one row-lock SELECT over the rows being written, and one UPDATE over
// a VALUES list, whatever the group size.

import { and, eq, sql } from "drizzle-orm";
import { compareBoardOrder } from "@memex/shared";
import { db, runWithMemexId } from "../db/connection.js";
import { documents } from "../db/schema.js";
import { NotFoundError, ValidationError } from "../types/errors.js";
import { resolveActorColumns } from "./actor.js";
import { mutate, type Mutated, type RequestCtx } from "./mutate.js";
import { MAX_PLACED, planPlacement } from "./board-placement-plan.js";

/** Where the placed Specs go: directly after or before one Spec, or the top of the board. */
export type PlacementTarget = { readonly after: string } | { readonly before: string } | { readonly top: true };

export interface PlacementResult {
  /** The placed Specs, in the order given, with the keys they now hold. */
  readonly placed: ReadonlyArray<{ readonly handle: string; readonly boardKey: string }>;
}

interface BoardRow {
  readonly id: string;
  readonly handle: string;
  readonly boardKey: string;
  readonly archived: boolean;
}

type Anchor = { readonly side: "after" | "before"; readonly handle: string } | { readonly side: "top" };

/** One message for every handle that does not resolve, so nothing about why leaks. */
function specNotFound(handle: string): NotFoundError {
  return new NotFoundError(`Spec ${handle} not found`);
}

function anchorOf(where: PlacementTarget): Anchor {
  if (where === null || typeof where !== "object") {
    throw new ValidationError("A placement takes exactly one of after, before or top");
  }
  const w = where as Partial<Record<"after" | "before" | "top", unknown>>;
  const given = (["after", "before", "top"] as const).filter((k) => w[k] !== undefined);
  if (given.length !== 1) {
    throw new ValidationError("A placement takes exactly one of after, before or top");
  }
  if (given[0] === "top") {
    if (w.top !== true) throw new ValidationError("top must be true");
    return { side: "top" };
  }
  const handle = w[given[0]];
  if (typeof handle !== "string" || handle.length === 0) {
    throw new ValidationError(`${given[0]} must name a Spec by handle`);
  }
  return { side: given[0], handle };
}

/** Input checks that need no database — hoisted above the write they protect (std-53). */
function validateInput(handles: readonly string[], anchor: Anchor): void {
  if (!Array.isArray(handles) || handles.length === 0) {
    throw new ValidationError("A placement must name at least one Spec");
  }
  if (handles.length > MAX_PLACED) {
    throw new ValidationError(`A placement may name at most ${MAX_PLACED} Specs (got ${handles.length})`);
  }
  if (handles.some((h) => typeof h !== "string" || h.length === 0)) {
    throw new ValidationError("Every placed Spec must be named by handle");
  }
  const seen = new Set<string>();
  for (const h of handles) {
    if (seen.has(h)) throw new ValidationError(`${h} is named more than once`);
    seen.add(h);
  }
  if (anchor.side !== "top" && seen.has(anchor.handle)) {
    throw new ValidationError(`${anchor.handle} cannot be placed relative to itself`);
  }
}

/** Index in `rest` of the drop point: the placed Specs go between rest[p-1] and rest[p]. */
function dropIndex(rest: readonly BoardRow[], anchor: Anchor, anchorId: string | null): number {
  if (anchor.side === "top") return 0;
  const i = rest.findIndex((r) => r.id === anchorId);
  return anchor.side === "after" ? i + 1 : i;
}

function narrativeOf(handles: readonly string[], anchor: Anchor): string {
  const what = handles.length <= 3 ? handles.join(", ") : `${handles.length} Specs`;
  return anchor.side === "top" ? `placed ${what} at the top` : `placed ${what} ${anchor.side} ${anchor.handle}`;
}

/**
 * Place Specs in their Memex's board order, in the order given, directly after or
 * before one Spec or at the top. A board drag is the one-handle case.
 *
 * Throws ValidationError for an empty list, more than 500 handles, a duplicate, an
 * anchor that is also placed, or a malformed target; NotFoundError (one message per
 * handle, whatever the reason) for any handle that is not an active Spec of `memexId`.
 * Never refuses a placement because of keys (dec-4).
 */
export async function placeSpecs(
  ctx: RequestCtx,
  memexId: string,
  handles: readonly string[],
  where: PlacementTarget,
): Promise<Mutated<PlacementResult>> {
  const anchor = anchorOf(where);
  validateInput(handles, anchor);
  const placedHandles = [...handles];

  // std-32: the placer's display name is denormalised at write time. A missing
  // channel stays NULL on the row (and the activity sink flags the event) rather
  // than silently becoming 'server'.
  const actor = await resolveActorColumns(ctx);

  return runWithMemexId(memexId, () =>
    mutate(
      ctx,
      {
        memexId,
        entity: "spec_placement",
        action: "updated",
        payload: { handles: placedHandles },
        narrative: narrativeOf(placedHandles, anchor),
      },
      () =>
        db.transaction(async (tx): Promise<PlacementResult> => {
          // Hold the Memex SHARED before reading the board (0165's board_key_lock_id):
          // a compaction rewrites every key under it EXCLUSIVE, so keys planned from
          // this read can never be written over a compaction committed in between.
          await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(board_key_lock_id(${memexId}::uuid))`);
          const rows = await tx
            .select({
              id: documents.id,
              handle: documents.handle,
              boardKey: documents.boardKey,
              archivedAt: documents.archivedAt,
            })
            .from(documents)
            .where(and(eq(documents.memexId, memexId), eq(documents.docType, "spec")));

          const board: BoardRow[] = rows
            .filter((r): r is typeof r & { boardKey: string } => r.boardKey !== null)
            .map((r) => ({ id: r.id, handle: r.handle, boardKey: r.boardKey, archived: r.archivedAt !== null }))
            .sort(compareBoardOrder);
          const active = new Map(board.filter((r) => !r.archived).map((r) => [r.handle, r]));
          const resolve = (handle: string): BoardRow => {
            const row = active.get(handle);
            if (!row) throw specNotFound(handle);
            return row;
          };

          const placed = placedHandles.map(resolve);
          const anchorId = anchor.side === "top" ? null : resolve(anchor.handle).id;
          const placedIds = new Set(placed.map((r) => r.id));
          const rest = board.filter((r) => !placedIds.has(r.id));
          const { placedKeys, rekeyed } = planPlacement(rest, dropIndex(rest, anchor, anchorId), placed.length);

          // Every row this placement writes, sorted by id: the lock order and the
          // write order are the same for every caller, so no two placements deadlock.
          const writes = [
            ...placed.map((r, i) => ({ id: r.id, boardKey: placedKeys[i], placed: true })),
            ...rekeyed.map((r) => ({ id: r.id, boardKey: r.boardKey, placed: false })),
          ].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
          await tx.execute(sql`
            SELECT id FROM documents
             WHERE id IN (${sql.join(writes.map((w) => sql`${w.id}::uuid`), sql`, `)})
               AND memex_id = ${memexId}::uuid
             ORDER BY id
               FOR NO KEY UPDATE
          `);
          const values = sql.join(
            writes.map((w) => sql`(${w.id}::uuid, ${w.boardKey}::text, ${w.placed}::boolean)`),
            sql`, `,
          );
          // Placed rows take the key and the four placement columns; re-keyed neighbours
          // (dec-4) take the key only.
          const written = (await tx.execute(sql`
            UPDATE documents AS d
               SET board_key         = v.board_key,
                   placed_by_user_id = CASE WHEN v.placed THEN ${actor.actorUserId}::uuid ELSE d.placed_by_user_id END,
                   placed_by_name    = CASE WHEN v.placed THEN ${actor.actorName}::text ELSE d.placed_by_name END,
                   placed_at         = CASE WHEN v.placed THEN now() ELSE d.placed_at END,
                   placed_channel    = CASE WHEN v.placed THEN ${actor.channel}::text ELSE d.placed_channel END
              FROM (VALUES ${values}) AS v(id, board_key, placed)
             WHERE d.id = v.id
               AND d.memex_id = ${memexId}::uuid
               AND d.doc_type = 'spec'
               AND (NOT v.placed OR d.archived_at IS NULL)
            RETURNING d.id, v.placed
          `)) as unknown as Array<{ id: string; placed: boolean }>;
          const landed = new Set(written.filter((w) => w.placed).map((w) => w.id));
          const missing = placed.find((r) => !landed.has(r.id));
          if (missing) {
            // A placed Spec left the Memex or was archived after the read: roll back.
            throw specNotFound(missing.handle);
          }

          return { placed: placed.map((r, i) => ({ handle: r.handle, boardKey: placedKeys[i] })) };
        }),
    ),
  );
}

