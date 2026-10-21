// spec-590 t-7 — the milestone status and fact strings (text.ts), pure.
//
// These are the words every surface renders unchanged (ac-19): the Milestones page,
// the milestone page, the MCP read and REST all take them from text.ts. So they are
// pinned here once, against a pinned clock, and in more than one process time zone:
// dec-6 fixes a target to a calendar date in GMT, so the answer at a given instant
// must not move with the reader's (or the server's) clock.

import { afterEach, describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  DONE_BEFORE_START_TEXT,
  daysToTarget,
  formatDaysToTarget,
  formatOriginalPlan,
  formatPlanWarning,
  formatScope,
  formatSpecsBreakdown,
  formatTargetLabel,
  milestoneStartBlockers,
  milestoneStatusText,
} from "./text.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-590";
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;

const ORIGINAL_TZ = process.env.TZ;
afterEach(() => {
  // std-37: restore the global this file replaced.
  if (ORIGINAL_TZ === undefined) delete process.env.TZ;
  else process.env.TZ = ORIGINAL_TZ;
});

describe("days to target, in UTC calendar days (dec-6)", () => {
  it("counts whole UTC calendar days, whatever the instant within the day", () => {
    tagAc(AC(19));
    tagAc(AC(6));
    expect(daysToTarget("2026-10-30", new Date("2026-10-20T00:00:00Z"))).toBe(10);
    expect(daysToTarget("2026-10-30", new Date("2026-10-20T23:59:59Z"))).toBe(10);
    expect(daysToTarget("2026-10-30", new Date("2026-10-30T00:00:00Z"))).toBe(0);
    expect(daysToTarget("2026-10-30", new Date("2026-10-30T23:59:59.999Z"))).toBe(0);
    expect(daysToTarget("2026-10-30", new Date("2026-10-31T00:00:00Z"))).toBe(-1);
  });

  for (const tz of ["Pacific/Auckland", "America/Los_Angeles", "UTC"]) {
    it(`gives the same answer at the UTC midnight boundary with the process in ${tz}`, () => {
      tagAc(AC(19));
      process.env.TZ = tz;
      // One minute before UTC midnight on the target day: in Auckland it is already the
      // next morning, so a local-calendar reading would say "Overdue by 1 day".
      const lateOnTheDay = new Date("2026-10-30T23:59:00Z");
      // One minute after UTC midnight: in Los Angeles it is still the day before, so a
      // local-calendar reading would say "1 day to target".
      const earlyOnTheDay = new Date("2026-10-30T00:01:00Z");
      const justAfter = new Date("2026-10-31T00:01:00Z");
      expect(milestoneStatusText(inProgress("2026-10-30"), lateOnTheDay)).toBe("Due today");
      expect(milestoneStatusText(inProgress("2026-10-30"), earlyOnTheDay)).toBe("Due today");
      expect(milestoneStatusText(inProgress("2026-10-30"), justAfter)).toBe("Overdue by 1 day");
      expect(milestoneStatusText(inProgress("2026-11-02"), lateOnTheDay)).toBe("3 days to target");
    });
  }
});

function inProgress(targetDate: string) {
  return { stage: "in_progress" as const, countedSpecs: 3, targetDate };
}

