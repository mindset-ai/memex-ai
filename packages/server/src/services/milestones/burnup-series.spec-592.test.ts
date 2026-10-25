// spec-592 t-6 (dec-1, dec-4; ac-6, ac-13) — the burn-up series rules, table-driven, without
// a database (burnup-series.ts is pure). Each case is a milestone started 1 Oct 2026 09:00Z,
// read on 5 Oct 12:00Z unless it says otherwise, so the points are 1..5 Oct.
//
// TAGGED with tagAc → emits to the PROD memex.

import { describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  buildBurnup,
  type BurnupEventKind,
  type BurnupEventRow,
  type BurnupInput,
  type BurnupSpecRow,
  type MilestoneBurnup,
} from "./burnup-series.js";

const AC6 = "mindset-prod/memex-building-itself/specs/spec-592/acs/ac-6";
const AC13 = "mindset-prod/memex-building-itself/specs/spec-592/acs/ac-13";

const START = new Date("2026-10-01T09:00:00Z");
const NOW = new Date("2026-10-05T12:00:00Z");
const at = (day: number, hour = 12) => new Date(Date.UTC(2026, 9, day, hour));

let rowSeq = 0;
function ev(
  kind: BurnupEventKind,
  when: Date,
  spec: string | null,
  extra: { from?: unknown; to?: unknown; reason?: string; by?: string; specId?: string | null } = {},
): BurnupEventRow {
  rowSeq += 1;
  return {
    id: `row-${String(rowSeq).padStart(4, "0")}`,
    kind,
    specId: extra.specId === undefined ? (spec ? `id-${spec}` : null) : extra.specId,
    specHandle: spec,
    fromValue: extra.from ?? null,
    toValue: extra.to ?? null,
    reason: extra.reason ?? null,
    actorName: extra.by ?? "Fixture Person",
    createdAt: when,
  };
}
const phase = (spec: string, when: Date, from: string, to: string) =>
  ev("spec_phase_changed", when, spec, { from: { phase: from }, to: { phase: to } });
const stage = (when: Date, from: string, to: string) => ev("stage_changed", when, null, { from: { stage: from }, to: { stage: to } });

function spec(handle: string, status = "build", opts: Partial<BurnupSpecRow> = {}): BurnupSpecRow {
  return { id: `id-${handle}`, handle, title: `Title ${handle}`, status, member: true, doneBeforeStart: false, ...opts };
}

function burnup(opts: {
  plan: string[];
  specs: BurnupSpecRow[];
  events?: BurnupEventRow[];
  now?: Date;
  target?: string;
  stage?: BurnupInput["milestone"]["stage"];
  doneAt?: Date | null;
}): MilestoneBurnup {
  return buildBurnup({
    milestone: {
      handle: "ms-1",
      stage: opts.stage ?? "in_progress",
      startedAt: START,
      targetDate: opts.target ?? "2026-10-30",
      doneAt: opts.doneAt ?? null,
      originalPlan: {
        targetDate: "2026-10-20",
        specs: opts.plan.map((h) => ({ id: `id-${h}`, handle: h })),
        acs: [],
      },
    },
    specs: opts.specs,
    events: opts.events ?? [],
    now: opts.now ?? NOW,
  });
}

const series = (b: MilestoneBurnup, key: "inScope" | "reachedVerify" | "done") => b.points.map((p) => p[key]);

