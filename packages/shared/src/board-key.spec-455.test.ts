// spec-455 t-1 — the board-key generator, tested through its public interface.
//
// ac-13: a key exists before the first, after the last and between any two
// distinct keys, and a placement writes only its own key (nothing renumbered).
// ac-14: the order is total — key, then id — and a placement between two
// neighbours that share a key still yields a usable key.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { boardSeedKey, compareBoardOrder, keyBelow, keyBetween, keysBetween } from './board-key.js';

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

/** Seeds start in the middle of the 4-digit space: index i encodes 31·62³ + i. */
const SEED_OFFSET = 31 * 62 ** 3;
const SEED_LIMIT = 62 ** 4 - SEED_OFFSET;

describe('spec-455 t-1 — seeded keys (ac-13)', () => {
  it('is fixed width, base-62, ends in V, starts mid-space and ascends with the index', () => {
    tagAc(AC(13));
    expect(boardSeedKey(0)).toBe('V000V');
    expect(boardSeedKey(1)).toBe('V001V');
    expect(boardSeedKey(61)).toBe('V00zV');
    expect(boardSeedKey(62)).toBe('V010V');
    expect(boardSeedKey(3844)).toBe('V100V');
    expect(boardSeedKey(SEED_LIMIT - 1)).toBe('zzzzV');
    expect(SEED_LIMIT).toBe(31 * 62 ** 3);
    const seeds = Array.from({ length: 2000 }, (_, i) => boardSeedKey(i + 1));
    for (const s of seeds) expect(s).toMatch(/^[0-9A-Za-z]{4}V$/);
    expectStrictlyAscending(seeds);
  });

  it('refuses an index the fixed width cannot hold', () => {
    tagAc(AC(13));
    expect(() => boardSeedKey(-1)).toThrow(/Seed index/);
    expect(() => boardSeedKey(SEED_LIMIT)).toThrow(/Seed index/);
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
    expect(keyBetween(boardSeedKey(SEED_LIMIT - 1), null) > 'zzzzV').toBe(true);
    // Equal room on both sides of the seeds: the first seed is as far from the floor
    // as the last possible seed is from the ceiling.
    expect(boardSeedKey(0) > 'U').toBe(true);
    expect(keyBetween(null, boardSeedKey(1)).length).toBe(5);
  });
});

describe('spec-455 t-1 — keys stay short under realistic use (ac-13)', () => {
  it('100,000 consecutive appends after a seed stay exactly 5 characters, strictly ascending', () => {
    tagAc(AC(13));
    let last = boardSeedKey(40);
    let maxLength = 0;
    const breaks: string[] = [];
    for (let i = 0; i < 100_000; i++) {
      const next = keyBetween(last, null);
      if (!(last < next) || !/^[0-9A-Za-z]*[1-9A-Za-z]$/.test(next)) breaks.push(`${last} -> ${next}`);
      maxLength = Math.max(maxLength, next.length);
      last = next;
    }
    expect(breaks).toEqual([]);
    expect(maxLength).toBe(5);
  });

  it('100,000 consecutive prepends before the first seed stay exactly 5 characters, strictly descending', () => {
    tagAc(AC(13));
    let first = boardSeedKey(1);
    let maxLength = 0;
    const breaks: string[] = [];
    for (let i = 0; i < 100_000; i++) {
      const next = keyBetween(null, first);
      if (!(next < first) || first.startsWith(next) || !/^[0-9A-Za-z]*[1-9A-Za-z]$/.test(next)) {
        breaks.push(`${next} <- ${first}`);
      }
      maxLength = Math.max(maxLength, next.length);
      first = next;
    }
    expect(breaks).toEqual([]);
    expect(maxLength).toBe(5);
  });

  it('appends and prepends from an empty board stay 5 characters and strictly ordered', () => {
    tagAc(AC(13));
    let last = keyBetween(null, null);
    let first = last;
    let maxLength = 0;
    const breaks: string[] = [];
    for (let i = 0; i < 100_000; i++) {
      const after = keyBetween(last, null);
      const before = keyBetween(null, first);
      if (!(last < after)) breaks.push(`${last} -> ${after}`);
      if (!(before < first)) breaks.push(`${before} <- ${first}`);
      maxLength = Math.max(maxLength, after.length, before.length);
      last = after;
      first = before;
    }
    expect(breaks).toEqual([]);
    expect(maxLength).toBe(5);
  });

  it('an append after, or a prepend before, a long key comes back to at most 5 characters', () => {
    tagAc(AC(13));
    const long55 = `V${'k3Q'.repeat(18)}`;
    const long251 = `${'V'.repeat(250)}W`;
    expect(long55).toHaveLength(55);
    for (const k of [long55, long251]) {
      const after = keyBetween(k, null);
      const before = keyBetween(null, k);
      expect(after.length, `after ${k.length}`).toBeLessThanOrEqual(5);
      expect(before.length, `before ${k.length}`).toBeLessThanOrEqual(5);
      expect(k < after && before < k).toBe(true);
      expect(k.startsWith(before)).toBe(false);
    }
  });

  it('1,000 cycles of insert-between-the-last-two, move-the-last-to-the-top, append stay under the cap', () => {
    tagAc(AC(13));
    let order = [boardSeedKey(1), boardSeedKey(2)];
    let maxLength = 0;
    for (let i = 0; i < 1000; i++) {
      const n = order.length;
      // Insert between the last two.
      order = [...order.slice(0, n - 1), keyBetween(order[n - 2], order[n - 1]), order[n - 1]];
      // Move the last to the top.
      order = [keyBetween(null, order[0]), ...order.slice(0, -1)];
      // Append.
      order = [...order, keyBetween(order[order.length - 1], null)];
      maxLength = Math.max(maxLength, ...order.slice(-3).map((k) => k.length), order[0].length);
    }
    expectStrictlyAscending(order);
    expect(maxLength).toBeLessThan(256);
  });
});

