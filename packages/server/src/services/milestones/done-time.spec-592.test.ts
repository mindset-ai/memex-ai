// spec-592 t-4 — paused time is dead time (dec-3 (i)). A milestone's active time is elapsed
// less the UNION of its Done → reopen intervals and its paused → unpaused intervals (an
// open pause runs to the read's `until`), so a stretch both Done and paused is subtracted
// once; the time also reports the paused days. Pure, so the rule is pinned without a
// database; spec-591's cases (done-time.spec-591.test.ts) stay byte-identical.

import { describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { computeMilestoneTime, pauseIntervalsOf, type PauseInterval, type StageMove } from "./done-record.js";

const AC_11 = "mindset-prod/memex-building-itself/specs/spec-592/acs/ac-11";
const AC_23 = "mindset-prod/memex-building-itself/specs/spec-592/acs/ac-23";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 9, 1, 9, 0, 0);
const at = (days: number) => new Date(T0 + days * DAY);
const move = (from: string, to: string, days: number): StageMove => ({ from, to, at: at(days) });
const pause = (start: number, end: number | null): PauseInterval => ({
  start: at(start),
  end: end === null ? null : at(end),
});

interface Case {
  readonly name: string;
  readonly moves: readonly StageMove[];
  readonly pauses: readonly PauseInterval[];
  readonly asOf: number;
  readonly expected: { elapsedDays: number; activeDays: number; reopenCount: number; pausedDays?: number };
}

const CASES: readonly Case[] = [
  {
    name: "a pause during In progress is dead time and is reported",
    moves: [move("in_progress", "sign_off", 10), move("sign_off", "done", 14)],
    pauses: [pause(3, 6)],
    asOf: 14,
    expected: { elapsedDays: 14, activeDays: 11, reopenCount: 0, pausedDays: 3 },
  },
  {
    name: "a pause inside a Done interval is subtracted once",
    moves: [
      move("in_progress", "sign_off", 8),
      move("sign_off", "done", 10),
      move("done", "sign_off", 16), // 6 days Done
      move("sign_off", "done", 20),
    ],
    pauses: [pause(12, 14)], // wholly inside the Done stretch
    asOf: 20,
    expected: { elapsedDays: 20, activeDays: 14, reopenCount: 1, pausedDays: 2 },
  },
  {
    name: "a pause across a reopen: the overlap with Done counts once",
    moves: [
      move("in_progress", "sign_off", 6),
      move("sign_off", "done", 10), // Marked done while paused
      move("done", "sign_off", 13), // reopened, still paused
      move("sign_off", "done", 20),
    ],
    pauses: [pause(8, 15)], // Done [10,13] ∪ paused [8,15] = [8,15], 7 days
    asOf: 20,
    expected: { elapsedDays: 20, activeDays: 13, reopenCount: 1, pausedDays: 7 },
  },
  {
    name: "an open pause runs to the read's `until` (a live read in Sign off)",
    moves: [move("in_progress", "sign_off", 5)],
    pauses: [pause(7, null)],
    asOf: 12,
    expected: { elapsedDays: 12, activeDays: 7, reopenCount: 0, pausedDays: 5 },
  },
  {
    name: "an open pause on a Done milestone stops at the current Done",
    moves: [move("in_progress", "sign_off", 5), move("sign_off", "done", 9)],
    pauses: [pause(6, null)],
    asOf: 30,
    expected: { elapsedDays: 9, activeDays: 6, reopenCount: 0, pausedDays: 3 },
  },
  {
    name: "overlapping pause intervals are merged before they are counted",
    moves: [],
    pauses: [pause(2, 6), pause(4, 9), pause(11, 12)],
    asOf: 15,
    expected: { elapsedDays: 15, activeDays: 7, reopenCount: 0, pausedDays: 8 },
  },
  {
    name: "time paused before Start is outside elapsed, so neither dead nor reported",
    moves: [],
    pauses: [pause(-4, 2)],
    asOf: 10,
    expected: { elapsedDays: 10, activeDays: 8, reopenCount: 0, pausedDays: 2 },
  },
  {
    name: "counts whole days: two half-day pauses make one paused day",
    moves: [],
    pauses: [pause(1, 1.5), pause(3, 3.5)],
    asOf: 10,
    expected: { elapsedDays: 10, activeDays: 9, reopenCount: 0, pausedDays: 1 },
  },
];

