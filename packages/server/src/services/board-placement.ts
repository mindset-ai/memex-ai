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
// THE dec-4 EXCEPTION. Two cases have no key for the placed rows alone, and in both the
// window around the drop point is widened and the neighbours inside it re-keyed along
// with the placed Specs, as ONE ascending `keysBetween` sequence:
//   • a TIE — lo and hi share a key (concurrent placements into one gap compute equal
//     keys; dec-1 accepts that). The window widens across the tied run on the far side
//     of the drop point (in board order, i.e. id order within the tie) up to the first
//     key strictly greater than the tie, or the open bottom.
//   • a TOO-LONG GAP — `keysBetween` throws RangeError because a key would exceed 256
//     characters. The window widens one neighbour at a time on the far side, then (once
//     the far side reaches the open bottom) on the near side, until it succeeds.
// A window that would need more than 500 keys falls back to re-keying the whole board as
// consecutive appends, which always succeeds — so a placement is NEVER refused because
// of keys. Re-keyed neighbours change `board_key` only; their placed_* attribution is
// left as it was (nobody placed them).
//
// TENANCY (std-7, std-36). Every handle — placed and anchor — is resolved inside the
// named Memex only, under its RLS context (`runWithMemexId`), and every statement also
// filters on memex_id explicitly so the owner connection (which bypasses RLS) is scoped
// the same way. A handle that is not an existing, non-archived Spec there raises the
// same NotFoundError whether it is absent, archived, a non-Spec doc, or another
// Memex's: the message names only the handle the caller supplied.
//
// ATOMICITY. The read of the order and every write commit in one transaction. The
// placed rows' UPDATE re-asserts memex_id / doc_type / archived_at and must touch every
// placed Spec, or the whole placement rolls back as not-found (a Spec moved away or
// archived between the read and the write). Last write wins: no version check, and no
// lock on the board — a concurrent placement can at worst produce a tie, which the next
// placement into that gap separates.
//
// BUS (std-8). One `spec_placement / updated` event per call through mutate(), however
// many rows were written: Memex-scoped, no docId, `payload: { handles }`.
//
// COST (std-39). One indexed read of the Memex's Spec rows (id, handle, key, archived_at
// — bounded by that Memex's Spec count, served by documents_spec_board_key_idx's
// memex_id prefix) and at most two batched UPDATEs (placed rows; re-keyed neighbours),
// each a single statement over a VALUES list, whatever the group size.

import { and, eq, sql } from "drizzle-orm";
import { compareBoardOrder, keysBetween } from "@memex/shared";
import { db, runWithMemexId } from "../db/connection.js";
import { documents } from "../db/schema.js";
import { NotFoundError, ValidationError } from "../types/errors.js";
import { resolveActorColumns } from "./actor.js";
import { mutate, type Mutated, type RequestCtx } from "./mutate.js";

/** Where the placed Specs go: directly after or before one Spec, or the top of the board. */
export type PlacementTarget = { readonly after: string } | { readonly before: string } | { readonly top: true };

export interface PlacementResult {
  /** The placed Specs, in the order given, with the keys they now hold. */
  readonly placed: ReadonlyArray<{ readonly handle: string; readonly boardKey: string }>;
}

/** Most Specs one placement may carry — the key generator's group limit. */
const MAX_PLACED = 500;

interface BoardRow {
  readonly id: string;
  readonly handle: string;
  readonly boardKey: string;
  readonly archived: boolean;
}

interface KeyedRow {
  readonly id: string;
  readonly boardKey: string;
}

type Anchor = { readonly side: "after" | "before"; readonly handle: string } | { readonly side: "top" };

/** One message for every handle that does not resolve, so nothing about why leaks. */
function specNotFound(handle: string): NotFoundError {
  return new NotFoundError(`Spec ${handle} not found`);
}