describe('spec-455 t-1 — open-ended placement works at fixed width (ac-13)', () => {
  it('an append increments a prefix of the key as a fixed-width (at least 5-digit) base-62 number', () => {
    tagAc(AC(13));
    expect(keyBetween('V001V', null)).toBe('V001W');
    expect(keyBetween('V001z', null)).toBe('V0021'); // carry; a result ending in 0 skips to 1
    expect(keyBetween('Vzzzz', null)).toBe('W0001');
    expect(keyBetween('V', null)).toBe('V0001'); // short keys are read at width 5
    expect(keyBetween('zz', null)).toBe('zz001');
    expect(keyBetween('V001VV', null)).toBe('V001W'); // only the 5-digit prefix is stepped
    expect(keyBetween('zzzzzzA', null)).toBe('zzzzzzB'); // the prefix reaches past the leading z run
  });

  it('extends only when every digit is already the largest, by 1', () => {
    tagAc(AC(13));
    expect(keyBetween('zzzzz', null)).toBe('zzzzz1');
    expect(keyBetween('zzzzz1', null)).toBe('zzzzz2');
    expect(keyBetween('zzzzzy', null)).toBe('zzzzzz');
    expect(() => keyBetween('z'.repeat(256), null)).toThrow(/too long/);
    expect(keyBetween('z'.repeat(255), null)).toBe(`${'z'.repeat(255)}1`);
  });

  it('a prepend decrements a prefix of the key at fixed width, never returning a prefix of it', () => {
    tagAc(AC(13));
    expect(keyBetween(null, 'V001V')).toBe('V001U');
    expect(keyBetween(null, 'V0011')).toBe('V000z'); // a result ending in 0 skips to the next lower
    expect(keyBetween(null, 'V0001')).toBe('Uzzzz'); // not 'V', which is a prefix of 'V0001'
    expect(keyBetween(null, 'V')).toBe('Uzzzz');
    expect(keyBetween(null, '1')).toBe('0zzzz');
    expect(keyBetween(null, 'V001VV')).toBe('V001U'); // only the 5-digit prefix is stepped
    expect(keyBetween(null, '000000A')).toBe('0000009'); // the prefix reaches past the leading 0 run
  });

  it('extends downward only at the floor of its width', () => {
    tagAc(AC(13));
    expect(keyBetween(null, '00001')).toBe('00000z');
    expect(keyBetween(null, '00000z')).toBe('00000y');
    expect(keyBetween(null, '000002')).toBe('000001');
    expect(keyBetween(null, '000001')).toBe('000000z');
    expect(() => keyBetween(null, `${'0'.repeat(255)}1`)).toThrow(/too long/);
  });

  it('a group at an open end is the run of consecutive appends or prepends', () => {
    tagAc(AC(13));
    expect(keysBetween('V001V', null, 3)).toEqual(['V001W', 'V001X', 'V001Y']);
    expect(keysBetween(null, 'V001V', 3)).toEqual(['V001S', 'V001T', 'V001U']);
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

describe('spec-455 t-9 — keyBelow: a key just below the top of a column (ac-25, ac-7)', () => {
  it('is the largest key of the narrowest width (at least 5) that still sits above lo', () => {
    tagAc(AC(25));
    expect(keyBelow('V001V', 'V002V')).toBe('V002U');
    expect(keyBelow(null, 'V002V')).toBe('V002U');
    expect(keyBelow('M', 'T')).toBe('Szzzz');
    // One unit below would end in 0: it steps twice, never a prefix of hi.
    expect(keyBelow('V001V', 'V0021')).toBe('V001z');
    // The narrowest width is used up: one more digit, as close to hi as that allows.
    expect(keyBelow('V001V', 'V001W')).toBe('V001Vz');
    expect(keyBelow('V001V', 'V001V1')).toBe('V001V0z');
    // A long hi comes back to the narrowest width that fits.
    expect(keyBelow('V00bV', `V00bVk${'3Q'.repeat(90)}`)).toBe('V00bVj');
    // Nothing below at a width: the width grows until something fits.
    expect(keyBelow(null, '00001')).toBe('00000z');
  });

  it('always lands strictly between lo and hi, never a prefix of hi, in the key grammar', () => {
    tagAc(AC(25));
    const rand = prng(97);
    const alphabets = ['0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', '01z', '0zV1'];
    const randomKey = () => {
      const alpha = alphabets[Math.floor(rand() * alphabets.length)];
      const len = 1 + Math.floor(rand() * (rand() < 0.1 ? 250 : 12));
      let k = '';
      while (k.length < len) k += alpha[Math.floor(rand() * alpha.length)];
      return k.endsWith('0') ? `${k.slice(0, -1)}1` : k;
    };
    const results: string[] = [];
    const breaks: string[] = [];
    for (let n = 0; n < 3000; n++) {
      const [x, y] = [randomKey(), randomKey()];
      if (x === y) continue;
      const [lo, hi] = x < y ? [x, y] : [y, x];
      const pairLo = rand() < 0.2 ? null : lo;
      let k: string;
      try {
        k = keyBelow(pairLo, hi);
      } catch (err) {
        expect(err).toBeInstanceOf(RangeError); // only the 256 cap, from long neighbours
        continue;
      }
      results.push(k);
      if (!(k < hi) || (pairLo !== null && !(pairLo < k)) || hi.startsWith(k)) breaks.push(`${pairLo} < ${k} < ${hi}`);
    }
    expect(breaks).toEqual([]);
    expect(results.length).toBeGreaterThan(2500);
    expectKeyGrammar(results);
  });

  it('1,500 new Specs at the top of one column stay strictly ordered, at most 30 characters', () => {
    tagAc(AC(7));
    tagAc(AC(25));
    // P is the last Spec before the column, F the column's top; each new key is the next F.
    const p = boardSeedKey(11);
    let f = boardSeedKey(12);
    const keys: string[] = [];
    for (let n = 0; n < 1500; n++) keys.push((f = keyBelow(p, f)));
    expectStrictlyAscending([p, ...[...keys].reverse(), boardSeedKey(12)]);
    expectKeyGrammar(keys);
    // One width lasts ~61 creations, so 1,500 grow the key by 24 characters at most.
    const longest = Math.max(...keys.map((k) => k.length));
    expect(longest).toBeLessThanOrEqual(6 + Math.ceil((1500 - 61) / 61));
    expect(keys.slice(0, 60).every((k) => k.length === 5)).toBe(true);
  });

  it('reaches the 256 cap only after about 15,000 tops of one column', () => {
    tagAc(AC(25));
    const p = boardSeedKey(11);
    let f = boardSeedKey(12);
    let n = 0;
    try {
      for (; n < 20000; n++) f = keyBelow(p, f);
    } catch (err) {
      expect(err).toBeInstanceOf(RangeError);
    }
    expect(n).toBeGreaterThan(15000);
    expect(n).toBeLessThan(20000);
  });

  it('refuses what cannot be answered: lo >= hi, malformed keys, a result over 256', () => {
    tagAc(AC(25));
    for (const [lo, hi] of [
      ['V002V', 'V001V'],
      ['V001V', 'V001V'],
      ['A0', 'V'],
      ['V', ''],
      [null, 'é'],
      ['V', 'z'.repeat(257)],
      [`A${'z'.repeat(255)}`, 'B'],
      [null, `${'0'.repeat(255)}1`],
    ] as const) {
      expect(() => keyBelow(lo, hi), JSON.stringify([lo, hi])).toThrow(RangeError);
    }
    expect(() => keyBelow(null, null as unknown as string)).toThrow(RangeError);
  });
});
