// spec-455 t-3 (dec-4) — the placement key plan, property-tested through its interface.
//
// A seeded model board of 300 Specs takes thousands of placements in the patterns that
// stress the widening policy — the same Spec dropped after one anchor again and again
// (long keys cluster after it), before one anchor (they cluster before it), both
// alternately around one anchor (clusters on both sides), groups, random moves, and
// simulated concurrent pairs that leave TIES behind. After every step the keys, sorted
// as the board sorts them (`board_key, id`), must give exactly the order the model
// says, and nothing may throw. The total of re-keyed rows is held to a bound the
// reviewer's simulations justify (see REKEY_BOUND).

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { boardSeedKey, compareBoardOrder, keysBetween } from "@memex/shared";
import { MAX_PLACED, PLACEMENT_HEADROOM, planPlacement, type PlanRow } from "./board-placement-plan.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-455/acs/ac-${n}`;

type Target = { side: "after" | "before"; anchor: string } | { side: "top" };

/** A deterministic LCG so a failure replays exactly. */
function rng(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
}

class ModelBoard {
  readonly keys = new Map<string, string>();
  order: string[];

  constructor(size: number) {
    this.order = Array.from({ length: size }, (_, i) => `r${String(i).padStart(4, "0")}`);
    this.order.forEach((id, i) => this.keys.set(id, boardSeedKey(i)));
  }

  /** The board as the database would sort it. */
  sorted(): string[] {
    return [...this.keys.entries()]
      .map(([id, boardKey]) => ({ id, boardKey }))
      .sort(compareBoardOrder)
      .map((r) => r.id);
  }

  /** Plan a placement against the current keys (lifting the placed Specs out). */
  plan(ids: readonly string[], target: Target) {
    const placed = new Set(ids);
    const rest: PlanRow[] = this.sorted()
      .filter((id) => !placed.has(id))
      .map((id) => ({ id, boardKey: this.keys.get(id)! }));
    const i = target.side === "top" ? 0 : rest.findIndex((r) => r.id === target.anchor);
    const p = target.side === "after" ? i + 1 : i;
    return { plan: planPlacement(rest, p, ids.length), restIds: rest.map((r) => r.id), p };
  }

  apply(ids: readonly string[], plan: ReturnType<typeof planPlacement>): void {
    ids.forEach((id, j) => this.keys.set(id, plan.placedKeys[j]));
    for (const r of plan.rekeyed) this.keys.set(r.id, r.boardKey);
  }
}

describe("spec-455 ac-24, ac-13: the placement plan under thousands of placements", () => {
  // The reviewer's simulations of this exact policy (scratchpad sim4 / simreal, 300-Spec
  // board, singles and groups of 3, 1,500–4,000 drops at one spot) settle every pattern
  // at one or two rewrite events per run, under one re-keyed row per drop on average.
  // This run measured 308 re-keyed rows over 5,000 steps (19 rewrites, at most 129 rows
  // in one, the rest single-row placements). The bound gives about 3x headroom over
  // that; the earlier far-first rule without headroom fails this test outright (it hands
  // out ~250-character keys and re-keys the cluster again and again).
  const STEPS_PER_PHASE = 1000;
  const PHASES = 5;
  const REKEY_BOUND = 1000;

  it("keeps the model order after every step, never throws, and re-keys within the bound", () => {
    tagAc(AC(24));
    tagAc(AC(13));
    const board = new ModelBoard(300);
    const rand = rng(455);
    const pick = (): string => board.order[Math.floor(rand() * board.order.length)];
    const X = board.order[150];
    const Y = board.order[220];

    let rekeyedTotal = 0;
    let rekeyedMax = 0;
    let rewrites = 0;
    let plain = 0;

    const place = (ids: string[], target: Target): void => {
      const { plan, restIds, p } = board.plan(ids, target);
      expect(plan.placedKeys).toHaveLength(ids.length);
      if (plan.rekeyed.length > 0) {
        rewrites++;
        // A widened window keeps headroom (or is the whole board, whose keys are short).
        for (const k of [...plan.placedKeys, ...plan.rekeyed.map((r) => r.boardKey)]) {
          expect(k.length).toBeLessThanOrEqual(PLACEMENT_HEADROOM);
        }
      } else {
        plain++;
      }
      rekeyedTotal += plan.rekeyed.length;
      rekeyedMax = Math.max(rekeyedMax, plan.rekeyed.length);
      board.apply(ids, plan);
      board.order = [...restIds.slice(0, p), ...ids, ...restIds.slice(p)];
      expect(board.sorted()).toEqual(board.order);
    };

    /** Two placements computed from ONE snapshot, then both written: leaves ties. */
    const concurrentPair = (): void => {
      const anchor = pick();
      const [s1, s2] = [pick(), pick()];
      if (new Set([anchor, s1, s2]).size < 3) return;
      const first = board.plan([s1], { side: "after", anchor }).plan;
      const second = board.plan([s2], { side: "after", anchor }).plan;
      board.apply([s1], first);
      board.apply([s2], second);
      // Concurrent writes have no intended order; the model adopts what the keys say.
      board.order = board.sorted();
    };

    const others = (exclude: string): string => {
      for (;;) {
        const id = pick();
        if (id !== exclude) return id;
      }
    };
    const group = (exclude?: string): string[] => {
      const size = 2 + Math.floor(rand() * 5);
      const set = new Set<string>();
      while (set.size < size) {
        const id = pick();
        if (id !== exclude) set.add(id);
      }
      return [...set];
    };

    for (let step = 0; step < STEPS_PER_PHASE * PHASES; step++) {
      const phase = Math.floor(step / STEPS_PER_PHASE);
      if (phase === 0) place([others(X)], { side: "after", anchor: X });
      else if (phase === 1) place([others(Y)], { side: "before", anchor: Y });
      else if (phase === 2) place([others(X)], { side: rand() < 0.5 ? "after" : "before", anchor: X });
      else if (phase === 3) place(group(X), { side: rand() < 0.5 ? "after" : "before", anchor: X });
      else {
        const r = rand();
        if (r < 0.1) concurrentPair();
        else if (r < 0.2) place(group(), { side: "top" });
        else if (r < 0.4) {
          const anchor = pick();
          place(group(anchor), { side: rand() < 0.5 ? "after" : "before", anchor });
        } else {
          const anchor = pick();
          place([others(anchor)], { side: rand() < 0.5 ? "after" : "before", anchor });
        }
      }
    }

    expect(rekeyedTotal).toBeLessThanOrEqual(REKEY_BOUND);
    // Most placements write only the placed rows (ac-13).
    expect(plain).toBeGreaterThan(rewrites * 10);
    for (const k of board.keys.values()) expect(k.length).toBeLessThanOrEqual(256);
  });
});

