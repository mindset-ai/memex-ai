// spec-455 t-1 — the board-key generator, tested through its public interface.
//
// ac-13: a key exists before the first, after the last and between any two
// distinct keys, and a placement writes only its own key (nothing renumbered).
// ac-14: the order is total — key, then id — and a placement between two
// neighbours that share a key still yields a usable key.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { boardSeedKey, compareBoardOrder, keyBetween, keysBetween } from './board-key.js';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-455/acs/ac-${n}`;

/** The order Postgres applies under `COLLATE "C"`: UTF-16 code units, which for ASCII are bytes. */
const byteSorted = (keys: readonly string[]) => [...keys].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));

/** One assertion per list (not per pair), so the property runs stay fast under a loaded suite. */
const expectStrictlyAscending = (keys: readonly string[]) => {
  const breaks = keys.flatMap((k, i) => (i > 0 && !(keys[i - 1] < k) ? [`${keys[i - 1]} !< ${k}`] : []));
  expect(breaks).toEqual([]);
};

/** Every key is base-62 and never ends in the zero digit — asserted once per list. */
const expectKeyGrammar = (keys: readonly string[]) => {
  expect(keys.filter((k) => !/^[0-9A-Za-z]*[1-9A-Za-z]$/.test(k))).toEqual([]);
};

