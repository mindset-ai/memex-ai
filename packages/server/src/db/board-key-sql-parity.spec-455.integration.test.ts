import { describe, it, expect } from "vitest";
import { sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { keyBelow, keyBetween } from "@memex/shared";
import { db } from "./connection.js";

// spec-455 t-2 / t-9 (ac-17, ac-25) — the SQL key functions are @memex/shared's, exactly.
//
// board_key_after (0163) and board_key_before / board_key_between / board_key_below
// (0165) are plpgsql twins of keyBetween(k, null), keyBetween(null, k), keyBetween(a, b)
// and keyBelow(lo, hi). The test database is already migrated, so every assertion here
// calls the shipped functions: each answers exactly what the TS answers over corpora of
// thousands of pairs, and raises 22023 exactly where the TS throws a RangeError.

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-455/acs/ac-${n}`;

/** The pg error behind a drizzle error (drizzle wraps it in `cause`). */
function pgError(err: unknown): { code?: string } {
  const e = err as { cause?: { code?: string }; code?: string };
  return e?.cause ?? (e as { code?: string });
}

/** A deterministic PRNG (mulberry32) so the key corpus is the same every run. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

function keyCorpus(): string[] {
  const edge = [
    "V", "1", "9", "A", "Z", "a", "y", "z", "zz", "zzz", "zy", "zzy", "z1", "zz1", "zzz1",
    "0000V", "0001V", "00zzV", "zzzzV", "01", "001", "0z", "A0B", "Zz", "zZ", "yz", "yzz",
    "z".repeat(254) + "y", "z".repeat(255), "z".repeat(200) + "0V", "y".repeat(256),
    // The carry and its trailing-'0'-to-'1' rule, and the all-'z' extension.
    "V001z", "V00zz", "Vzzzz", "0000z", "zzzzy", "zzzzz", "zzzzzz", "zzzzzzA",
    // Long keys: only the step prefix is stepped, so the result comes back short.
    `V${"k3Q".repeat(18)}`, "V".repeat(250) + "W", "V001VV", "zzzzzzzz" + "0".repeat(40) + "1",
  ];
  const rand = prng(455);
  const random: string[] = [];
  while (random.length < 400) {
    const len = 1 + Math.floor(rand() * 24);
    let k = "";
    // Leading z runs are what the walk branches on, so make them common.
    if (rand() < 0.4) k += "z".repeat(1 + Math.floor(rand() * 4));
    while (k.length < len) k += DIGITS[Math.floor(rand() * 62)];
    k = k.slice(0, len);
    if (k.endsWith("0")) k = k.slice(0, -1) + DIGITS[1 + Math.floor(rand() * 61)];
    random.push(k);
  }
  return [...edge, ...random];
}

async function sqlAfter(keys: string[]): Promise<Array<string>> {
  const rows = (await db.execute(sql`
    SELECT k.ord, board_key_after(k.key) AS after
      FROM unnest(ARRAY[${sql.join(keys.map((k) => sql`${k}`), sql`, `)}]::text[]) WITH ORDINALITY AS k(key, ord)
     ORDER BY k.ord`)) as unknown as Array<{ after: string }>;
  return rows.map((r) => r.after);
}

async function sqlAfterError(key: string | null): Promise<string | undefined> {
  try {
    await db.execute(sql`SELECT board_key_after(${key}::text)`);
    return undefined;
  } catch (err) {
    return pgError(err).code;
  }
}

describe("spec-455 ac-17 / ac-25: board_key_after is keyBetween(k, null)", () => {
  it("equals keyBetween(k, null) over a few hundred valid keys, and 'V' for an empty board", async () => {
    tagAc(AC(17));
    tagAc(AC(25));
    const keys = keyCorpus();
    expect(keys.length).toBeGreaterThanOrEqual(400);
    expect(await sqlAfter(keys)).toEqual(keys.map((k) => keyBetween(k, null)));

    const [empty] = (await db.execute(sql`SELECT board_key_after(NULL) AS after`)) as unknown as Array<{
      after: string;
    }>;
    expect(empty.after).toBe(keyBetween(null, null));
  });

  it("refuses what keyBetween refuses: malformed keys, over-long keys, a result over 256", async () => {
    tagAc(AC(17));
    tagAc(AC(25));
    for (const bad of ["", "A0", "ab-c", "é", "z".repeat(257), "z".repeat(256)]) {
      expect(() => keyBetween(bad, null), JSON.stringify(bad)).toThrow(RangeError);
      expect(await sqlAfterError(bad), JSON.stringify(bad)).toBe("22023");
    }
  });
});

// ── ac-25: board_key_between (and board_key_before) are keyBetween ─────────────

type Pair = readonly [string | null, string | null];

const byBytes = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0);

/** The TS answer for a pair, or "throws" where keyBetween throws a RangeError. */
function tsBetween([a, b]: Pair): string {
  try {
    return keyBetween(a, b);
  } catch (err) {
    if (err instanceof RangeError) return "throws";
    throw err;
  }
}

/**
 * The SQL/TS parity corpus of (a, b) pairs: null ends, ties, adjacent and seeded
 * random ordered pairs over the key corpus, prefix pairs, keys grown long by
 * repeated bisection, the 256-character cap from both sides, and the refusals —
 * out of order, malformed, over-long.
 */
function pairCorpus(): Pair[] {
  const keys = [...new Set(keyCorpus())].sort(byBytes);
  const pairs: Pair[] = [[null, null]];
  for (const k of keys) pairs.push([k, null], [null, k], [k, k]);
  for (let i = 0; i + 1 < keys.length; i++) pairs.push([keys[i], keys[i + 1]]);
  const rand = prng(25);
  for (let n = 0; n < 500; n++) {
    const i = Math.floor(rand() * keys.length);
    const j = Math.floor(rand() * keys.length);
    pairs.push([keys[Math.min(i, j)], keys[Math.max(i, j)]]);
    if (n < 60 && i !== j) pairs.push([keys[Math.max(i, j)], keys[Math.min(i, j)]]); // out of order
  }
  // Prefix pairs: a is a prefix of b, the adjacent-digit descents, the 'z' runs.
  for (const k of ["A", "V", "z", "zz", "0001V", "y", "Vz", "1"]) {
    for (const tail of ["1", "01", "001", "V", "z", "zz", "zzz1", "0z", "00001", "zzzzzzzzV"]) {
      pairs.push([k, k + tail]);
    }
  }
  pairs.push(["A", "B"], ["A", "B1"], ["Az", "B"], ["Azz", "B"], ["Azzz1", "B"], ["Y", "Z"], ["y", "z"], ["yz", "z"]);
  pairs.push(["0001", "0002"], ["1", "2"], ["0z", "1"], ["00001", "00002"], ["000001", "1"]);
  // Long keys grown the way a hot gap grows them: repeated drops at one spot.
  let lo = "V";
  let hi = "W";
  for (let n = 0; n < 1400; n++) {
    const mid = keyBetween(lo, hi);
    if (n % 2 === 0) hi = mid;
    else lo = mid;
    if (n % 37 === 0) pairs.push([lo, hi], [lo, null], [null, hi]);
    if (mid.length >= 250) break;
  }
  pairs.push([lo, hi], [hi, hi]);
  // The cap, reached from every path.
  const z255 = "z".repeat(255);
  pairs.push(
    ["A" + "z".repeat(254), "B"], // 256: fits
    ["A" + z255, "B"], // 257: refused
    ["z".repeat(256), "z".repeat(256)], // a tie at 256: k + 'V' is 257
    ["y".repeat(255), "y".repeat(255)], // a tie at 255: fits
    [null, "0".repeat(255) + "1"], // before the floor of a 256-wide prefix: 257
    [null, "0".repeat(254) + "1"], // ...of a 255-wide one: fits
    ["z".repeat(256), null], // after an all-z 256: 257
    ["y".repeat(256), "z".repeat(256)],
  );
  // Malformed and over-long, on either side.
  for (const bad of ["", "A0", "ab-c", "é", " ", "z".repeat(257)]) {
    pairs.push([bad, null], [null, bad], [bad, "V"], ["1", bad], [bad, bad]);
  }
  return pairs;
}

async function sqlBetween(pairs: Pair[]): Promise<string[]> {
  const rows = (await db.execute(sql`
    SELECT board_key_between(p.a, p.b) AS k
      FROM unnest(
             ARRAY[${sql.join(pairs.map(([a]) => sql`${a}`), sql`, `)}]::text[],
             ARRAY[${sql.join(pairs.map(([, b]) => sql`${b}`), sql`, `)}]::text[]
           ) WITH ORDINALITY AS p(a, b, ord)
     ORDER BY p.ord`)) as unknown as Array<{ k: string }>;
  return rows.map((r) => r.k);
}

async function sqlBetweenError([a, b]: Pair): Promise<string | undefined> {
  try {
    await db.execute(sql`SELECT board_key_between(${a}::text, ${b}::text)`);
    return undefined;
  } catch (err) {
    return pgError(err).code;
  }
}

describe("spec-455 ac-25: board_key_between is keyBetween(a, b)", () => {
  const pairs = pairCorpus();
  const answered = pairs.filter((p) => tsBetween(p) !== "throws");
  const refused = pairs.filter((p) => tsBetween(p) === "throws");

  it("the corpus covers every path: both ends open, each end open, ties, gaps, the cap, refusals", () => {
    tagAc(AC(25));
    expect(answered.length).toBeGreaterThan(2000);
    expect(answered.some(([a, b]) => a === null && b === null)).toBe(true);
    expect(answered.some(([a, b]) => a !== null && a === b)).toBe(true);
    expect(answered.some(([a, b]) => a !== null && b !== null && b.startsWith(a) && a !== b)).toBe(true);
    expect(answered.some(([a, b]) => tsBetween([a, b]).length === 256)).toBe(true);
    expect(answered.some(([a, b]) => (a?.length ?? 0) > 200 && (b?.length ?? 0) > 200)).toBe(true);
    expect(refused.length).toBeGreaterThan(60);
  });

  it("returns exactly keyBetween(a, b) for every pair the TS answers", async () => {
    tagAc(AC(25));
    expect(await sqlBetween(answered)).toEqual(answered.map(tsBetween));
  });

  it("raises 22023 for every pair where keyBetween throws", async () => {
    tagAc(AC(25));
    const codes: Array<[Pair, string | undefined]> = [];
    for (const p of refused) codes.push([p, await sqlBetweenError(p)]);
    const wrong = codes.filter(([, code]) => code !== "22023");
    expect(wrong.map(([[a, b], code]) => `${JSON.stringify([a?.slice(0, 12), b?.slice(0, 12)])}: ${code}`)).toEqual([]);
  });

  it("board_key_before(k) is keyBetween(null, k), and 'V' for an empty board", async () => {
    tagAc(AC(25));
    const keys = keyCorpus();
    const rows = (await db.execute(sql`
      SELECT board_key_before(k.key) AS before
        FROM unnest(ARRAY[${sql.join(keys.map((k) => sql`${k}`), sql`, `)}]::text[]) WITH ORDINALITY AS k(key, ord)
       ORDER BY k.ord`)) as unknown as Array<{ before: string }>;
    expect(rows.map((r) => r.before)).toEqual(keys.map((k) => tsBetween([null, k])));
    const [empty] = (await db.execute(sql`SELECT board_key_before(NULL) AS before`)) as unknown as Array<{
      before: string;
    }>;
    expect(empty.before).toBe(keyBetween(null, null));
  });
});


// ── ac-25: board_key_below is keyBelow(lo, hi) ─────────────────────────────────

/** The TS answer for keyBelow, or "throws" where it throws a RangeError. */
function tsBelow([lo, hi]: Pair): string {
  try {
    return keyBelow(lo, hi as string);
  } catch (err) {
    if (err instanceof RangeError) return "throws";
    throw err;
  }
}

/**
 * The keyBelow parity corpus: every pair of the keyBetween corpus with a non-null upper
 * end (lo null included), the tops of one column grown by repeated keyBelow (the shape
 * the trigger makes), long keys sharing long prefixes, the cap from both ends, and the
 * refusals — lo >= hi, malformed, over-long, a NULL hi.
 */
function belowCorpus(): Pair[] {
  const pairs: Pair[] = pairCorpus().filter(([, hi]) => hi !== null);
  const p = "V00BV";
  let f = "V00CV";
  for (let n = 0; n < 1600; n++) {
    f = keyBelow(p, f);
    if (n % 23 === 0) pairs.push([p, f], [null, f], [f, f]);
  }
  pairs.push(
    ["V00bV", `V00bVk${"3Q".repeat(90)}`],
    [`V00bV${"0".repeat(240)}1`, `V00bV${"0".repeat(240)}2`],
    [`A${"z".repeat(254)}`, "B"],
    [`A${"z".repeat(255)}`, "B"],
    [null, `${"0".repeat(254)}1`],
    [null, `${"0".repeat(255)}1`],
    [null, "00001"],
    ["V", null],
    [null, null],
  );
  return pairs;
}

async function sqlBelow(pairs: Pair[]): Promise<string[]> {
  const rows = (await db.execute(sql`
    SELECT board_key_below(p.a, p.b) AS k
      FROM unnest(
             ARRAY[${sql.join(
               pairs.map(([a]) => sql`${a}`),
               sql`, `,
             )}]::text[],
             ARRAY[${sql.join(
               pairs.map(([, b]) => sql`${b}`),
               sql`, `,
             )}]::text[]
           ) WITH ORDINALITY AS p(a, b, ord)
     ORDER BY p.ord`)) as unknown as Array<{ k: string }>;
  return rows.map((r) => r.k);
}

async function sqlBelowError([lo, hi]: Pair): Promise<string | undefined> {
  try {
    await db.execute(sql`SELECT board_key_below(${lo}::text, ${hi}::text)`);
    return undefined;
  } catch (err) {
    return pgError(err).code;
  }
}

describe("spec-455 ac-25: board_key_below is keyBelow(lo, hi)", () => {
  const pairs = belowCorpus();
  const answered = pairs.filter((p) => tsBelow(p) !== "throws");
  const refused = pairs.filter((p) => tsBelow(p) === "throws");

  it("the corpus covers lo null and not, column tops, shared prefixes, the cap and refusals", () => {
    tagAc(AC(25));
    expect(answered.length).toBeGreaterThan(1000);
    expect(answered.some(([lo]) => lo === null)).toBe(true);
    expect(answered.some((p) => tsBelow(p).length === 256)).toBe(true);
    expect(answered.some((p) => tsBelow(p).length > 20 && p[0] === "V00BV")).toBe(true);
    expect(refused.some(([lo, hi]) => lo !== null && lo === hi)).toBe(true);
    expect(refused.some(([, hi]) => hi === null)).toBe(true);
    expect(refused.length).toBeGreaterThan(400);
  });

  it("returns exactly keyBelow(lo, hi) for every pair the TS answers", async () => {
    tagAc(AC(25));
    expect(await sqlBelow(answered)).toEqual(answered.map(tsBelow));
  });

  it("raises 22023 for every pair where keyBelow throws", async () => {
    tagAc(AC(25));
    const wrong: string[] = [];
    for (const p of refused) {
      const code = await sqlBelowError(p);
      if (code !== "22023") wrong.push(`${JSON.stringify([p[0]?.slice(0, 12), p[1]?.slice(0, 12)])}: ${code}`);
    }
    expect(wrong).toEqual([]);
  });
});

// ── ac-25: a 0/1/z alphabet, for the floor and second-step paths ───────────────

/** Random keys over 0, 1 and z: runs of '0' reach `before`'s floor and the second
 *  step-down of both twins; runs of 'z' reach the carry and the descent under 'z'. */
function zeroOneZPairs(): Pair[] {
  const rand = prng(1010);
  const key = () => {
    const len = 1 + Math.floor(rand() * (rand() < 0.1 ? 255 : 14));
    let k = "";
    while (k.length < len) k += "01z"[Math.floor(rand() * 3)];
    return k.endsWith("0") ? `${k.slice(0, -1)}${rand() < 0.5 ? "1" : "z"}` : k;
  };
  const pairs: Pair[] = [];
  for (let n = 0; n < 1500; n++) {
    const a = key();
    const b = key();
    const m = rand();
    if (m < 0.15) pairs.push([null, a]);
    else if (m < 0.25) pairs.push([a, null]);
    else if (m < 0.35) pairs.push([a, a]);
    else pairs.push(a <= b ? [a, b] : [b, a]);
  }
  return pairs;
}

describe("spec-455 ac-25: parity over a 0/1/z alphabet", () => {
  const pairs = zeroOneZPairs();
  const withHi = pairs.filter(([, hi]) => hi !== null);

  it("board_key_between and board_key_below match the TS on every pair, refusals included", async () => {
    tagAc(AC(25));
    const between = pairs.filter((p) => tsBetween(p) !== "throws");
    const below = withHi.filter((p) => tsBelow(p) !== "throws");
    expect(between.length).toBeGreaterThan(1000);
    expect(below.length).toBeGreaterThan(800);
    expect(await sqlBetween(between)).toEqual(between.map(tsBetween));
    expect(await sqlBelow(below)).toEqual(below.map(tsBelow));
    const wrong: string[] = [];
    for (const p of pairs.filter((q) => tsBetween(q) === "throws")) {
      if ((await sqlBetweenError(p)) !== "22023") wrong.push(`between ${JSON.stringify(p)}`);
    }
    for (const p of withHi.filter((q) => tsBelow(q) === "throws")) {
      if ((await sqlBelowError(p)) !== "22023") wrong.push(`below ${JSON.stringify(p)}`);
    }
    expect(wrong).toEqual([]);
  });

  it("board_key_before matches keyBetween(null, k), reaching its floor and second step", async () => {
    tagAc(AC(25));
    const keys = [...new Set(pairs.flatMap(([a, b]) => [a, b]).filter((k): k is string => k !== null))];
    const ts = keys.map((k) => tsBetween([null, k]));
    // The path this alphabet exists for is reached: a floor extension, zeros then 'z'.
    expect(ts.some((k) => /^0+z$/.test(k))).toBe(true);
    const answered = keys.filter((_, i) => ts[i] !== "throws");
    const rows = (await db.execute(sql`
      SELECT board_key_before(k.key) AS before
        FROM unnest(ARRAY[${sql.join(
          answered.map((k) => sql`${k}`),
          sql`, `,
        )}]::text[]) WITH ORDINALITY AS k(key, ord)
       ORDER BY k.ord`)) as unknown as Array<{ before: string }>;
    expect(rows.map((r) => r.before)).toEqual(answered.map((k) => tsBetween([null, k])));
  });
});
