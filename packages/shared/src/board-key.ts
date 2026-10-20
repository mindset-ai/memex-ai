// spec-455 — the board key: one manual order for every Spec on a Memex's board.
//
// Each Spec carries a fractional string key; the board order is the keys sorted,
// ties broken by id. Placing a Spec writes ONLY its own key, chosen strictly
// between its new neighbours, so nothing is ever renumbered. Pure: no DB, no
// clock, no dependency — the migration seed, the server placement write and the
// board UI all compute keys the same way by importing this module.
//
// KEY GRAMMAR. A key is a non-empty string over the 62 base-62 digits
// `0-9A-Za-z`, read as the fraction 0.d1d2d3… , and it never ends in the zero
// digit `0`. Every key this module returns obeys that grammar, and every key it
// accepts must: a trailing `0` would put a key directly after its own prefix with
// no key between them (`A` < ? < `A0` has no answer), closing the gap for good.
//
// BYTE ORDER. The digits are listed in ASCII order, so comparing two keys as
// bytes is comparing their fractions. That is the order Postgres applies under
// `COLLATE "C"`, and the order JS `<` applies (UTF-16 code units equal bytes for
// ASCII). Never sort keys with `localeCompare` or a linguistic collation: those
// put `a` before `Z`, which byte order does not.
//
// TIES. Concurrent placements into one gap may compute IDENTICAL keys, and that
// is accepted — there is deliberately no unique index, because a uniqueness
// conflict would refuse a user's drag. The order stays total because ties break
// on id (`compareBoardOrder`; in SQL `ORDER BY board_key COLLATE "C", id`).
//
// NO PREFIXES. A key returned for the gap (a, b) is never a prefix of `b`, so
// every key that EXTENDS it still sorts before `b`.
//
// EQUAL NEIGHBOURS. Callers should pass DISTINCT neighbours. A drop between two
// rows tied on a key is not resolved here: the placement service separates the
// tie itself (it re-keys the tied neighbour), so the drop lands exactly where it
// was dropped. `keyBetween(k, k)` is still defined, so it never throws on a tie:
// it resolves the gap of keys that extend `k` like any other gap — its midpoint,
// `k + "V"` — which is deterministic and sorts after `k`. By NO PREFIXES it also
// sorts before the upper neighbour of the gap `k` was computed in, but it can
// pass a key placed later directly after `k`, which is why it is not the tool
// for separating a tie.
//
// LENGTH. Keys stay short under realistic use. Appending after the last key or
// prepending before the first steps by one digit, so a key grows by about one
// character per 61 such placements. Inside a gap the key is the midpoint, so
// random placements stay logarithmically short; the worst case for ANY scheme
// that never renumbers — every placement at the same spot of one gap — grows by
// about one character per 5–6 placements (55–65 characters after 300).
// A key is at most 256 characters, in and out: a longer input is refused, and
// so is a gap that would need a longer result (re-key a neighbour instead).
// Every walk over a key is one pass, so the cap also bounds the work.
//
// SEED FORMAT. `boardSeedKey(i)` is the key a migration gives the i-th existing
// Spec: four fixed-width base-62 digits of `i`, then the digit `V`. Equivalently,
// the 5-digit base-62 number `i × 62 + 31` — evenly spaced 62 apart, with `V`
// (31) as the last digit so no seed ends in `0`. It holds `0 ≤ i < 62^4`
// (14,776,336 Specs per board). In plain SQL, from `n = row_number() OVER (…)`,
// with A = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz':
//
//   substr(A, (n / 238328)::int % 62 + 1, 1) || substr(A, (n / 3844)::int % 62 + 1, 1) ||
//   substr(A, (n / 62)::int % 62 + 1, 1)     || substr(A, (n % 62)::int + 1, 1)        || 'V'
//
// (integer division throughout; `row_number()` is bigint, and its division
// truncates). For n ≥ 62^4 this SQL wraps SILENTLY — the top digit rolls over
// and the order breaks — where `boardSeedKey` throws, so a migration must guard
// n itself. Between two adjacent seeds there is always a key of at most five
// characters, and keys exist before the first seed and after the last.

const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE = DIGITS.length;
/** The open top of a gap: one past the largest digit, so `[BASE]` is the fraction 1. */
const TOP = BASE;
const SEED_WIDTH = 4;
const SEED_LIMIT = BASE ** SEED_WIDTH;
const SEED_TAIL = "V";
const KEY_GRAMMAR = /^[0-9A-Za-z]*[1-9A-Za-z]$/;
/** Longest key accepted or returned — bounds every walk over a key's digits. */
const MAX_KEY_LENGTH = 256;
/** Most keys one group placement may ask for. */
const MAX_GROUP = 500;

type Digits = readonly number[];
/** Where to put a key when a gap allows several of the shortest length. */
type Lean = "low" | "mid" | "high";
interface Gap {
  readonly lo: Digits;
  readonly hi: Digits;
  readonly lean: Lean;
}

function toDigits(key: string): Digits {
  if (typeof key === "string" && key.length > MAX_KEY_LENGTH) {
    throw new RangeError(`Board key too long: ${key.length} characters (at most ${MAX_KEY_LENGTH})`);
  }
  if (typeof key !== "string" || !KEY_GRAMMAR.test(key)) {
    throw new RangeError(
      `Not a board key: ${JSON.stringify(key)} (expected base-62 digits 0-9A-Za-z, not ending in "0")`,
    );
  }
  return Array.from(key, (ch) => DIGITS.indexOf(ch));
}