describe("spec-455 ac-24: the widening policy, case by case", () => {
  const rows = (...keys: string[]): PlanRow[] => keys.map((boardKey, i) => ({ id: `r${i}`, boardKey }));

  it("writes only the placed rows in an ordinary gap", () => {
    tagAc(AC(13));
    const plan = planPlacement(rows("V001V", "V002V"), 1, 3);
    expect(plan.rekeyed).toEqual([]);
    expect(plan.placedKeys).toEqual(keysBetween("V001V", "V002V", 3));
  });

  it("separates a tie across the tied run on the far side, to the next distinct key", () => {
    tagAc(AC(24));
    const plan = planPlacement(rows("V001V", "V001V", "V001V", "V002V"), 1, 1);
    expect(plan.rekeyed.map((r) => r.id)).toEqual(["r1", "r2"]);
    const all = [plan.placedKeys[0], ...plan.rekeyed.map((r) => r.boardKey)];
    expect(all).toEqual(keysBetween("V001V", "V002V", 3));
  });

  it("widens a too-long gap toward the SHORTER boundary key, away from the long one", () => {
    tagAc(AC(24));
    // Repeated drops after "V005V" cluster long keys directly after it. The gap between
    // it and the cluster's first key has no 256-character key; the cluster side is the
    // long one, so the window walks the other way and re-keys "V005V" itself.
    const long = "V005V" + "0".repeat(250) + "1";
    const plan = planPlacement(rows("V004V", "V005V", long, "V006V"), 2, 1);
    expect(plan.rekeyed.map((r) => r.id)).toEqual(["r1"]);
    expect(plan.placedKeys[0] < long).toBe(true);
    expect(plan.rekeyed[0].boardKey > "V004V").toBe(true);
    expect(plan.rekeyed[0].boardKey < plan.placedKeys[0]).toBe(true);
    for (const k of [...plan.placedKeys, ...plan.rekeyed.map((r) => r.boardKey)]) {
      expect(k.length).toBeLessThanOrEqual(PLACEMENT_HEADROOM);
    }
  });

  it("keeps widening until a widened window has headroom", () => {
    tagAc(AC(24));
    // A tie at a 152-character prefix. Separating it inside (r1, r3) would succeed, but
    // with 153-character keys — so the window keeps widening, past r3, to "W", against
    // which the keys come back short. r3 being re-keyed is the proof it went past.
    const P = "V" + "0".repeat(150);
    const plan = planPlacement(rows(`${P}1`, `${P}2`, `${P}2`, `${P}3`, "W"), 2, 1);
    expect(plan.rekeyed.map((r) => r.id)).toEqual(["r2", "r3"]);
    for (const k of [...plan.placedKeys, ...plan.rekeyed.map((r) => r.boardKey)]) {
      expect(k.length).toBeLessThanOrEqual(PLACEMENT_HEADROOM);
    }
    expect(plan.placedKeys[0] > `${P}2`).toBe(true);
  });

  it("falls back to re-keying the whole board when the window needs more than 500 keys", () => {
    tagAc(AC(24));
    const tied = Array.from({ length: 600 }, () => "V001V");
    const plan = planPlacement(rows(...tied), 1, 1);
    expect(plan.rekeyed.length).toBeGreaterThan(MAX_PLACED);
    const byId = new Map(plan.rekeyed.map((r) => [r.id, r.boardKey]));
    const final = ["r0", "placed", ...tied.slice(1).map((_, i) => `r${i + 1}`)].map((id) =>
      id === "placed" ? plan.placedKeys[0] : (byId.get(id) ?? "V001V"),
    );
    expect([...final].sort()).toEqual(final);
    expect(new Set(final).size).toBe(final.length);
  });

  it("refuses an impossible request rather than guessing", () => {
    expect(() => planPlacement(rows("V"), 5, 1)).toThrow(RangeError);
    expect(() => planPlacement(rows("V"), 0, 0)).toThrow(RangeError);
  });
});
