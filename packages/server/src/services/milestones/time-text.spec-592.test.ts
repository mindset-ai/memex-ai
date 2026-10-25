// spec-592 t-4 — the time line names the paused days (dec-3 (i), Design & UX § Time):
// "14 days, 11 active · paused 3 days · reopened once", "paused N days" only when N > 0.
// A Done record frozen before this release has no pausedDays and reads as never paused.

import { describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { milestoneTimeText } from "./text.js";

const AC_11 = "mindset-prod/memex-building-itself/specs/spec-592/acs/ac-11";
const AC_23 = "mindset-prod/memex-building-itself/specs/spec-592/acs/ac-23";

describe("milestoneTimeText with paused days", () => {
  it.each([
    [{ elapsedDays: 14, activeDays: 11, reopenCount: 1, pausedDays: 3 }, "14 days, 11 active · paused 3 days · reopened once"],
    [{ elapsedDays: 5, activeDays: 4, reopenCount: 0, pausedDays: 1 }, "5 days, 4 active · paused 1 day"],
    [{ elapsedDays: 30, activeDays: 12, reopenCount: 2, pausedDays: 9 }, "30 days, 12 active · paused 9 days · reopened 2×"],
  ])("%o reads %s", (time, text) => {
    tagAc(AC_11);
    tagAc(AC_23);
    expect(milestoneTimeText(time)).toBe(text);
  });

  it("names no pause when the paused days are 0, or absent (a record frozen before this release)", () => {
    tagAc(AC_11);
    expect(milestoneTimeText({ elapsedDays: 14, activeDays: 11, reopenCount: 1, pausedDays: 0 })).toBe(
      "14 days, 11 active · reopened once",
    );
    expect(milestoneTimeText({ elapsedDays: 14, activeDays: 11, reopenCount: 1 })).toBe("14 days, 11 active · reopened once");
    expect(milestoneTimeText({ elapsedDays: 1, activeDays: 1, reopenCount: 0 })).toBe("1 day, 1 active");
  });
});
