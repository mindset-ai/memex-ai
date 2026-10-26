// spec-591 t-6 — the server's words for sign-off and Done (text.ts), pure. Every surface
// shows them as sent (s-3 "Server words"): the Sign off callout and Mark done's lines, the
// leftover and Out of scope rows, the issue rows, the AC evidence lines, the Done record's
// headline and rows, the Done tab's row and "Since Done". UTC only, against pinned clocks.

import { describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import type { DoneRecord } from "@memex/shared";
import {
  ALL_SPECS_DONE_TEXT,
  DONE_WHAT_HAPPENS_NOW_TEXT,
  NO_EVIDENCE_TEXT,
  WAITING_ON_VERIFY_TEXT,
  acceptanceLabel,
  coveringSpecText,
  daysEarly,
  doneHeadline,
  doneRecordRows,
  doneSubline,
  doneSummaryTexts,
  evidenceNoteText,
  exceptionText,
  issueDetailText,
  issueStateText,
  markDoneBlockers,
  markDoneHeldLines,
  markDoneSummaryLines,
  markDoneWarningLines,
  milestoneStatusText,
  milestoneTimeText,
  outOfScopeText,
  pauseLine,
  settledIssueLine,
  signOffCallout,
  signOffDeliveredLine,
  sinceDoneText,
} from "./text.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;
const NOW = new Date("2026-10-23T10:00:00Z");

describe("the Sign off callout and Mark done's lines (dec-6)", () => {
  it("names the two blocking counts on one line and the issues on another, never together", () => {
    tagAc(AC(1));
    expect(signOffCallout({ specsNotDone: 2, acsNotAccepted: 1, openIssues: 3 })).toEqual({
      title: "Sign-off is the owner's check that the milestone is really finished.",
      body: "Before Mark done: 2 Specs not Done · 1 milestone AC to accept.",
      advisory: "Also open: 3 issues. These don't block; you'll be warned at Mark done.",
    });
    expect(signOffCallout({ specsNotDone: 1, acsNotAccepted: 0, openIssues: 1 })).toEqual({
      title: "Sign-off is the owner's check that the milestone is really finished.",
      body: "Before Mark done: 1 Spec not Done.",
      advisory: "Also open: 1 issue. These don't block; you'll be warned at Mark done.",
    });
    // Ready even with open issues: they never block.
    expect(signOffCallout({ specsNotDone: 0, acsNotAccepted: 0, openIssues: 2 })).toEqual({
      title: "Ready.",
      body: "Every Spec is Done and every milestone AC is accepted.",
      advisory: "Also open: 2 issues. These don't block; you'll be warned at Mark done.",
    });
  });

  it("writes one line per missing condition, never 'and/or'", () => {
    tagAc(AC(1));
    expect(markDoneBlockers(3, 2)).toEqual(["3 Specs are not Done", "2 milestone ACs are not accepted"]);
    expect(markDoneBlockers(1, 0)).toEqual(["1 Spec is not Done"]);
    expect(markDoneBlockers(0, 1)).toEqual(["1 milestone AC is not accepted"]);
    expect(markDoneBlockers(0, 0)).toEqual([]);
    expect(ALL_SPECS_DONE_TEXT).toBe("All Specs are Done.");
  });
});

describe("leftover, Out of scope and issue rows", () => {
  it("names a pause by who, when and why, and a Verify Spec as waiting (dec-11, ac-26)", () => {
    tagAc(AC(26));
    expect(pauseLine({ byName: "Pat Example", at: new Date("2026-10-20T08:00:00Z"), reason: "Vendor API" }, NOW)).toBe(
      "paused by Pat Example, 20 Oct: Vendor API",
    );
    expect(pauseLine({ byName: null, at: new Date("2025-12-31T23:00:00Z"), reason: "Held" }, NOW)).toBe(
      "paused 31 Dec 2025: Held",
    );
    expect(WAITING_ON_VERIFY_TEXT).toBe("Waiting on verify");
  });

  it("writes Out of scope rows with their reasons", () => {
    tagAc(AC(1));
    expect(outOfScopeText({ kind: "wont_do", reason: "Not needed", by: "A", toMilestone: null })).toBe("Won't do: Not needed");
    expect(outOfScopeText({ kind: "moved", reason: "Next release", by: null, toMilestone: "ms-4" })).toBe("Moved to ms-4: Next release");
    expect(outOfScopeText({ kind: "moved", reason: null, by: null, toMilestone: "ms-4" })).toBe("Moved to ms-4");
    expect(outOfScopeText({ kind: "archived", reason: "Rewritten", by: "Pat Example", toMilestone: null })).toBe(
      "Archived by Pat Example: Rewritten",
    );
    expect(outOfScopeText({ kind: "archived", reason: null, by: null, toMilestone: null })).toBe("Archived elsewhere");
  });

  it("writes an issue row's detail and state", () => {
    tagAc(AC(1));
    expect(issueDetailText("spec-4", "bug")).toBe("on spec-4 · bug");
    expect(issueDetailText("spec-4", null)).toBe("on spec-4");
    const base = { onSpec: "spec-4", reason: null, task: null, spec: null, toMilestone: null };
    expect(issueStateText({ ...base, state: "open" })).toBe("Open");
    expect(issueStateText({ ...base, state: "wont_fix", reason: "Out of support" })).toBe("Won't fix: Out of support");
    expect(issueStateText({ ...base, state: "task", task: "t-3" })).toBe("→ t-3 on spec-4");
    expect(issueStateText({ ...base, state: "spec", spec: "spec-9", toMilestone: "ms-2" })).toBe("→ spec-9 in ms-2");
    expect(issueStateText({ ...base, state: "spec", spec: "spec-9" })).toBe("→ spec-9");
  });
});

describe("a milestone AC's evidence lines (dec-2, ac-10)", () => {
  it("writes each covering Spec with its handle, title, phase and real AC counts, failing ones named (a blank title is left out)", () => {
    tagAc(AC(10));
    const v = (total: number, verified: number, failing: number, failingAcs: string[] = []) => ({
      total,
      verified,
      failing,
      untested: total - verified - failing,
      failingAcs,
    });
    expect(coveringSpecText({ handle: "spec-395", title: "Invoice export", phase: "done", member: true, verification: v(14, 14, 0) })).toBe(
      "From Specs: spec-395 Invoice export · Done · 14 of 14 ACs verified",
    );
    expect(
      coveringSpecText({ handle: "spec-12", title: "Ledger sync", phase: "verify", member: true, verification: v(5, 3, 2, ["ac-2", "ac-4"]) }),
    ).toBe("From Specs: spec-12 Ledger sync · Verify · 3 of 5 ACs verified · 2 failing: ac-2, ac-4");
    expect(coveringSpecText({ handle: "spec-7", title: "Depot map", phase: "build", member: true, verification: v(1, 0, 0) })).toBe(
      "From Specs: spec-7 Depot map · Build · 0 of 1 AC verified",
    );
    expect(coveringSpecText({ handle: "spec-8", title: "  ", phase: "build", member: true, verification: v(0, 0, 0) })).toBe(
      "From Specs: spec-8 · Build · no ACs",
    );
    expect(coveringSpecText({ handle: "spec-9", title: "Old intake form", phase: "build", member: false, verification: null })).toBe(
      "From Specs: spec-9 Old intake form · left the milestone",
    );
  });

  it("writes a note, the empty line, the exception and the acceptance pill", () => {
    tagAc(AC(10));
    expect(evidenceNoteText({ authorName: "Pat Example", createdAt: new Date("2026-10-21T12:00:00Z"), body: "See https://x.test" }, NOW)).toBe(
      "Added by Pat Example, 21 Oct: See https://x.test",
    );
    expect(evidenceNoteText({ authorName: null, createdAt: new Date("2026-10-21T12:00:00Z"), body: "Seen" }, NOW)).toBe(
      "Added 21 Oct: Seen",
    );
    expect(NO_EVIDENCE_TEXT).toBe("No evidence yet. The owner accepts it.");
    expect(exceptionText("Cards only")).toBe("Exception: Cards only");
    expect(exceptionText(null)).toBeNull();
    expect(acceptanceLabel("open")).toBe("Open");
    expect(acceptanceLabel("accepted")).toBe("Accepted");
    expect(acceptanceLabel("accepted_with_exception")).toBe("Accepted with exception");
  });
});

describe("time, the Done record's words and the Done tab row (dec-9, dec-10)", () => {
  const record: DoneRecord = {
    doneAt: "2026-10-24T09:00:00.000000Z",
    originalPlan: {
      targetDate: "2026-10-27",
      specs: [{ id: "a", handle: "spec-1" }, { id: "b", handle: "spec-2" }, { id: "c", handle: "spec-3" }],
      acs: [{ id: "x", statement: "Pay by card" }],
    },
    delivered: [
      { id: "a", handle: "spec-1", title: "One" },
      { id: "d", handle: "spec-4", title: "Four" },
    ],
    doneBeforeStart: [],
    wontDo: [{ id: "b", handle: "spec-2", title: "Two", reason: "Dropped", by: "Pat Example" }],
    moved: [{ id: "c", handle: "spec-3", title: "Three", toMilestone: "ms-9", reason: "Later" }],
    removed: [],
    archivedElsewhere: [],
    issues: {
      settled: [
        { issue: "issue-2", onSpec: "spec-1", action: "task", reason: null, task: "t-4", spec: null, milestone: null },
        { issue: "issue-3", onSpec: "spec-1", action: "spec", reason: null, task: null, spec: "spec-8", milestone: "ms-9" },
      ],
      open: [{ issue: "issue-5", onSpec: "spec-4" }],
    },
    acs: [
      {
        seq: 1,
        statement: "Pay by card",
        acceptedBy: "Pat Example",
        acceptedAt: "2026-10-23T08:00:00.000Z",
        note: null,
        exception: "Amex later",
        coveringSpecs: ["spec-1"],
        evidenceNotes: 1,
      },
    ],
    owner: "Pat Example",
    assignees: ["Sam Example", "Lee Example"],
    targetDate: "2026-10-27",
    time: { elapsedDays: 14, activeDays: 11, reopenCount: 1 },
  };

  it("reads time as elapsed, active and reopens", () => {
    tagAc(AC(6));
    expect(milestoneTimeText({ elapsedDays: 14, activeDays: 11, reopenCount: 1 })).toBe("14 days, 11 active · reopened once");
    expect(milestoneTimeText({ elapsedDays: 1, activeDays: 1, reopenCount: 0 })).toBe("1 day, 1 active");
    expect(milestoneTimeText({ elapsedDays: 20, activeDays: 9, reopenCount: 3 })).toBe("20 days, 9 active · reopened 3×");
  });

  it("writes the headline against the target, and the sub-line", () => {
    tagAc(AC(6));
    const at = new Date(record.doneAt);
    expect(daysEarly("2026-10-27", at)).toBe(3);
    expect(doneHeadline("Card payments", at, "2026-10-27")).toBe("Card payments delivered 24 Oct 2026, 3 days before target");
    expect(doneHeadline("Card payments", at, "2026-10-23")).toBe("Card payments delivered 24 Oct 2026, 1 day after target");
    expect(doneHeadline("Card payments", at, "2026-10-24")).toBe("Card payments delivered 24 Oct 2026, on its target date");
    expect(doneSubline(record)).toBe("Original plan 3 · added 1 · delivered 2 · 1 won't do · 1 moved");
    expect(doneSubline({ ...record, archivedElsewhere: [{ id: "e", handle: "spec-5", title: "Five", reason: null, by: null }] })).toBe(
      "Original plan 3 · added 2 · delivered 2 · 1 won't do · 1 moved · 1 archived elsewhere",
    );
  });

  it("writes the record's rows: timeline, scope, descoped, issues, acceptance and people", () => {
    tagAc(AC(6));
    const rows = doneRecordRows(record, {
      startedAt: new Date("2026-10-10T09:00:00Z"),
      moves: [
        { from: "in_progress", to: "sign_off", at: new Date("2026-10-18T09:00:00Z"), reason: null, by: "Pat Example" },
        { from: "sign_off", to: "done", at: new Date("2026-10-20T09:00:00Z"), reason: null, by: "Pat Example" },
        { from: "done", to: "sign_off", at: new Date("2026-10-23T09:00:00Z"), reason: "A late bug", by: "Sam Example" },
        { from: "sign_off", to: "done", at: new Date("2026-10-24T09:00:00Z"), reason: null, by: "Pat Example" },
      ],
    });
    expect(rows).toEqual({
      timeline: [
        "Started 10 Oct 2026 → done 24 Oct 2026",
        "14 days, 11 active · reopened once",
        "First marked done 20 Oct 2026",
        "Reopened 23 Oct 2026 by Sam Example: A late bug",
      ],
      scope: ["Original plan: 3 Specs · 1 AC · target 27 Oct 2026", "Added: spec-4"],
      descoped: ["spec-2 · Won't do: Dropped", "spec-3 · Moved to ms-9: Later"],
      issues: ["issue-2 on spec-1 · → t-4 on spec-1", "issue-3 on spec-1 · → spec-8 in ms-9", "Left open: issue-5 on spec-4"],
      acceptance: ["ac-1: Pay by card · Accepted with exception by Pat Example, 23 Oct 2026: Amex later"],
      people: ["Owner: Pat Example", "Built by: Sam Example, Lee Example"],
    });
    expect(DONE_WHAT_HAPPENS_NOW_TEXT).toBe(
      "This milestone is on the Done tab of the Milestones page. Its tag stays on its Specs, so the board filter and this record keep working.",
    );
  });

  it("says so when there is nothing in a row", () => {
    tagAc(AC(6));
    const empty: DoneRecord = {
      ...record,
      originalPlan: { ...record.originalPlan, specs: [{ id: "a", handle: "spec-1" }] },
      delivered: [{ id: "a", handle: "spec-1", title: "One" }],
      wontDo: [],
      moved: [],
      issues: { settled: [], open: [] },
      acs: [],
      owner: null,
      assignees: [],
    };
    const rows = doneRecordRows(empty, { startedAt: new Date("2026-10-10T09:00:00Z"), moves: [] });
    expect(rows.scope).toEqual(["Original plan: 1 Spec · 1 AC · target 27 Oct 2026", "Nothing added"]);
    expect(rows.descoped).toEqual(["Nothing descoped"]);
    expect(rows.issues).toEqual(["No issues"]);
    expect(rows.acceptance).toEqual(["No milestone ACs"]);
    expect(rows.people).toEqual(["Owner: none"]);
  });

  it("writes the Done tab row's words from its counts", () => {
    tagAc(AC(25));
    expect(
      doneSummaryTexts({ planned: 4, delivered: 3, wontDo: 1, moved: 0, removed: 0, archivedElsewhere: 0, exceptions: 2, reopenCount: 1, daysEarly: -2, targetDate: "2026-10-22" }),
    ).toEqual({
      summaryText: "Planned 4 · delivered 3 · 1 won't do · 0 moved",
      exceptionsText: "2 exceptions",
      reopenedText: "reopened once",
      targetText: "2 days late",
      targetLine: "Target 22 Oct 2026 · 2 days late",
    });
    expect(
      doneSummaryTexts({ planned: 1, delivered: 1, wontDo: 0, moved: 0, removed: 0, archivedElsewhere: 1, exceptions: 0, reopenCount: 0, daysEarly: 0, targetDate: "2026-10-24" }),
    ).toEqual({
      summaryText: "Planned 1 · delivered 1 · 0 won't do · 0 moved · 1 archived elsewhere",
      exceptionsText: null,
      reopenedText: null,
      targetText: "On target",
      targetLine: "Target 24 Oct 2026 · On target",
    });
    expect(milestoneStatusText({ stage: "done", countedSpecs: 1, targetDate: "2026-10-27", doneAt: new Date(record.doneAt) }, NOW)).toBe(
      "Done 24 Oct 2026",
    );
  });

  it("writes the Done tab row's one target line from the record's target, or says there is none (t-13)", () => {
    tagAc(AC(25));
    const counts = { planned: 3, delivered: 3, wontDo: 0, moved: 0, removed: 0, archivedElsewhere: 0, exceptions: 0, reopenCount: 0 };
    expect(doneSummaryTexts({ ...counts, daysEarly: -2, targetDate: "2026-10-30" }).targetLine).toBe("Target 30 Oct 2026 · 2 days late");
    expect(doneSummaryTexts({ ...counts, daysEarly: 1, targetDate: "2027-01-05" }).targetLine).toBe("Target 5 Jan 2027 · 1 day early");
    expect(doneSummaryTexts({ ...counts, daysEarly: 0, targetDate: "2026-10-24" }).targetLine).toBe("Target 24 Oct 2026 · On target");
    expect(doneSummaryTexts({ ...counts, daysEarly: 0, targetDate: null }).targetLine).toBe("No target date");
  });

  it("names planned Specs removed by a plain tag removal, counted only when there are any (dec-15, ac-35)", () => {
    tagAc(AC(35));
    const removed: DoneRecord["removed"] = [
      { id: "e", handle: "spec-5", title: "Five", reason: "Not this release", by: "Sam Example" },
      { id: "f", handle: "spec-6", title: "Six", reason: null, by: null },
    ];
    const withRemoved: DoneRecord = {
      ...record,
      originalPlan: { ...record.originalPlan, specs: [...record.originalPlan.specs, { id: "e", handle: "spec-5" }, { id: "f", handle: "spec-6" }] },
      removed,
    };
    expect(outOfScopeText({ kind: "removed", reason: "Not this release", by: "Sam Example", toMilestone: null })).toBe(
      "Removed: Not this release",
    );
    expect(outOfScopeText({ kind: "removed", reason: null, by: null, toMilestone: null })).toBe("Removed");
    expect(doneSubline(withRemoved)).toBe("Original plan 5 · added 1 · delivered 2 · 1 won't do · 1 moved · 2 removed");
    expect(doneSubline({ ...withRemoved, archivedElsewhere: [{ id: "g", handle: "spec-7", title: "Seven", reason: null, by: null }] })).toBe(
      "Original plan 5 · added 2 · delivered 2 · 1 won't do · 1 moved · 2 removed · 1 archived elsewhere",
    );
    expect(doneSubline(record)).not.toContain("removed");
    const rows = doneRecordRows(withRemoved, { startedAt: new Date("2026-10-10T09:00:00Z"), moves: [] });
    expect(rows.descoped).toEqual([
      "spec-2 · Won't do: Dropped",
      "spec-3 · Moved to ms-9: Later",
      "spec-5 · Removed: Not this release",
      "spec-6 · Removed",
    ]);
    const counts = { planned: 4, delivered: 2, wontDo: 0, moved: 1, archivedElsewhere: 0, exceptions: 0, reopenCount: 0, daysEarly: 1, targetDate: "2026-10-25" };
    expect(doneSummaryTexts({ ...counts, removed: 1 }).summaryText).toBe("Planned 4 · delivered 2 · 0 won't do · 1 moved · 1 removed");
    expect(doneSummaryTexts({ ...counts, removed: 1, archivedElsewhere: 2 }).summaryText).toBe(
      "Planned 4 · delivered 2 · 0 won't do · 1 moved · 1 removed · 2 archived elsewhere",
    );
    expect(doneSummaryTexts({ ...counts, removed: 0 }).summaryText).toBe("Planned 4 · delivered 2 · 0 won't do · 1 moved");
  });

  it("writes Sign off's delivered line with the same counts as the Done record's sub-line (dec-15)", () => {
    tagAc(AC(6));
    const removed: DoneRecord["removed"] = [{ id: "e", handle: "spec-5", title: "Five", reason: null, by: null }];
    const archived: DoneRecord["archivedElsewhere"] = [{ id: "g", handle: "spec-7", title: "Seven", reason: null, by: null }];
    for (const r of [record, { ...record, removed }, { ...record, removed, archivedElsewhere: archived }]) {
      const line = signOffDeliveredLine({
        delivered: r.delivered.length,
        wontDo: r.wontDo.length,
        moved: r.moved.length,
        removed: r.removed.length,
        archivedElsewhere: r.archivedElsewhere.length,
      });
      expect(doneSubline(r).endsWith(line.replace(/^Delivered/, "delivered"))).toBe(true);
    }
    expect(signOffDeliveredLine({ delivered: 2, wontDo: 1, moved: 1, removed: 0, archivedElsewhere: 0 })).toBe(
      "Delivered 2 · 1 won't do · 1 moved",
    );
    expect(signOffDeliveredLine({ delivered: 2, wontDo: 0, moved: 0, removed: 1, archivedElsewhere: 2 })).toBe(
      "Delivered 2 · 0 won't do · 0 moved · 1 removed · 2 archived elsewhere",
    );
  });

  it("flags what changed since Done, bounded (ac-23)", () => {
    tagAc(AC(23));
    expect(sinceDoneText([], 0)).toBeNull();
    expect(
      sinceDoneText(
        [
          { kind: "reopened", spec: "spec-436" },
          { kind: "raised", spec: "spec-430", issue: "issue-9" },
          { kind: "reopened", spec: "spec-436" },
        ],
        3,
      ),
    ).toBe("Since Done: spec-436 reopened · issue-9 raised on spec-430");
    expect(sinceDoneText([{ kind: "raised", spec: "spec-1", issue: "issue-1" }], 4)).toBe(
      "Since Done: issue-1 raised on spec-1 · and 3 more",
    );
  });
});

describe("Mark done's confirm dialog: summary, warning and held lines (dec-6)", () => {
  const counts = {
    specsDone: 12,
    acs: 2,
    acsAccepted: 2,
    acsWithException: 1,
    wontDo: 1,
    moved: 1,
    removed: 0,
    archivedElsewhere: 0,
    settledIssues: [] as string[],
  };

  it("summarises Specs Done, ACs accepted, won't do, moved, then the optional counts and each settled issue (ac-5)", () => {
    tagAc(AC(5));
    const settled = settledIssueLine({ issue: "issue-2", detail: "on spec-430 · bug", stateText: "Won't fix: Cosmetic" });
    expect(settled).toBe("issue-2 on spec-430 · bug: Won't fix: Cosmetic");
    expect(markDoneSummaryLines({ ...counts, settledIssues: [settled] })).toEqual([
      "12 Specs Done",
      "2 milestone ACs accepted, 1 with an exception",
      "1 won't do",
      "1 moved",
      "issue-2 on spec-430 · bug: Won't fix: Cosmetic",
    ]);
    expect(markDoneSummaryLines({ ...counts, specsDone: 1, acsAccepted: 1, acs: 1, acsWithException: 0, removed: 2, archivedElsewhere: 1 })).toEqual([
      "1 Spec Done",
      "1 milestone AC accepted",
      "1 won't do",
      "1 moved",
      "2 removed",
      "1 archived elsewhere",
    ]);
    // No ACs: no accepted line (the warning says so instead).
    expect(markDoneSummaryLines({ ...counts, acs: 0, acsAccepted: 0, acsWithException: 0 })).toEqual([
      "12 Specs Done",
      "1 won't do",
      "1 moved",
    ]);
  });

  it("names each open issue and its Spec, and the no-ACs line, as the hard warning (ac-14)", () => {
    tagAc(AC(14));
    const open = [
      { issue: "issue-2", onSpec: "spec-11", title: "Retry banner flickers" },
      { issue: "issue-1", onSpec: "spec-12", title: "Export is slow" },
    ];
    expect(markDoneWarningLines(open, false)).toEqual({
      lead: "2 issues are still open and will be left open:",
      items: ["issue-2 on spec-11: Retry banner flickers", "issue-1 on spec-12: Export is slow"],
      tail: "They stay open and are listed on the record.",
      noAcs: null,
    });
    expect(markDoneWarningLines(open.slice(0, 1), true)).toEqual({
      lead: "1 issue is still open and will be left open:",
      items: ["issue-2 on spec-11: Retry banner flickers"],
      tail: "They stay open and are listed on the record.",
      noAcs: "This milestone has no ACs: nothing was accepted",
    });
    expect(markDoneWarningLines([], true)).toEqual({
      lead: null,
      items: [],
      tail: null,
      noAcs: "This milestone has no ACs: nothing was accepted",
    });
    expect(markDoneWarningLines([], false)).toBeNull();
  });

  it("says what holds Mark done when the confirm read finds it held (ac-5)", () => {
    tagAc(AC(5));
    expect(
      markDoneHeldLines({
        handle: "ms-4",
        stage: "sign_off",
        specsNotDone: [{ handle: "spec-12", title: "Spec title 12" }],
        acsNotAccepted: [{ seq: 2, statement: "Statement 2" }],
      }),
    ).toEqual(["spec-12 Spec title 12 is not Done", "ac-2 Statement 2 is not accepted"]);
    expect(markDoneHeldLines({ handle: "ms-4", stage: "done", specsNotDone: [], acsNotAccepted: [] })).toEqual([
      "ms-4 is no longer in Sign off",
    ]);
    expect(markDoneHeldLines({ handle: "ms-4", stage: "sign_off", specsNotDone: [], acsNotAccepted: [] })).toEqual([]);
  });
});
