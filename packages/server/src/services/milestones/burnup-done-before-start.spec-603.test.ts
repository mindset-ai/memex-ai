// spec-603 t-5 (spec-592 issue-2): a Spec Done before Start is never counted on the
// burn-up — not while it sits in the milestone, and not after it leaves. Before the fix,
// Done-before-Start was read only from the Spec's live row, so once that row was out of
// reach (moved to another Memex) or no longer Done (untagged, then reopened), the Spec
// counted in scope and done from Start until it left, day 1 no longer matched the
// original plan, and its leaving drew a scope drop.
//
// The rule applied: the original plan holds every member counted at Start (lifecycle.ts,
// specCountedSql), so a Spec that was a member at Start but is not in the plan was Done
// before Start — the same invariant the phase-history branch already used.

import { describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { buildBurnup, type BurnupEventRow, type BurnupSpecRow, type MilestoneBurnup } from "./burnup-series.js";

const AC_4 = "mindset-prod/memex-building-itself/specs/spec-603/acs/ac-4";

const START = new Date("2026-10-01T09:00:00Z");
const NOW = new Date("2026-10-05T12:00:00Z");
const at = (day: number, hour = 12) => new Date(Date.UTC(2026, 9, day, hour));

function left(handle: string, when: Date, from: unknown, specId: string | null = `id-${handle}`): BurnupEventRow {
  return {
    id: `row-${handle}-left`,
    kind: "spec_left",
    specId,
    specHandle: handle,
    fromValue: from,
    toValue: null,
    reason: "moved to another Memex",
    actorName: "Fixture Person",
    createdAt: when,
  };
}

function spec(handle: string, status: string, opts: Partial<BurnupSpecRow> = {}): BurnupSpecRow {
  return { id: `id-${handle}`, handle, title: `Title ${handle}`, status, member: true, doneBeforeStart: false, ...opts };
}

function burnup(plan: string[], specs: BurnupSpecRow[], events: BurnupEventRow[]): MilestoneBurnup {
  return buildBurnup({
    milestone: {
      handle: "ms-1",
      stage: "in_progress",
      startedAt: START,
      targetDate: "2026-10-30",
      doneAt: null,
      originalPlan: { targetDate: "2026-10-20", specs: plan.map((h) => ({ id: `id-${h}`, handle: h })), acs: [] },
    },
    specs,
    events,
    now: NOW,
  });
}

const series = (b: MilestoneBurnup, key: "inScope" | "done") => b.points.map((p) => p[key]);

describe("burn-up: a Spec Done before Start stays uncounted after it leaves (spec-603 t-5)", () => {
  it("moved to another Memex (no live row here): day 1 equals the plan, no drop on the move day", () => {
    tagAc(AC_4);
    const b = burnup(
      ["spec-1"],
      [spec("spec-1", "build")],
      [left("spec-7", at(3), { status: "done", statusChangedAt: "2026-09-20T00:00:00Z", title: "Was done" })],
    );
    expect(b.originalPlan.specCount).toBe(1);
    expect(series(b, "inScope")).toEqual([1, 1, 1, 1, 1]);
    expect(series(b, "done")).toEqual([0, 0, 0, 0, 0]);
    expect(b.drops).toEqual([]);
  });

  it("untagged, then reopened (live row no longer Done): still uncounted", () => {
    tagAc(AC_4);
    const b = burnup(
      ["spec-1"],
      [spec("spec-1", "build"), spec("spec-7", "build", { member: false, doneBeforeStart: false })],
      [left("spec-7", at(3), { status: "done", statusChangedAt: "2026-09-20T00:00:00Z" })],
    );
    expect(series(b, "inScope")).toEqual([1, 1, 1, 1, 1]);
    expect(series(b, "done")).toEqual([0, 0, 0, 0, 0]);
    expect(b.drops).toEqual([]);
  });

  it("a Spec Done before Start that entered AFTER Start (restored) is still judged by its live row", () => {
    tagAc(AC_4);
    const restored: BurnupEventRow = { ...left("spec-8", at(2), null), id: "row-spec-8-restored", kind: "spec_restored", reason: null };
    const b = burnup(["spec-1"], [spec("spec-1", "build"), spec("spec-8", "done", { doneBeforeStart: true })], [restored]);
    expect(series(b, "inScope")).toEqual([1, 1, 1, 1, 1]);
  });

  it("a planned Spec that moves away still counts until it leaves, and drops", () => {
    tagAc(AC_4);
    const b = burnup(
      ["spec-1", "spec-2"],
      [spec("spec-1", "build")],
      [left("spec-2", at(3), { status: "build", title: "Planned" })],
    );
    expect(series(b, "inScope")).toEqual([2, 2, 1, 1, 1]);
    expect(b.drops).toHaveLength(1);
  });
});
