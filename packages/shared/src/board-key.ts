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
// OPEN ENDS WORK AT FIXED WIDTH. Appending after the last key and prepending
// before the first are the board's commonest moves (every new Spec appends; a hot
// fix goes to the top), so they must not grow keys. An open-ended step works on a
// PREFIX of the key, read as a fixed-width base-62 number — padding a short key
// with `0` digits does not change its value. The prefix runs up to and including
// the first digit that is not at the edge being stepped away from (not `z` for an
// append, not `0` for a prepend), and is never narrower than 5:
//   • append (`keyBetween(k, null)`): prefix + 1, with carry. A result ending in
//     `0` (only after a carry) takes `1` as its last digit instead. It differs
//     from k inside the prefix with a larger digit, so it sorts after k. Only a
//     key that is all `z` (width ≥ 5) has no larger prefix; it extends to k + `1`.
//   • prepend (`keyBetween(null, k)`): prefix − 1, with borrow. A result ending
//     in `0` steps down once more (it would otherwise strip to a PREFIX of k, like
//     `V` for `V0001`). Only a prefix at the floor of its width, `0…01`, has no
//     smaller value; it extends to that many zeros + `z`.
// So consecutive appends or prepends stay at 5 characters: 31 × 62^4 appends from
// a mid-space key before the prefix runs out (measured: 100,000 of either from a
// seed, or from an empty board, stay exactly 5 characters), and a step away from a
// long neighbour — a 251-character key the gap rules grew — comes back to 5
// instead of inheriting its width. A group at an open end is the run of
// consecutive appends or prepends.
//
// LENGTH. Inside a gap the key is the midpoint, so random placements stay
// logarithmically short; the worst case for ANY scheme that never renumbers —
// every placement at the same spot of one gap — grows by about one character
// per 5–6 placements (55–65 characters after 300). A key is at most 256
// characters, in and out: a longer input is refused, and so is a gap that
// would need a longer result (re-key a neighbour instead). Every walk over a
// key is one pass, so the cap also bounds the work.
//
// SEED FORMAT. `boardSeedKey(i)` is the key a migration gives the i-th existing
// Spec: the number 31 × 62³ + i as four fixed-width base-62 digits, then the
// digit `V` — so seeds start at `V000V`, in the MIDDLE of the space, leaving as
// much room above the first seed as below the last. Equivalently the 5-digit
// number `(31 × 62³ + i) × 62 + 31`: evenly spaced 62 apart, with `V` (31) as the
// last digit so no seed ends in `0`. It holds `0 ≤ i < 31 × 62³` (7,388,168
// Specs per board). In plain SQL, from `n = row_number() OVER (…)`, with
// A = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz' and
// m = n + 7388168:
//
//   substr(A, (m / 238328)::int % 62 + 1, 1) || substr(A, (m / 3844)::int % 62 + 1, 1) ||
//   substr(A, (m / 62)::int % 62 + 1, 1)     || substr(A, (m % 62)::int + 1, 1)        || 'V'
//
// (integer division throughout; `row_number()` is bigint, and its division
// truncates). For n ≥ 31 × 62³ this SQL wraps SILENTLY — the top digit rolls
// over and the order breaks — where `boardSeedKey` throws, so a migration must
// guard n itself. Between two adjacent seeds there is always a key of at most
// five characters, and keys exist before the first seed and after the last.

const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE = DIGITS.length;
const LARGEST = BASE - 1;
/** The open top of a gap: one past the largest digit, so `[BASE]` is the fraction 1. */
const TOP = BASE;
/** The digit `V`: the seed tail, the empty board's key, the seeds' top digit. */
const MIDDLE = 31;
/** The narrowest width an open-ended append or prepend steps at. */
const OPEN_WIDTH = 5;
const SEED_WIDTH = 4;
/** Seeds start at `V000`: 31 × 62³, the middle of the 4-digit space. */
const SEED_OFFSET = MIDDLE * BASE ** (SEED_WIDTH - 1);
const SEED_LIMIT = BASE ** SEED_WIDTH - SEED_OFFSET;
const SEED_TAIL = "V";
const KEY_GRAMMAR = /^[0-9A-Za-z]*[1-9A-Za-z]$/;
/** Longest key accepted or returned — bounds every walk over a key's digits. */
const MAX_KEY_LENGTH = 256;
/** Most keys one group placement may ask for. */
const MAX_GROUP = 500;

type Digits = readonly number[];
/** An append (open top), a prepend (open bottom), or a gap with both ends known. */
type Gap =
  | { readonly kind: "append"; readonly lo: Digits }
  | { readonly kind: "prepend"; readonly hi: Digits }
  | { readonly kind: "mid"; readonly lo: Digits; readonly hi: Digits };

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

/** Refuse a result past the cap rather than return a key the module would refuse. */
function capped(out: number[]): number[] {
  if (out.length > MAX_KEY_LENGTH) {
    throw new RangeError(
      `Board key too long: the gap needs ${out.length} characters (at most ${MAX_KEY_LENGTH}); re-key a neighbour`,
    );
  }
  return out;
}