describe("spec-592 t-6: the burn-up series (pure)", () => {
  it.each([
    {
      name: "joins and leaves move scope on their day; a drop names the Spec and its reason",
      plan: ["spec-1", "spec-2"],
      specs: [spec("spec-1"), spec("spec-2", "build", { member: false }), spec("spec-3")],
      events: [ev("spec_joined", at(2), "spec-3"), ev("spec_left", at(3), "spec-2", { reason: "Not needed" })],
      inScope: [2, 3, 2, 2, 2],
    },
    {
      name: "archive takes a Spec out and restore puts it back",
      plan: ["spec-1", "spec-2"],
      specs: [spec("spec-1"), spec("spec-2")],
      events: [ev("spec_archived", at(2), "spec-2", { reason: "Folded in" }), ev("spec_restored", at(4), "spec-2")],
      inScope: [2, 1, 1, 2, 2],
    },
    {
      name: "a Spec Done before Start is left out (the done-before-start rule)",
      plan: ["spec-1"],
      specs: [spec("spec-1"), spec("spec-2", "done", { doneBeforeStart: true })],
      events: [],
      inScope: [1, 1, 1, 1, 1],
    },
    {
      name: "a Spec Done before Start counts from the day it is reopened, as the progress meters do",
      plan: ["spec-1"],
      specs: [spec("spec-1"), spec("spec-2", "build")],
      events: [phase("spec-2", at(3), "done", "build")],
      inScope: [1, 1, 2, 2, 2],
    },
    {
      name: "a Spec that joins Done before Start is left out",
      plan: ["spec-1"],
      specs: [spec("spec-1"), spec("spec-2", "done", { doneBeforeStart: true })],
      events: [ev("spec_joined", at(2), "spec-2")],
      inScope: [1, 1, 1, 1, 1],
    },
  ])("scope: $name", ({ plan, specs, events, inScope }) => {
    tagAc(AC6);
    tagAc(AC13);
    expect(series(burnup({ plan, specs, events }), "inScope")).toEqual(inScope);
  });

  it.each([
    {
      name: "Verify → Build drops off Reached Verify on the day it moved",
      specs: [spec("spec-1", "build")],
      events: [phase("spec-1", at(2), "build", "verify"), phase("spec-1", at(4), "verify", "build")],
      reachedVerify: [0, 1, 1, 0, 0],
      done: [0, 0, 0, 0, 0],
    },
    {
      name: "a reopened Done Spec drops off Done (and Reached Verify) the same way",
      specs: [spec("spec-1", "build")],
      events: [phase("spec-1", at(2), "verify", "done"), phase("spec-1", at(3), "done", "build")],
      reachedVerify: [1, 1, 0, 0, 0],
      done: [0, 1, 0, 0, 0],
    },
    {
      name: "before its first recorded change a Spec is in that change's `from`",
      specs: [spec("spec-1", "done")],
      events: [phase("spec-1", at(4), "verify", "done")],
      reachedVerify: [1, 1, 1, 1, 1],
      done: [0, 0, 0, 1, 1],
    },
    {
      name: "with no recorded change a Spec is in its current status",
      specs: [spec("spec-1", "verify")],
      events: [],
      reachedVerify: [1, 1, 1, 1, 1],
      done: [0, 0, 0, 0, 0],
    },
    {
      name: "a change late in a day counts for that day (the state at its end)",
      specs: [spec("spec-1", "verify")],
      events: [phase("spec-1", at(2, 23), "build", "verify")],
      reachedVerify: [0, 1, 1, 1, 1],
      done: [0, 0, 0, 0, 0],
    },
  ])("phase: $name", ({ specs, events, reachedVerify, done }) => {
    tagAc(AC6);
    tagAc(AC13);
    const b = burnup({ plan: specs.map((s) => s.handle), specs, events });
    expect(series(b, "reachedVerify")).toEqual(reachedVerify);
    expect(series(b, "done")).toEqual(done);
  });

  it.each([
    {
      name: "with recorded changes, from its join in the first change's `from`",
      events: [ev("spec_joined", at(2), "spec-2"), phase("spec-2", at(4), "verify", "done")],
      status: "done",
      inScope: [1, 2, 2, 2, 2],
      reachedVerify: [0, 1, 1, 1, 1],
      done: [0, 0, 0, 1, 1],
    },
    {
      name: "without recorded changes, from its join in its current status",
      events: [ev("spec_joined", at(3), "spec-2")],
      status: "verify",
      inScope: [1, 1, 2, 2, 2],
      reachedVerify: [0, 0, 1, 1, 1],
      done: [0, 0, 0, 0, 0],
    },
  ])("a Spec that joined mid-milestone: $name", ({ events, status, inScope, reachedVerify, done }) => {
    tagAc(AC6);
    tagAc(AC13);
    const b = burnup({ plan: ["spec-1"], specs: [spec("spec-1", "build"), spec("spec-2", status)], events });
    expect(series(b, "inScope")).toEqual(inScope);
    expect(series(b, "reachedVerify")).toEqual(reachedVerify);
    expect(series(b, "done")).toEqual(done);
  });

  it.each([
    {
      name: "with no later recorded change, a rejoining Spec is in its current status",
      events: [
        phase("spec-1", at(1), "draft", "build"),
        ev("spec_left", at(2), "spec-1"),
        ev("spec_joined", at(4), "spec-1"),
      ],
      inScope: [1, 0, 0, 1, 1],
      reachedVerify: [0, 0, 0, 1, 1],
      current: { inScope: 1, reachedVerify: 1, done: 0 },
    },
    {
      name: "with a later recorded change, a rejoining Spec is in that change's `from`",
      events: [
        phase("spec-1", at(1), "draft", "build"),
        ev("spec_left", at(2), "spec-1"),
        ev("spec_joined", at(3), "spec-1"),
        phase("spec-1", at(5, 10), "done", "verify"),
      ],
      inScope: [1, 0, 1, 1, 1],
      reachedVerify: [0, 0, 1, 1, 1],
      current: { inScope: 1, reachedVerify: 1, done: 0 },
    },
  ])("a Spec that leaves and rejoins: $name (its moves while out are not recorded)", ({ events, inScope, reachedVerify, current }) => {
    tagAc(AC6);
    tagAc(AC13);
    const b = burnup({ plan: ["spec-1"], specs: [spec("spec-1", "verify")], events });
    expect(series(b, "inScope")).toEqual(inScope);
    expect(series(b, "reachedVerify")).toEqual(reachedVerify);
    // The page's meters read the Spec's current status; the last point agrees with them.
    expect(b.current).toEqual(current);
  });

  it("a Spec that joins already Done and is reopened later counts from its join", () => {
    tagAc(AC6);
    tagAc(AC13);
    const b = burnup({
      plan: ["spec-1"],
      specs: [spec("spec-1"), spec("spec-2", "build")],
      events: [ev("spec_joined", at(2), "spec-2"), phase("spec-2", at(4), "done", "build")],
    });
    expect(series(b, "inScope")).toEqual([1, 2, 2, 2, 2]);
    expect(series(b, "done")).toEqual([0, 1, 1, 0, 0]);
  });

  it("Reached Verify never sits below Done, and Done never above scope", () => {
    tagAc(AC6);
    const specs = [spec("spec-1", "done"), spec("spec-2", "verify"), spec("spec-3", "build")];
    const b = burnup({
      plan: ["spec-1", "spec-2", "spec-3"],
      specs,
      events: [phase("spec-1", at(2), "build", "done"), phase("spec-2", at(3), "build", "verify"), ev("spec_left", at(4), "spec-3")],
    });
    for (const p of b.points) {
      expect(p.reachedVerify).toBeGreaterThanOrEqual(p.done);
      expect(p.inScope).toBeGreaterThanOrEqual(p.reachedVerify);
    }
    expect(b.current).toEqual({ inScope: 2, reachedVerify: 2, done: 1 });
  });

  it("one point per UTC day from Start to today; the axis runs to the later of today and the target", () => {
    tagAc(AC13);
    const after = burnup({ plan: ["spec-1"], specs: [spec("spec-1")], target: "2026-10-30" });
    expect(after.points.map((p) => p.date)).toEqual(["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04", "2026-10-05"]);
    expect(after.range).toEqual({ start: "2026-10-01", end: "2026-10-30", today: "2026-10-05" });
    expect(after.target).toEqual({ date: "2026-10-30", daysToTarget: 25 });

    const before = burnup({ plan: ["spec-1"], specs: [spec("spec-1")], target: "2026-10-03" });
    expect(before.points).toHaveLength(5);
    expect(before.range.end).toBe("2026-10-05");
    expect(before.target.daysToTarget).toBe(-2);
  });

  it("a far target never grows the series: points stop at today", () => {
    tagAc(AC13);
    const b = burnup({ plan: ["spec-1"], specs: [spec("spec-1")], target: "9999-12-31" });
    expect(b.points).toHaveLength(5);
    expect(b.range.end).toBe("9999-12-31");
  });

  it("a Done milestone stops at done_at: later rows are ignored and the axis ends there", () => {
    tagAc(AC13);
    const b = burnup({
      plan: ["spec-1"],
      specs: [spec("spec-1", "build")],
      stage: "done",
      doneAt: at(3, 10),
      events: [phase("spec-1", at(2), "verify", "done"), phase("spec-1", at(4), "done", "build")],
      now: at(9),
    });
    expect(b.points.map((p) => p.date)).toEqual(["2026-10-01", "2026-10-02", "2026-10-03"]);
    expect(series(b, "done")).toEqual([0, 1, 1]);
    expect(b.range.end).toBe("2026-10-03");
    expect(b.until).toEqual(at(3, 10));
  });

  it("marks the original plan at Start and each scope drop with its Specs and reasons", () => {
    tagAc(AC13);
    const b = burnup({
      plan: ["spec-1", "spec-2", "spec-3"],
      specs: [spec("spec-1"), spec("spec-2", "build", { member: false }), spec("spec-3", "build", { member: false })],
      events: [
        ev("spec_left", at(3, 10), "spec-2", { reason: "Moved to ms-2", by: "Alex Fixture" }),
        ev("spec_archived", at(3, 11), "spec-3", { reason: "Won't do" }),
      ],
    });
    expect(b.originalPlan).toEqual({ date: "2026-10-01", specCount: 3, targetDate: "2026-10-20" });
    expect(b.drops).toHaveLength(1);
    expect(b.drops[0]).toMatchObject({ date: "2026-10-03", count: 2 });
    expect(b.drops[0]!.specs.map((s) => [s.handle, s.kind, s.reason, s.title])).toEqual([
      ["spec-2", "left", "Moved to ms-2", "Title spec-2"],
      ["spec-3", "archived", "Won't do", "Title spec-3"],
    ]);
    expect(b.drops[0]!.specs[0]!.byName).toBe("Alex Fixture");
  });

  it("a Spec Done before Start that leaves is no scope drop", () => {
    tagAc(AC13);
    const b = burnup({
      plan: ["spec-1"],
      specs: [spec("spec-1"), spec("spec-2", "done", { doneBeforeStart: true, member: false })],
      events: [ev("spec_left", at(2), "spec-2")],
    });
    expect(b.drops).toEqual([]);
    expect(series(b, "inScope")).toEqual([1, 1, 1, 1, 1]);
  });

  it("a hard-deleted Spec (no spec_id) is paired by its handle, its title from the spec_left row", () => {
    tagAc(AC13);
    const b = burnup({
      plan: ["spec-1", "spec-2"],
      specs: [spec("spec-1")],
      events: [ev("spec_left", at(2), "spec-2", { specId: null, from: { title: "Gone Spec", status: "verify" } })],
    });
    expect(series(b, "inScope")).toEqual([2, 1, 1, 1, 1]);
    expect(series(b, "reachedVerify")).toEqual([1, 0, 0, 0, 0]);
    expect(b.drops[0]!.specs[0]).toMatchObject({ handle: "spec-2", title: "Gone Spec" });
  });

  it("marks each paused interval with its reason, clipped to Start, an open one running to now", () => {
    tagAc(AC13);
    const b = burnup({
      plan: ["spec-1"],
      specs: [spec("spec-1")],
      events: [
        ev("paused", new Date("2026-09-28T00:00:00Z"), null, { reason: "Waiting on design", by: "Sam Fixture" }),
        ev("unpaused", at(2), null, { reason: "Design landed", by: "Kim Fixture" }),
        ev("paused", at(3), null, { reason: "Holiday" }),
        ev("paused", at(4), null, { reason: "Still on holiday" }),
      ],
    });
    expect(b.pauses).toHaveLength(2);
    expect(b.pauses[0]).toMatchObject({
      from: START,
      to: at(2),
      fromDate: "2026-10-01",
      toDate: "2026-10-02",
      reason: "Waiting on design",
      byName: "Sam Fixture",
      unpauseReason: "Design landed",
      unpausedByName: "Kim Fixture",
      days: 1.1,
    });
    // A re-pause while paused keeps the pause that opened it.
    expect(b.pauses[1]).toMatchObject({ from: at(3), to: null, toDate: "2026-10-05", reason: "Holiday", days: 2 });
  });

  it("time: active days are elapsed less the union of Done and paused intervals; paused days are reported", () => {
    tagAc(AC13);
    const b = burnup({
      plan: ["spec-1"],
      specs: [spec("spec-1")],
      now: at(21, 9),
      events: [
        stage(at(5, 9), "in_progress", "sign_off"),
        stage(at(7, 9), "sign_off", "done"),
        stage(at(11, 9), "done", "sign_off"),
        // Overlaps the Done interval by two days: counted once.
        ev("paused", at(9, 9), null, { reason: "Pause" }),
        ev("unpaused", at(14, 9), null, { reason: "Back" }),
      ],
    });
    // Elapsed 20 days; dead = 7..14 Oct = 7 days; paused 5 days.
    expect(b.time).toEqual({ elapsedDays: 20, activeDays: 13, pausedDays: 5, reopenCount: 1 });
  });

  it("each Spec's phase timeline gives the days in each phase while in scope", () => {
    tagAc(AC13);
    const b = burnup({
      plan: ["spec-1", "spec-2"],
      specs: [spec("spec-1", "done"), spec("spec-2", "build", { member: false })],
      events: [
        phase("spec-1", at(2, 9), "build", "verify"),
        phase("spec-1", at(3, 21), "verify", "done"),
        ev("spec_left", at(4, 9), "spec-2"),
      ],
    });
    const [one, two] = b.specTimelines;
    expect(one).toMatchObject({ handle: "spec-1", inScopeNow: true, daysByPhase: { build: 1, verify: 1.5, done: 1.6 } });
    expect(one!.segments.map((s) => [s.phase, s.to === null])).toEqual([
      ["build", false],
      ["verify", false],
      ["done", true],
    ]);
    expect(two).toMatchObject({ handle: "spec-2", inScopeNow: false, daysByPhase: { build: 3 } });
  });

  it("change days list Start and each day something in scope changed, with the delta", () => {
    tagAc(AC13);
    const b = burnup({
      plan: ["spec-1"],
      specs: [spec("spec-1", "verify"), spec("spec-2")],
      events: [phase("spec-1", at(3), "build", "verify"), ev("spec_joined", at(3), "spec-2", { reason: "Needed for launch" })],
    });
    expect(b.changeDays.map((d) => d.date)).toEqual(["2026-10-01", "2026-10-03"]);
    expect(b.changeDays[0]).toMatchObject({ isStart: true, inScope: 1, delta: { inScope: 0, reachedVerify: 0, done: 0 } });
    const day = b.changeDays[1]!;
    expect(day.delta).toEqual({ inScope: 1, reachedVerify: 1, done: 0 });
    expect(day.changes.map((c) => [c.kind, c.spec.handle, c.fromPhase, c.toPhase, c.reason])).toEqual([
      ["phase", "spec-1", "build", "verify", null],
      ["joined", "spec-2", null, null, "Needed for launch"],
    ]);
  });

  it("is empty when no day had a Spec in scope; never empty otherwise", () => {
    tagAc(AC13);
    const none = burnup({ plan: [], specs: [spec("spec-1", "done", { doneBeforeStart: true })] });
    expect(none.empty).toBe(true);
    expect(none.points).toHaveLength(5);
    expect(burnup({ plan: ["spec-1"], specs: [spec("spec-1")] }).empty).toBe(false);
  });

  it("orders rows itself and ignores scope and phase rows from before Start", () => {
    tagAc(AC13);
    const late = phase("spec-1", at(3), "build", "verify");
    const early = phase("spec-1", new Date("2026-09-20T00:00:00Z"), "draft", "build");
    const b = burnup({ plan: ["spec-1"], specs: [spec("spec-1", "verify")], events: [late, early] });
    expect(series(b, "reachedVerify")).toEqual([0, 0, 1, 1, 1]);
    expect(b.specTimelines[0]!.daysByPhase).not.toHaveProperty("draft");
  });
});