function anchorOf(where: PlacementTarget): Anchor {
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

/**
 * Keys for `total` rows, the whole board, as consecutive appends from the empty
 * board's key. Never throws: appends step at fixed width, in chunks of the
 * generator's group limit. The last resort of the widening below.
 */
function wholeBoardKeys(total: number): string[] {
  const keys: string[] = [];
  let last: string | null = null;
  while (keys.length < total) {
    const chunk = keysBetween(last, null, Math.min(MAX_PLACED, total - keys.length));
    keys.push(...chunk);
    last = chunk[chunk.length - 1];
  }
  return keys;
}

/**
 * The keys for a drop at index `p` of `rest` (the board with the placed Specs lifted
 * out): `n` keys for the placed Specs, plus new keys for any neighbours the window had
 * to take in (dec-4). The window is (rest[a], rest[b]) exclusive — `a = -1` is the open
 * top, `b = rest.length` the open bottom — and starts as the gap at the drop point.
 */
function planKeys(
  rest: readonly BoardRow[],
  p: number,
  n: number,
): { placedKeys: string[]; rekeyed: KeyedRow[] } {
  let a = p - 1;
  let b = p;
  const keyAt = (i: number): string | null => (i < 0 || i >= rest.length ? null : rest[i].boardKey);

  for (;;) {
    const left = rest.slice(a + 1, p);
    const right = rest.slice(p, b);
    const total = left.length + n + right.length;
    const lo = keyAt(a);
    const hi = keyAt(b);

    let keys: string[] | null = null;
    if (a < 0 && b >= rest.length) {
      // The whole board is in the window: open at both ends, so this cannot fail.
      keys = total <= MAX_PLACED ? keysBetween(null, null, total) : wholeBoardKeys(total);
    } else if (total > MAX_PLACED) {
      // Widening only grows the window; go straight to the whole board.
      a = -1;
      b = rest.length;
      continue;
    } else if (lo === null || hi === null || lo < hi) {
      try {
        keys = keysBetween(lo, hi, total);
      } catch (err) {
        if (!(err instanceof RangeError)) throw err;
        keys = null; // too long a gap: widen below
      }
    }
    // lo === hi (a tie) leaves keys null: no key for the placed rows lands between.

    if (keys !== null) {
      const window = [...left, ...right];
      const neighbourKeys = [...keys.slice(0, left.length), ...keys.slice(left.length + n)];
      return {
        placedKeys: keys.slice(left.length, left.length + n),
        rekeyed: window
          .map((row, i) => ({ id: row.id, boardKey: neighbourKeys[i] }))
          .filter((row, i) => row.boardKey !== window[i].boardKey),
      };
    }
    // Widen by one neighbour: the far side (after the drop point) first, the near
    // side once the far side has reached the open bottom.
    if (b < rest.length) b += 1;
    else a -= 1;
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
          const { placedKeys, rekeyed } = planKeys(rest, dropIndex(rest, anchor, anchorId), placed.length);

          const placedValues = sql.join(
            placed.map((r, i) => sql`(${r.id}::uuid, ${placedKeys[i]}::text)`),
            sql`, `,
          );
          const written = (await tx.execute(sql`
            UPDATE documents AS d
               SET board_key         = v.board_key,
                   placed_by_user_id = ${actor.actorUserId}::uuid,
                   placed_by_name    = ${actor.actorName}::text,
                   placed_at         = now(),
                   placed_channel    = ${actor.channel}::text
              FROM (VALUES ${placedValues}) AS v(id, board_key)
             WHERE d.id = v.id
               AND d.memex_id = ${memexId}::uuid
               AND d.doc_type = 'spec'
               AND d.archived_at IS NULL
            RETURNING d.id
          `)) as unknown as Array<{ id: string }>;
          if (written.length !== placed.length) {
            // A placed Spec left the Memex or was archived after the read: roll back.
            const landed = new Set(written.map((w) => w.id));
            throw specNotFound(placed.find((r) => !landed.has(r.id))?.handle ?? placed[0].handle);
          }

          if (rekeyed.length > 0) {
            // dec-4: the neighbours taken into the window change key only.
            const rekeyValues = sql.join(
              rekeyed.map((r) => sql`(${r.id}::uuid, ${r.boardKey}::text)`),
              sql`, `,
            );
            await tx.execute(sql`
              UPDATE documents AS d
                 SET board_key = v.board_key
                FROM (VALUES ${rekeyValues}) AS v(id, board_key)
               WHERE d.id = v.id
                 AND d.memex_id = ${memexId}::uuid
                 AND d.doc_type = 'spec'
            `);
          }

          return { placed: placed.map((r, i) => ({ handle: r.handle, boardKey: placedKeys[i] })) };
        }),
    ),
  );
}

