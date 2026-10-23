// spec-591 t-1 — the shared sign-off vocabulary (std-50): the ONE stage list (keys and
// labels) the schema CHECK, the server reads and the UI derive from, the new caps and
// refusal codes, the archive cap hoisted out of its two copies, and the DoneRecord shape.

import { describe, it, expect } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  AC_ALREADY_ACCEPTED_CODE,
  AC_NOT_ACCEPTED_CODE,
  ARCHIVE_REASON_MAX_LENGTH,
  COVERS_NOT_MEMBER_CODE,
  EVIDENCE_NOT_AUTHOR_CODE,
  ISSUE_RESOLUTION_REASON_MAX,
  MILESTONE_AC_COVERS_MAX,
  MILESTONE_AC_EVIDENCE_MAX,
  MILESTONE_AC_EXCEPTION_MAX,
  MILESTONE_DONE_CODE,
  MILESTONE_MOVE_REASON_MAX,
  MILESTONE_STAGES,
  REOPEN_NEEDS_REASON_CODE,
  milestoneStageLabel,
  type DoneRecord,
  type MilestoneStage,
} from "./index.js";

const AC_15 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-15";

describe("spec-591: the one milestone stage list", () => {
  it("is Plan, In progress, Sign off, Done, in that order, keyed as the database stores them", () => {
    tagAc(AC_15);
    expect(MILESTONE_STAGES.map((s) => [s.key, s.label])).toEqual([
      ["plan", "Plan"],
      ["in_progress", "In progress"],
      ["sign_off", "Sign off"],
      ["done", "Done"],
    ]);
    const keys: MilestoneStage[] = MILESTONE_STAGES.map((s) => s.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("labels a stage from the list, and shows an unknown key as itself", () => {
    tagAc(AC_15);
    expect(milestoneStageLabel("sign_off")).toBe("Sign off");
    expect(milestoneStageLabel("done")).toBe("Done");
    expect(milestoneStageLabel("in_progress")).toBe("In progress");
    expect(milestoneStageLabel("someday")).toBe("someday");
  });
});

describe("spec-591: sign-off caps and refusal codes", () => {
  it("caps the exception at 1,000, the evidence note at 2,000 and the won't-fix reason like a move reason", () => {
    tagAc(AC_15);
    expect(MILESTONE_AC_EXCEPTION_MAX).toBe(1000);
    expect(MILESTONE_AC_EVIDENCE_MAX).toBe(2000);
    // A won't-fix reason is a one-line "why", the same kind of text as a stage-move or
    // "Move here" reason, so it shares that cap's size.
    expect(ISSUE_RESOLUTION_REASON_MAX).toBe(MILESTONE_MOVE_REASON_MAX);
  });

  it("hoists the archive reason cap (280) into one shared constant", () => {
    tagAc(AC_15);
    expect(ARCHIVE_REASON_MAX_LENGTH).toBe(280);
  });

  it("gives each sign-off refusal its own stable code", () => {
    tagAc(AC_15);
    const codes = [MILESTONE_DONE_CODE, REOPEN_NEEDS_REASON_CODE, COVERS_NOT_MEMBER_CODE, EVIDENCE_NOT_AUTHOR_CODE];
    expect(codes).toEqual(["milestone_done", "reopen_needs_reason", "covers_not_member", "evidence_not_author"]);
  });
});

describe("spec-591 t-3: the acceptance and evidence cap and codes", () => {
  it("bounds one AC's covering Specs at 100, and codes the two acceptance conflicts", () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-591/acs/ac-4");
    tagAc("mindset-prod/memex-building-itself/specs/spec-591/acs/ac-30");
    expect(MILESTONE_AC_COVERS_MAX).toBe(100);
    expect([AC_ALREADY_ACCEPTED_CODE, AC_NOT_ACCEPTED_CODE]).toEqual(["ac_already_accepted", "ac_not_accepted"]);
  });
});

describe("spec-591 dec-10: the DoneRecord shape", () => {
  it("holds what dec-10 names: plan, delivered, won't do, moved, archived elsewhere, issues, ACs, people, target and time", () => {
    tagAc(AC_15);
    const record: DoneRecord = {
      doneAt: "2026-10-24T10:00:00.000Z",
      originalPlan: { targetDate: "2026-10-30", specs: [{ id: "s1", handle: "spec-1" }], acs: [] },
      delivered: [{ id: "s1", handle: "spec-1", title: "One" }],
      wontDo: [{ id: "s2", handle: "spec-2", title: "Two", reason: "Not needed", by: "Fixture person" }],
      moved: [{ id: "s3", handle: "spec-3", title: "Three", toMilestone: "ms-2", reason: "Later" }],
      removed: [],
      archivedElsewhere: [{ id: "s4", handle: "spec-4", title: "Four", reason: null, by: null }],
      issues: {
        settled: [{ issue: "issue-1", onSpec: "spec-1", action: "wont_fix", reason: "Edge case", task: null, spec: null, milestone: null }],
        open: [{ issue: "issue-2", onSpec: "spec-1" }],
      },
      acs: [
        {
          seq: 1,
          statement: "People can sign off",
          acceptedBy: "Fixture person",
          acceptedAt: "2026-10-23T09:00:00.000Z",
          note: "Checked on the demo Memex",
          exception: null,
          coveringSpecs: ["spec-1"],
          evidenceNotes: 2,
        },
      ],
      owner: "Fixture person",
      assignees: ["Fixture member"],
      targetDate: "2026-10-30",
      time: { elapsedDays: 14, activeDays: 11, reopenCount: 1 },
    };
    expect(Object.keys(record).sort()).toEqual(
      [
        "acs",
        "archivedElsewhere",
        "assignees",
        "delivered",
        "doneAt",
        "issues",
        "moved",
        "originalPlan",
        "owner",
        "removed",
        "targetDate",
        "time",
        "wontDo",
      ].sort(),
    );
  });
});