/** A deterministic PRNG, so a failing property run reproduces exactly. */
const prng = (seed: number) => {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** Place a new key at `index` (0..order.length) of an ordered list, as a drag would. */
const placeAt = (order: readonly string[], index: number) => {
  const key = keyBetween(order[index - 1] ?? null, order[index] ?? null);
  return [...order.slice(0, index), key, ...order.slice(index)];
};

describe('spec-455 t-1 — keys exist in every gap (ac-13)', () => {
  it('produces a first key on an empty board, and keys before the first and after the last', () => {
    tagAc(AC(13));
    const only = keyBetween(null, null);
    const before = keyBetween(null, only);
    const after = keyBetween(only, null);
    expect(before < only).toBe(true);
    expect(only < after).toBe(true);
  });

  it('produces a key strictly between any two distinct keys, including adjacent and prefix-related ones', () => {
    tagAc(AC(13));
    const pairs: Array<[string, string]> = [
      ['1', '2'],
      ['1', '3'],
      ['V', 'W'],
      ['y', 'z'],
      ['z', 'zz'],
      ['01', '1'],
      ['0001V', '0002V'],
      ['0001V', '0001W'],
      ['0001V', '0001VV'],
      ['A', 'A1'],
      ['A01', 'A1'],
      ['9', 'A'],
      ['Z', 'a'],
    ];
    const outputs = pairs.map(([a, b]) => {
      const k = keyBetween(a, b);
      expect(a < k && k < b, `${a} < ${k} < ${b}`).toBe(true);
      // No prefixes: every key extending k still sorts before b.
      expect(b.startsWith(k), `${b} starts with ${k}`).toBe(false);
      return k;
    });
    expectKeyGrammar(outputs);
  });

  it('never produces a key that ends in the zero digit, so every gap stays open', () => {
    tagAc(AC(13));
    // A key ending in '0' would sit directly after its own prefix with no room between
    // ("A" < ? < "A0" has no answer). Exercising many placements must never emit one.
    const rand = prng(7);
    let order: string[] = [];
    for (let i = 0; i < 400; i++) order = placeAt(order, Math.floor(rand() * (order.length + 1)));
    expect(order.filter((k) => k.endsWith('0'))).toEqual([]);
  });

  it('keeps random placement sequences strictly ordered, writing only the placed key', () => {
    tagAc(AC(13));
    // Nothing is renumbered by construction: keyBetween sees only the two neighbours
    // and returns one key, so a placement can write nothing but the placed row. What
    // must hold is that this one key always fits — checked after every placement.
    for (const seed of [1, 2, 3, 42, 455]) {
      const rand = prng(seed);
      let order: string[] = [];
      const misplaced: string[] = [];
      for (let i = 0; i < 300; i++) {
        const index = Math.floor(rand() * (order.length + 1));
        order = placeAt(order, index);
        const [prev, key, next] = [order[index - 1], order[index], order[index + 1]];
        if ((prev !== undefined && !(prev < key)) || (next !== undefined && !(key < next))) {
          misplaced.push(`${prev} < ${key} < ${next}`);
        }
      }
      expect(misplaced).toEqual([]);
      expectStrictlyAscending(order);
      // Keys sorted by bytes reproduce the placement order exactly.
      expect(byteSorted(order)).toEqual(order);
    }
  });

  it('gives n strictly ascending keys inside one gap for a group placement', () => {
    tagAc(AC(13));
    const cases: Array<[string | null, string | null]> = [
      [null, null],
      [null, '0001V'],
      ['0001V', null],
      ['0001V', '0002V'],
      ['y', 'z'],
    ];
    for (const [a, b] of cases) {
      for (const n of [0, 1, 2, 5, 37]) {
        const keys = keysBetween(a, b, n);
        expect(keys).toHaveLength(n);
        expectKeyGrammar(keys);
        expectStrictlyAscending([...(a === null ? [] : [a]), ...keys, ...(b === null ? [] : [b])]);
      }
    }
  });

  it('refuses inputs that cannot be ordered: a > b, malformed keys, a bad count', () => {
    tagAc(AC(13));
    // Each refusal is matched by its message, so a RangeError from somewhere else
    // (a stack overflow is one too) cannot pass for the guard.
    expect(() => keyBetween('2', '1')).toThrow(/out of order/);
    expect(() => keyBetween('', null)).toThrow(/Not a board key/);
    expect(() => keyBetween('A0', null)).toThrow(/Not a board key/);
    expect(() => keyBetween('a-b', null)).toThrow(/Not a board key/);
    expect(() => keysBetween(null, null, -1)).toThrow(/Key count/);
    expect(() => keysBetween(null, null, 1.5)).toThrow(/Key count/);
    expect(() => keysBetween(null, null, 501)).toThrow(/Key count/);
  });

  it('refuses a key longer than 256 characters, on either side, without walking it', () => {
    tagAc(AC(13));
    const long = 'z'.repeat(257);
    expect(() => keyBetween(long, null)).toThrow(/too long/);
    expect(() => keyBetween(null, long)).toThrow(/too long/);
    expect(() => keyBetween('z'.repeat(100_000), null)).toThrow(/too long/);
    expect(() => keysBetween(null, 'z'.repeat(8000), 3)).toThrow(/too long/);
  });

  it('never returns a key it would refuse: a result past 256 characters is refused instead', () => {
    tagAc(AC(13));
    // The only key before this one is 257 characters long.
    expect(() => keyBetween(null, `${'0'.repeat(255)}1`)).toThrow(/too long/);
    expect(() => keyBetween('V'.repeat(256), 'V'.repeat(256))).toThrow(/too long/);
  });

  it('works fast on keys at the 256-character limit', () => {
    tagAc(AC(13));
    const a = 'V'.repeat(256);
    const started = performance.now();
    const keys = Array.from({ length: 2000 }, () => keyBetween(a, 'W'));
    expect(performance.now() - started).toBeLessThan(2000);
    expect(keys[0] > a && keys[0] < 'W').toBe(true);
    expect(keyBetween(null, a) < a).toBe(true);
  });

  it('places a group of up to 500 at an open end quickly', () => {
    tagAc(AC(13));
    const started = performance.now();
    const after = keysBetween('0001V', null, 500);
    const before = keysBetween(null, '0001V', 500);
    expect(performance.now() - started).toBeLessThan(2000);
    expectKeyGrammar([...after, ...before]);
    expectStrictlyAscending(['0001V', ...after]);
    expectStrictlyAscending([...before, '0001V']);
  });
});

describe('spec-455 t-1 — seeded keys (ac-13)', () => {
  it('is fixed width, base-62, ends in V, and ascends with the index', () => {
    tagAc(AC(13));
    expect(boardSeedKey(1)).toBe('0001V');
    expect(boardSeedKey(61)).toBe('000zV');
    expect(boardSeedKey(62)).toBe('0010V');
    expect(boardSeedKey(3844)).toBe('0100V');
    expect(boardSeedKey(62 ** 4 - 1)).toBe('zzzzV');
    const seeds = Array.from({ length: 2000 }, (_, i) => boardSeedKey(i + 1));
    for (const s of seeds) expect(s).toMatch(/^[0-9A-Za-z]{4}V$/);
    expectStrictlyAscending(seeds);
  });

  it('refuses an index the fixed width cannot hold', () => {
    tagAc(AC(13));
    expect(() => boardSeedKey(-1)).toThrow(/Seed index/);
    expect(() => boardSeedKey(62 ** 4)).toThrow(/Seed index/);
    expect(() => boardSeedKey(2.5)).toThrow(/Seed index/);
  });

  it('inserts between any two adjacent seeds, before the first and after the last', () => {
    tagAc(AC(13));
    const seeds = Array.from({ length: 200 }, (_, i) => boardSeedKey(i + 1));
    for (let i = 1; i < seeds.length; i++) {
      const k = keyBetween(seeds[i - 1], seeds[i]);
      expect(seeds[i - 1] < k && k < seeds[i]).toBe(true);
      expect(k.length).toBeLessThanOrEqual(5);
    }
    expect(keyBetween(null, seeds[0]) < seeds[0]).toBe(true);
    expect(keyBetween(seeds[seeds.length - 1], null) > seeds[seeds.length - 1]).toBe(true);
    expect(keyBetween(boardSeedKey(62 ** 4 - 1), null) > 'zzzzV').toBe(true);
  });
});

describe('spec-455 t-1 — keys stay short under realistic use (ac-13)', () => {
  it('appending or prepending 500 times grows by about one character per 61 placements', () => {
    tagAc(AC(13));
    let last = boardSeedKey(40);
    let first = boardSeedKey(1);
    for (let i = 0; i < 500; i++) {
      last = keyBetween(last, null);
      first = keyBetween(null, first);
    }
    expect(last.length).toBeLessThanOrEqual(10);
    expect(first.length).toBeLessThanOrEqual(14);
  });

  it('300 placements at the same spot of one gap stay under 70 characters', () => {
    tagAc(AC(13));
    // Worst case for any no-renumbering scheme: each placement halves the same gap.
    let lo = boardSeedKey(1);
    let hi = boardSeedKey(2);
    for (let i = 0; i < 300; i++) hi = keyBetween(lo, hi); // always directly after `lo`
    expect(hi.length).toBeLessThanOrEqual(70);
    lo = boardSeedKey(1);
    hi = boardSeedKey(2);
    for (let i = 0; i < 300; i++) lo = keyBetween(lo, hi); // always directly before `hi`
    expect(lo.length).toBeLessThanOrEqual(70);
  });

  it('300 random placements into one gap keep every key short', () => {
    tagAc(AC(13));
    const rand = prng(455);
    let order = [boardSeedKey(1), boardSeedKey(2)];
    for (let i = 0; i < 300; i++) order = placeAt(order, 1 + Math.floor(rand() * (order.length - 1)));
    expectStrictlyAscending(order);
    expect(Math.max(...order.map((k) => k.length))).toBeLessThanOrEqual(16);
  });

  it('a 300-key group placement into one seeded gap keeps every key short', () => {
    tagAc(AC(13));
    const keys = keysBetween(boardSeedKey(1), boardSeedKey(2), 300);
    expect(Math.max(...keys.map((k) => k.length))).toBeLessThanOrEqual(8);
  });
});

describe('spec-455 t-1 — the order is total, ties broken on id (ac-14)', () => {
  it('orders by key first, then by id, with byte comparison on both', () => {
    tagAc(AC(14));
    const rows = [
      { boardKey: '0002V', id: '00000000-0000-0000-0000-000000000001' },
      { boardKey: '0001V', id: 'ffffffff-0000-0000-0000-000000000000' },
      { boardKey: '0001V', id: '0aaaaaaa-0000-0000-0000-000000000000' },
      { boardKey: '0001VV', id: '00000000-0000-0000-0000-000000000000' },
      // 'Z' (0x5A) sorts before 'a' (0x61) by bytes; a locale-aware compare would not.
      { boardKey: 'a', id: '1' },
      { boardKey: 'Z', id: '2' },
    ];
    const sorted = [...rows].sort(compareBoardOrder).map((r) => `${r.boardKey}/${r.id.slice(0, 2)}`);
    expect(sorted).toEqual(['0001V/0a', '0001V/ff', '0001VV/00', '0002V/00', 'Z/2', 'a/1']);
  });

  it('is a total order: antisymmetric, zero only for the same key and id', () => {
    tagAc(AC(14));
    const x = { boardKey: 'V', id: 'a' };
    const y = { boardKey: 'V', id: 'b' };
    expect(compareBoardOrder(x, y)).toBeLessThan(0);
    expect(compareBoardOrder(y, x)).toBeGreaterThan(0);
    expect(compareBoardOrder(x, { boardKey: 'V', id: 'a' })).toBe(0);
  });

  it('places between two equal-key neighbours: a deterministic key that sorts after both', () => {
    tagAc(AC(14));
    // Two concurrent placements into one gap computed the same key.
    const tied = keyBetween('0001V', '0002V');
    expect(keyBetween('0001V', '0002V')).toBe(tied);
    const k = keyBetween(tied, tied);
    expect(k).toBe(`${tied}V`); // the pinned rule: the midpoint of the keys that extend `tied`
    expect(keyBetween(tied, tied)).toBe(k); // deterministic
    expect(tied < k && k < '0002V').toBe(true);
    // The next placement can go between the tied pair and the new key, and after it.
    const between = keyBetween(tied, k);
    expect(tied < between && between < k).toBe(true);
    const after = keyBetween(k, '0002V');
    expect(k < after && after < '0002V').toBe(true);
  });

  it('places a group between equal-key neighbours, all after the tied key', () => {
    tagAc(AC(14));
    const keys = keysBetween('0001k', '0001k', 4);
    expect(keys).toHaveLength(4);
    expectStrictlyAscending(['0001k', ...keys]);
    for (const key of keys) expect(key.startsWith('0001k')).toBe(true);
    expect(keysBetween('0001k', '0001k', 4)).toEqual(keys);
  });
});
