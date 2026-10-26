// spec-591 t-2 — a milestone's elapsed and active time and its reopen count (dec-9),
// worked out from its stage_changed rows on each read: Start → until, less every
// Done → reopen interval. Pure, so the rule is pinned without a database.

import { describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { computeMilestoneTime } from "./done-record.js";

const AC_22 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-22";
const AC_29 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-29";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 9, 1, 9, 0, 0);
const at = (days: number) => new Date(T0 + days * DAY);
const move = (from: string, to: string, days: number) => ({ from, to, at: at(days) });

describe("computeMilestoneTime", () => {
  it("with no reopen, active equals elapsed", () => {
    tagAc(AC_22);
    const t = computeMilestoneTime(at(0), [move("in_progress", "sign_off", 10), move("sign_off", "done", 14)], at(14), []);
    expect(t).toEqual({ elapsedDays: 14, activeDays: 14, reopenCount: 0 });
  });

  it("excludes every Done → reopen interval across two reopens, and counts the reopens", () => {
    tagAc(AC_22);
    tagAc(AC_29);
    const moves = [
      move("in_progress", "sign_off", 5),
      move("sign_off", "done", 10),
      move("done", "sign_off", 13), // 3 days Done
      move("sign_off", "in_progress", 14), // Back to In progress is active time
      move("in_progress", "sign_off", 16),
      move("sign_off", "done", 18),
      move("done", "sign_off", 20), // 2 more days Done
      move("sign_off", "done", 25),
    ];
    expect(computeMilestoneTime(at(0), moves, at(25), [])).toEqual({ elapsedDays: 25, activeDays: 20, reopenCount: 2 });
  });

  it("a live read while Done stops at the current Done: elapsed is Start → the current Done", () => {
    tagAc(AC_22);
    const moves = [move("in_progress", "sign_off", 4), move("sign_off", "done", 6)];
    expect(computeMilestoneTime(at(0), moves, at(9), [])).toEqual({ elapsedDays: 6, activeDays: 6, reopenCount: 0 });
  });

  it("counts whole days, and the moves need not arrive in order", () => {
    tagAc(AC_22);
    const moves = [move("done", "sign_off", 3.5), move("sign_off", "done", 2.25)];
    expect(computeMilestoneTime(at(0), moves, at(4.9), [])).toEqual({ elapsedDays: 4, activeDays: 3, reopenCount: 1 });
  });
});