function toKey(digits: Digits): string {
  return digits.map((d) => DIGITS[d]).join("");
}

/**
 * A shortest digit string strictly between `lo` and `hi` that is not a prefix
 * of `hi`, placed per `lean`; it never ends in 0. `lo` is a key's digits (or
 * empty, meaning 0); `hi` is a key's digits, or ends in TOP (the open top of the
 * gap). Requires lo < hi as fractions. One pass over the digits: O(length).
 */
function between(lo: Digits, hi: Digits, lean: Lean): number[] {
  const out: number[] = [];
  let i = 0;
  // The shared prefix.
  while ((lo[i] ?? 0) === (hi[i] ?? 0)) out.push(hi[i++]);
  let l = lo[i] ?? 0;
  let h = hi[i];
  // Adjacent digits: descend under `lo`'s digit, into the sub-gap below `prefix + h`,
  // whose top is open. (`prefix + h` itself would fit when `hi` continues past it,
  // but a prefix of `hi` is what the NO PREFIXES guarantee forbids.)
  while (h - l < 2) {
    out.push(l);
    l = lo[++i] ?? 0;
    h = TOP;
  }
  out.push(lean === "low" ? l + 1 : lean === "high" ? h - 1 : Math.floor((l + h) / 2));
  if (out.length > MAX_KEY_LENGTH) {
    throw new RangeError(
      `Board key too long: the gap needs ${out.length} characters (at most ${MAX_KEY_LENGTH}); re-key a neighbour`,
    );
  }
  return out;
}

/** Turn the public (a, b) pair into a validated gap. */
function gapOf(a: string | null, b: string | null): Gap {
  const lo = a === null ? [] : toDigits(a);
  if (b === null) return { lo, hi: [TOP], lean: a === null ? "mid" : "low" };
  const hi = toDigits(b);
  if (a === null) return { lo, hi, lean: "high" };
  if (a === b) return { lo, hi: [...lo, TOP], lean: "mid" };
  if (a > b) throw new RangeError(`Board keys out of order: ${JSON.stringify(a)} > ${JSON.stringify(b)}`);
  return { lo, hi, lean: "mid" };
}

/** Bisect a gap into `n` keys, appended to `out` in ascending order. */
function bisectInto(lo: Digits, hi: Digits, n: number, out: Digits[]): void {
  if (n === 0) return;
  const half = Math.floor(n / 2);
  const mid = between(lo, hi, "mid");
  bisectInto(lo, mid, half, out);
  out.push(mid);
  bisectInto(mid, hi, n - half - 1, out);
}

function keysIn({ lo, hi, lean }: Gap, n: number): Digits[] {
  const keys: Digits[] = [];
  if (lean === "low") {
    // Append: each key steps just past the previous one.
    for (let prev = lo; keys.length < n; ) keys.push((prev = between(prev, hi, "low")));
    return keys;
  }
  if (lean === "high") {
    // Prepend: each key steps just below the next one.
    for (let next = hi; keys.length < n; ) keys.push((next = between(lo, next, "high")));
    return keys.reverse();
  }
  // Inside a gap: bisect, so the group shares the gap evenly.
  bisectInto(lo, hi, n, keys);
  return keys;
}

/**
 * A key strictly between `a` and `b` — `null` means open-ended: `a = null` is
 * before the first key, `b = null` after the last. `a === b` is a placement
 * between rows tied on that key: it returns `a + "V"`, but callers should pass
 * distinct neighbours (see the module comment). Throws RangeError for a
 * malformed key, a key over 256 characters, a > b, or a gap whose key would
 * exceed 256 characters.
 */
export function keyBetween(a: string | null, b: string | null): string {
  const { lo, hi, lean } = gapOf(a, b);
  return toKey(between(lo, hi, lean));
}

/**
 * `n` strictly ascending keys, all in the one gap `keyBetween(a, b)` would use —
 * for placing a group together. Throws RangeError as `keyBetween` does, and for
 * an `n` that is not an integer in [0, 500].
 */
export function keysBetween(a: string | null, b: string | null, n: number): string[] {
  if (!Number.isInteger(n) || n < 0 || n > MAX_GROUP) {
    throw new RangeError(`Key count must be an integer in [0, ${MAX_GROUP}], got ${n}`);
  }
  return keysIn(gapOf(a, b), n).map(toKey);
}

/**
 * The seed key for the i-th Spec on a board: `i` as four fixed-width base-62
 * digits, then `V`. A migration generates the same string in plain SQL (see the
 * module comment), so the two can be asserted equal.
 */
export function boardSeedKey(i: number): string {
  if (!Number.isInteger(i) || i < 0 || i >= SEED_LIMIT) {
    throw new RangeError(`Seed index must be an integer in [0, ${SEED_LIMIT}), got ${i}`);
  }
  const digits = Array.from({ length: SEED_WIDTH }, (_, p) => Math.floor(i / BASE ** (SEED_WIDTH - 1 - p)) % BASE);
  return toKey(digits) + SEED_TAIL;
}

const byBytes = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0);

/**
 * The board order: by key, then by id, both compared as bytes — the order
 * `ORDER BY board_key COLLATE "C", id` gives in Postgres (a uuid sorts by its
 * bytes, which is its lowercase canonical text compared as bytes). Total: it
 * returns 0 only for the same key and the same id.
 */
export function compareBoardOrder(
  x: { readonly boardKey: string; readonly id: string },
  y: { readonly boardKey: string; readonly id: string },
): number {
  return byBytes(x.boardKey, y.boardKey) || byBytes(x.id, y.id);
}