/** `k` read at width max(length, OPEN_WIDTH): padding with 0 digits keeps its value. */
function atOpenWidth(k: Digits): number[] {
  return [...k, ...new Array<number>(Math.max(0, OPEN_WIDTH - k.length)).fill(0)];
}

/**
 * A shortest digit string strictly between `lo` and `hi` that is not a prefix
 * of `hi`, at the midpoint of the digit where they part; it never ends in 0.
 * `lo` is a key's digits (or empty, meaning 0); `hi` is a key's digits, or ends
 * in TOP (the open top of the gap). Requires lo < hi as fractions. One pass over
 * the digits: O(length).
 */
function between(lo: Digits, hi: Digits): number[] {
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
  out.push(Math.floor((l + h) / 2));
  return capped(out);
}

/**
 * The prefix of `k` (read at open width) that an open-ended step works on: up to
 * and including the first digit that is not `edge`, and never narrower than 5.
 * Null when every digit is `edge`. Stepping only this prefix is what lets a long
 * neighbour's key come back to five characters instead of passing its width on.
 */
function stepPrefix(k: Digits, edge: number): number[] | null {
  const padded = atOpenWidth(k);
  const first = padded.findIndex((d) => d !== edge);
  return first < 0 ? null : padded.slice(0, Math.max(OPEN_WIDTH, first + 1));
}

/**
 * The key one unit above `k`'s step prefix (see `stepPrefix`), with carry; a
 * result ending in 0 takes 1 instead. It differs from `k` inside the prefix with
 * a larger digit, so it sorts after `k`. Only an all-`z` key (width ≥ 5) has no
 * larger prefix; it extends to `k + 1`. See OPEN ENDS in the module comment.
 */
function after(k: Digits): number[] {
  const out = stepPrefix(k, LARGEST);
  if (out === null) return capped([...k, 1]);
  // The carry stops at the prefix's first non-`z` digit at the latest.
  let i = out.length - 1;
  while (out[i] === LARGEST) i--;
  out[i] += 1;
  out.fill(0, i + 1);
  if (out[out.length - 1] === 0) out[out.length - 1] = 1;
  return capped(out);
}

/** One unit below `digits` at their own width, with borrow; null below zero. */
function decrement(digits: Digits): number[] | null {
  const out = [...digits];
  let i = out.length - 1;
  while (i >= 0 && out[i] === 0) i--;
  if (i < 0) return null;
  out[i] -= 1;
  out.fill(LARGEST, i + 1);
  return out;
}

/**
 * The key one unit below `k`'s step prefix (see `stepPrefix`), with borrow; a
 * result ending in 0 steps down once more, so it is never a prefix of `k`. Only
 * a prefix at the floor of its width (`0…01`) extends, to that many zeros + `z`.
 * See OPEN ENDS.
 */
function before(k: Digits): number[] {
  // A valid key ends in a non-zero digit, so it always has a step prefix.
  const prefix = stepPrefix(k, 0) as number[];
  let out = decrement(prefix);
  if (out !== null && out[prefix.length - 1] === 0) out = decrement(out);
  if (out === null || out.every((d) => d === 0)) {
    return capped([...new Array<number>(prefix.length).fill(0), LARGEST]);
  }
  return out;
}

/**
 * One unit below `digits` at their own width, stepping twice when the first step
 * leaves a trailing 0 (which would strip to a prefix of the input). Null below the
 * smallest key of that width. A non-null result ends in a non-zero digit.
 */
function stepDown(digits: Digits): number[] | null {
  const once = decrement(digits);
  return once !== null && once[once.length - 1] === 0 ? decrement(once) : once;
}

/** `k` read at exactly `width` digits: truncated, or padded with 0 (which keeps its value). */
function atWidth(k: Digits, width: number): number[] {
  return k.length >= width ? k.slice(0, width) : [...k, ...new Array<number>(width - k.length).fill(0)];
}

/** Turn the public (a, b) pair into a validated gap. */
function gapOf(a: string | null, b: string | null): Gap {
  if (a === null && b === null) return { kind: "mid", lo: [], hi: [TOP] };
  if (b === null) return { kind: "append", lo: toDigits(a as string) };
  if (a === null) return { kind: "prepend", hi: toDigits(b) };
  const lo = toDigits(a);
  const hi = toDigits(b);
  if (a === b) return { kind: "mid", lo, hi: [...lo, TOP] };
  if (a > b) throw new RangeError(`Board keys out of order: ${JSON.stringify(a)} > ${JSON.stringify(b)}`);
  return { kind: "mid", lo, hi };
}

function keyIn(gap: Gap): Digits {
  if (gap.kind === "append") return after(gap.lo);
  if (gap.kind === "prepend") return before(gap.hi);
  return between(gap.lo, gap.hi);
}

