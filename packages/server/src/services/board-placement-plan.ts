// spec-455 t-3 (dec-4) — the pure key plan behind a placement: given the board with
// the placed Specs lifted out and a drop point, which keys do the placed Specs take,
// and which neighbours (if any) must be re-keyed with them? No database, no clock —
// board-placement.ts reads the board, calls this, and writes what it returns.
//
// It is its own module so the widening policy can be property-tested through this
// interface (thousands of placements against a model board) — the policy is where the
// fault lives when a placement re-keys too much or lands in the wrong place.
//
// THE NORMAL CASE writes nothing but the placed Specs: `keysBetween(lo, hi, n)`, where
// lo / hi are the keys either side of the drop point.
//
// THE WINDOW. Otherwise the window (rest[a], rest[b]) — exclusive bounds, `a = -1` the
// open top, `b = rest.length` the open bottom — widens one neighbour at a time and
// every neighbour inside it is re-keyed together with the placed Specs as ONE ascending
// sequence, so order is kept and the placed Specs land exactly at the drop point:
//   • a TIE (lo and hi share a key — concurrent placements into one gap compute equal
//     keys, dec-1): widen on the FAR side of the drop point, across the tied run, to
//     the first key strictly greater (dec-4).
//   • a TOO-LONG GAP (`keysBetween` refuses a key over 256 characters): widen toward
//     the side whose boundary key is SHORTER. Long keys come from repeated drops at one
//     spot and cluster there; walking into the cluster re-keys rows only to leave the
//     new keys as long as the old ones, so the next drop fails again with a wider
//     window. Walking away from it reaches short keys, and a short boundary is what
//     makes room.
//   • HEADROOM: a widened window is accepted only if every key it assigns is at most
//     PLACEMENT_HEADROOM characters; otherwise it keeps widening. Accepting a window
//     whose keys are still near the cap just defers the next rewrite by a few drops;
//     requiring headroom makes each rewrite buy hundreds of drops. (The un-widened gap
//     needs no headroom: it writes only the placed Specs.)
//   • A window needing more than MAX_PLACED keys, or reaching both open ends, becomes
//     the WHOLE BOARD, re-keyed from scratch — always accepted, and it cannot fail.
// So no placement is ever refused because of keys. Measured with the reviewer's
// simulations (300-Spec board, 1,500–4,000 drops at one spot, singles and groups of 3):
// one or two rewrites per run, about one re-keyed row per drop on average.

import { keysBetween } from "@memex/shared";

/** Most keys one placement (or one generator call) may ask for. */
export const MAX_PLACED = 500;

/** Longest key a WIDENED window may assign; past it the window keeps widening. */
export const PLACEMENT_HEADROOM = 64;

export interface PlanRow {
  readonly id: string;
  readonly boardKey: string;
}

export interface KeyPlan {
  /** Keys for the placed Specs, in the order they were given, ascending. */
  readonly placedKeys: string[];
  /** Neighbours whose key changes, with their new key; empty in the normal case. */
  readonly rekeyed: PlanRow[];
}

/** Keys for `total` rows as consecutive appends from the empty board's key. Never throws. */
function wholeBoardKeys(total: number): string[] {
  if (total <= MAX_PLACED) return keysBetween(null, null, total);
  const keys: string[] = [];
  let last: string | null = null;
  while (keys.length < total) {
    const chunk = keysBetween(last, null, Math.min(MAX_PLACED, total - keys.length));
    keys.push(...chunk);
    last = chunk[chunk.length - 1];
  }
  return keys;
}

/** The keys for the window, or null when it has none worth taking. */
function windowKeys(lo: string | null, hi: string | null, total: number, widened: boolean): string[] | null {
  if (lo !== null && hi !== null && lo >= hi) return null; // a tie: no key lands between
  let keys: string[];
  try {
    keys = keysBetween(lo, hi, total);
  } catch (err) {
    if (err instanceof RangeError) return null; // too long a gap
    throw err;
  }
  if (widened && keys.some((k) => k.length > PLACEMENT_HEADROOM)) return null;
  return keys;
}

/**
 * Plan a drop of `n` Specs at index `p` of `rest` — the board in board order
 * (`board_key, id`) with the placed Specs lifted out; the placed Specs go between
 * rest[p-1] and rest[p]. Returns their keys and any neighbours re-keyed to make room.
 */
export function planPlacement(rest: readonly PlanRow[], p: number, n: number): KeyPlan {
  if (!Number.isInteger(n) || n < 1 || n > MAX_PLACED) {
    throw new RangeError(`A placement needs 1..${MAX_PLACED} keys, got ${n}`);
  }
  if (!Number.isInteger(p) || p < 0 || p > rest.length) {
    throw new RangeError(`Drop index ${p} is outside the board (0..${rest.length})`);
  }
  const keyAt = (i: number): string | null => (i < 0 || i >= rest.length ? null : rest[i].boardKey);
  let a = p - 1;
  let b = p;

  for (;;) {
    const left = rest.slice(a + 1, p);
    const right = rest.slice(p, b);
    const total = left.length + n + right.length;
    const whole = a < 0 && b >= rest.length;
    if (!whole && total > MAX_PLACED) {
      // Widening only grows the window; go straight to the whole board.
      a = -1;
      b = rest.length;
      continue;
    }
    const lo = keyAt(a);
    const hi = keyAt(b);
    const keys = whole ? wholeBoardKeys(total) : windowKeys(lo, hi, total, a !== p - 1 || b !== p);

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

    // Widen by one neighbour. An open end cannot widen, so the other side does.
    if (b >= rest.length) a -= 1;
    else if (a < 0) b += 1;
    else if (lo === hi) b += 1; // a tie: across the tied run on the far side (dec-4)
    else if ((hi as string).length <= (lo as string).length) b += 1; // toward the shorter key
    else a -= 1;
  }
}