describe("status text", () => {
  it("in progress: N days to target, Due today, Overdue by N days", () => {
    tagAc(AC(19));
    tagAc(AC(7));
    expect(formatDaysToTarget(12)).toBe("12 days to target");
    expect(formatDaysToTarget(1)).toBe("1 day to target");
    expect(formatDaysToTarget(0)).toBe("Due today");
    expect(formatDaysToTarget(-1)).toBe("Overdue by 1 day");
    expect(formatDaysToTarget(-9)).toBe("Overdue by 9 days");
  });

  it("in Plan: Ready to start, No Specs yet, Needs a target date — the missing Spec first", () => {
    tagAc(AC(19));
    tagAc(AC(7));
    const now = new Date("2026-10-20T12:00:00Z");
    expect(milestoneStatusText({ stage: "plan", countedSpecs: 2, targetDate: "2026-11-01" }, now)).toBe(
      "Ready to start",
    );
    expect(milestoneStatusText({ stage: "plan", countedSpecs: 0, targetDate: "2026-11-01" }, now)).toBe(
      "No Specs yet",
    );
    expect(milestoneStatusText({ stage: "plan", countedSpecs: 2, targetDate: null }, now)).toBe(
      "Needs a target date",
    );
    // Neither: one status line, so the first missing condition wins — the Spec, as the
    // Start box lists it first (Design § Plan).
    expect(milestoneStatusText({ stage: "plan", countedSpecs: 0, targetDate: null }, now)).toBe(
      "No Specs yet",
    );
  });

  it("an in-progress milestone never reads as Plan (the target is required once started)", () => {
    tagAc(AC(19));
    // The CHECK makes a started milestone without a target impossible; if one is ever
    // read, the status says so rather than inventing a number.
    expect(
      milestoneStatusText({ stage: "in_progress", countedSpecs: 1, targetDate: null }, new Date()),
    ).toBe("No target date");
  });

  it("Start blockers: each missing condition is its own line, Spec first, never 'and/or'", () => {
    tagAc(AC(6));
    expect(milestoneStartBlockers({ countedSpecs: 0, targetDate: null })).toEqual([
      "Add at least one Spec",
      "Set a target date",
    ]);
    expect(milestoneStartBlockers({ countedSpecs: 0, targetDate: "2026-11-01" })).toEqual([
      "Add at least one Spec",
    ]);
    expect(milestoneStartBlockers({ countedSpecs: 1, targetDate: null })).toEqual(["Set a target date"]);
    expect(milestoneStartBlockers({ countedSpecs: 1, targetDate: "2026-11-01" })).toEqual([]);
  });
});

describe("the target label", () => {
  it("reads Due <day> <month>, with the year only when it is not this UTC year, or No date", () => {
    tagAc(AC(19));
    const now = new Date("2026-10-20T12:00:00Z");
    expect(formatTargetLabel("2026-10-30", now)).toBe("Due 30 Oct");
    expect(formatTargetLabel("2027-01-04", now)).toBe("Due 4 Jan 2027");
    expect(formatTargetLabel(null, now)).toBe("No date");
    process.env.TZ = "Pacific/Auckland";
    expect(formatTargetLabel("2026-10-30", new Date("2026-12-31T23:30:00Z"))).toBe("Due 30 Oct");
  });
});

describe("fact strings", () => {
  it("the Specs-done breakdown names only what is there, and the done-earlier part says it is not counted", () => {
    tagAc(AC(14));
    tagAc(AC(6));
    expect(formatSpecsBreakdown({ inVerify: 1, inBuild: 2, notStarted: 3, doneEarlier: 1 })).toBe(
      "1 in Verify · 2 in Build · 3 not started · 1 done earlier, not counted",
    );
    expect(formatSpecsBreakdown({ inVerify: 0, inBuild: 2, notStarted: 0, doneEarlier: 0 })).toBe(
      "2 in Build",
    );
    expect(formatSpecsBreakdown({ inVerify: 0, inBuild: 0, notStarted: 0, doneEarlier: 0 })).toBe("");
    expect(DONE_BEFORE_START_TEXT).toBe("Done before this milestone started, not counted");
  });

  it("scope against the original plan", () => {
    tagAc(AC(6));
    expect(formatScope(0, 0)).toBe("Same as the original plan");
    expect(formatScope(2, 1)).toBe("+2 / −1 against the original plan");
    expect(formatScope(1, 0)).toBe("+1 / −0 against the original plan");
  });

  it("the original plan is never bare: date, Specs, ACs and target", () => {
    tagAc(AC(6));
    expect(
      formatOriginalPlan({
        recordedAt: new Date("2026-10-20T23:30:00Z"),
        specCount: 4,
        acCount: 1,
        targetDate: "2026-11-30",
      }),
    ).toBe("Original plan · recorded 20 Oct 2026, when the milestone started · 4 Specs · 1 AC · target 30 Nov 2026");
    process.env.TZ = "Pacific/Auckland";
    expect(
      formatOriginalPlan({
        recordedAt: new Date("2026-10-20T23:30:00Z"),
        specCount: 1,
        acCount: 0,
        targetDate: "2026-11-30",
      }),
    ).toBe("Original plan · recorded 20 Oct 2026, when the milestone started · 1 Spec · 0 ACs · target 30 Nov 2026");
  });

  it("the Plan warning names the count and points at Start milestone", () => {
    tagAc(AC(13));
    expect(formatPlanWarning(1)).toBe(
      "1 Spec is already in Build or Verify while this milestone is in Plan. Start milestone to record the plan.",
    );
    expect(formatPlanWarning(3)).toBe(
      "3 Specs are already in Build or Verify while this milestone is in Plan. Start milestone to record the plan.",
    );
  });
});