/** Bisect a gap into `n` keys, appended to `out` in ascending order. */
function bisectInto(lo: Digits, hi: Digits, n: number, out: Digits[]): void {
  if (n === 0) return;
  const half = Math.floor(n / 2);
  const mid = between(lo, hi);
  bisectInto(lo, mid, half, out);
  out.push(mid);
  bisectInto(mid, hi, n - half - 1, out);
}

function keysIn(gap: Gap, n: number): Digits[] {
  const keys: Digits[] = [];
  if (gap.kind === "append") {
    // Consecutive appends: each key one unit past the previous one.
    for (let prev = gap.lo; keys.length < n; ) keys.push((prev = after(prev)));
    return keys;
  }
  if (gap.kind === "prepend") {
    // Consecutive prepends: each key one unit below the next one.
    for (let next = gap.hi; keys.length < n; ) keys.push((next = before(next)));
    return keys.reverse();
  }
  // Inside a gap: bisect, so the group shares the gap evenly.
  bisectInto(gap.lo, gap.hi, n, keys);
  return keys;
}

/**
 * A key strictly between `a` and `b` — `null` means open-ended: `a = null` is
 * before the first key, `b = null` after the last (both stepped at fixed width,
 * see OPEN ENDS). `a === b` is a placement between rows tied on that key: it
 * returns `a + "V"`, but callers should pass distinct neighbours (see the module
 * comment). Throws RangeError for a malformed key, a key over 256 characters,
 * a > b, or a gap whose key would exceed 256 characters.
 */
export function keyBetween(a: string | null, b: string | null): string {
  return toKey(keyIn(gapOf(a, b)));
}

/**
 * A key strictly between `lo` and `hi` that LEANS TOWARD `hi`: the largest key of
 * width w below `hi`, for the narrowest w ≥ 5 at which that key is still above `lo`
 * (`lo = null`: any key). It is `hi` read at width w (truncated, or padded with 0)
 * stepped down one unit — twice when that leaves a trailing 0 — so it is never a
 * prefix of `hi` and never ends in 0. This is the rule for a new Spec at the top of
 * its column: repeated tops of one column (each new key the next `hi`, `lo` fixed)
 * stay at one width for about 61 steps before the width grows by one, where
 * bisecting the gap would add a character every 5–6 steps. It does NOT bound growth
 * when `lo` moves up too — a new Spec advanced out of the column becomes the next
 * `lo`, leaving no room, and each such cycle adds a character — so the database
 * trigger that uses it compacts a Memex's keys once a key passes 64 characters
 * (0165, board_key_compact). Bounded: w never passes max(|lo|, |hi|) + 1, where such
 * a key always exists. The search starts past the digits `lo` (read with 0 padding;
 * null is all 0) shares with `hi`: at any width inside that shared run the step lands
 * below `lo`, so skipping it changes no answer. The walk is at most
 * max(|lo|, |hi|) + 1 − 5 widths, each a constant number of passes over at most 257
 * digits; for the keys a board holds it is usually one or two. Throws RangeError for a malformed
 * or over-long key, `lo >= hi` (no key lies below `hi` and above `lo`), or a result
 * over 256 characters.
 */
export function keyBelow(lo: string | null, hi: string): string {
  const floor = lo === null ? [] : toDigits(lo);
  const top = toDigits(hi);
  if (lo !== null && lo >= hi) {
    throw new RangeError(`Board keys out of order: ${JSON.stringify(lo)} >= ${JSON.stringify(hi)}`);
  }
  let shared = 0;
  while ((floor[shared] ?? 0) === top[shared]) shared++;
  for (let width = Math.max(OPEN_WIDTH, shared + 1); ; width++) {
    const out = stepDown(atWidth(top, width));
    if (out !== null && (lo === null || toKey(out) > lo)) return toKey(capped(out));
  }
}

/**
 * `n` strictly ascending keys, all in the one gap `keyBetween(a, b)` would use —
 * for placing a group together. At an open end they are consecutive appends or
 * prepends. Throws RangeError as `keyBetween` does, and for an `n` that is not
 * an integer in [0, 500].
 */
export function keysBetween(a: string | null, b: string | null, n: number): string[] {
  if (!Number.isInteger(n) || n < 0 || n > MAX_GROUP) {
    throw new RangeError(`Key count must be an integer in [0, ${MAX_GROUP}], got ${n}`);
  }
  return keysIn(gapOf(a, b), n).map(toKey);
}

/**
 * The seed key for the i-th Spec on a board: 31 × 62³ + i as four fixed-width
 * base-62 digits, then `V` — seeds start mid-space at `V000V`. A migration
 * generates the same string in plain SQL (see the module comment), so the two
 * can be asserted equal.
 */
export function boardSeedKey(i: number): string {
  if (!Number.isInteger(i) || i < 0 || i >= SEED_LIMIT) {
    throw new RangeError(`Seed index must be an integer in [0, ${SEED_LIMIT}), got ${i}`);
  }
  const n = SEED_OFFSET + i;
  const digits = Array.from({ length: SEED_WIDTH }, (_, p) => Math.floor(n / BASE ** (SEED_WIDTH - 1 - p)) % BASE);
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