describe("computeMilestoneTime with pause intervals (dec-3 (i))", () => {
  it.each(CASES)("$name", ({ moves, pauses, asOf, expected }) => {
    tagAc(AC_11);
    tagAc(AC_23);
    expect(computeMilestoneTime(at(0), moves, at(asOf), pauses)).toEqual(expected);
  });

  it("the pauses may arrive in any order", () => {
    tagAc(AC_11);
    const t = computeMilestoneTime(at(0), [], at(15), [pause(11, 12), pause(4, 9), pause(2, 6)]);
    expect(t).toEqual({ elapsedDays: 15, activeDays: 7, reopenCount: 0, pausedDays: 8 });
  });
});

describe("an unpaused milestone's time is unchanged (spec-591's result, byte-identical)", () => {
  // spec-591's four cases (done-time.spec-591.test.ts) and the exact objects it pins.
  const unpaused: ReadonlyArray<{ moves: readonly StageMove[]; asOf: number; spec591: object }> = [
    {
      moves: [move("in_progress", "sign_off", 10), move("sign_off", "done", 14)],
      asOf: 14,
      spec591: { elapsedDays: 14, activeDays: 14, reopenCount: 0 },
    },
    {
      moves: [
        move("in_progress", "sign_off", 5),
        move("sign_off", "done", 10),
        move("done", "sign_off", 13),
        move("sign_off", "in_progress", 14),
        move("in_progress", "sign_off", 16),
        move("sign_off", "done", 18),
        move("done", "sign_off", 20),
        move("sign_off", "done", 25),
      ],
      asOf: 25,
      spec591: { elapsedDays: 25, activeDays: 20, reopenCount: 2 },
    },
    {
      moves: [move("in_progress", "sign_off", 4), move("sign_off", "done", 6)],
      asOf: 9,
      spec591: { elapsedDays: 6, activeDays: 6, reopenCount: 0 },
    },
    {
      moves: [move("done", "sign_off", 3.5), move("sign_off", "done", 2.25)],
      asOf: 4.9,
      spec591: { elapsedDays: 4, activeDays: 3, reopenCount: 1 },
    },
  ];

  it.each(unpaused)("no pauses gives spec-591's exact object, key for key, with no pausedDays key", ({ moves, asOf, spec591 }) => {
    tagAc(AC_11);
    const t = computeMilestoneTime(at(0), moves, at(asOf), []);
    expect(JSON.stringify(t)).toBe(JSON.stringify(spec591));
    expect(t).not.toHaveProperty("pausedDays");
  });

  it("a pause shorter than a day reports no paused days, but its hours still leave active time", () => {
    tagAc(AC_11);
    const t = computeMilestoneTime(at(0), [], at(10.25), [pause(2, 2.5)]);
    expect(t).toEqual({ elapsedDays: 10, activeDays: 9, reopenCount: 0 });
    expect(t).not.toHaveProperty("pausedDays");
  });
});

describe("pauseIntervalsOf (dec-3)", () => {
  const row = (kind: string, days: number) => ({ kind, at: at(days) });

  it("opens at the first `paused` row, ignores a re-pause inside it and a stray unpause, and leaves the last pause open", () => {
    tagAc(AC_11);
    const rows = [
      row("unpaused", 1), // nothing open: ends nothing
      row("paused", 2),
      row("stage_changed", 3), // other kinds are skipped
      row("paused", 4), // a re-pause ("Pause them"): no new interval
      row("unpaused", 6),
      row("paused", 9),
    ];
    expect(pauseIntervalsOf(rows)).toEqual([pause(2, 6), pause(9, null)]);
  });

  it("no rows, no pauses", () => {
    tagAc(AC_11);
    expect(pauseIntervalsOf([])).toEqual([]);
  });
});
