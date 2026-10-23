// spec-591 t-6 — the Done reads, against a real database, every row made through the real
// write paths (Start, the stage machine's Mark done and Reopen, won't do, move,
// settle-issue, acceptance, a Spec's own reopen):
// - getMilestone on a Done milestone returns its frozen record (one row) with the words
//   the record page shows, and that record reads unchanged after a member Spec is
//   reopened (dec-10, ac-6);
// - "Since Done" flags member reopens and issues raised strictly after done_at (dec-9,
//   ac-23), and is null when nothing changed;
// - the listing: Priorities leaves Done out and counts it, a stage filter returns that
//   stage only, Done is newest first with its counts read from done_record, and every
//   listing is one statement (dec-10, ac-25, std-39).

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type postgres from "postgres";
import { tagAc } from "@memex-ai-ac/vitest";
import { sqlClient } from "../../db/connection.js";
import type { RequestCtx } from "../mutate.js";
import { updateDocStatus } from "../documents.js";
import { createIssue } from "../issues.js";
import { ValidationError } from "../../types/errors.js";
import {
  addMilestoneAc,
  changeMilestoneStage,
  createMilestone,
  settleIssue,
  settleLeftoverSpec,
  setMilestoneAcAcceptance,
  startMilestone,
} from "./index.js";
import { getMilestone, getMilestoneList, listMilestones, type MilestoneDetail } from "./reads.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "./__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;
const TARGET = "2027-01-15";
const DAY_MS = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const fullDate = (d: Date) => `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
/** Whole days from `at`'s UTC date to the target date. */
const daysBefore = (target: string, at: Date) =>
  Math.round((Date.parse(`${target}T00:00:00Z`) - Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate())) / DAY_MS);

let fx: MilestoneFixtureMemex;
let ctx: RequestCtx;

beforeAll(async () => {
  fx = await seedMilestoneMemex("s591rddn");
  ctx = { actorUserId: fx.actor.id, channel: "rest_ui" };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

let valueSeq = 0;

async function newMilestone(label: string, specs: readonly FixtureSpec[], opts: { memexId?: string } = {}) {
  valueSeq += 1;
  const memexId = opts.memexId ?? fx.memexId;
  const ms = await createMilestone(ctx, memexId, {
    title: `Done reads ${label} ${valueSeq}`,
    ownerUserId: fx.actor.id,
    targetDate: TARGET,
    tag: { kind: "new", value: `done-${label}-${valueSeq}` },
  });
  await linkTag(memexId, ms.tag.id, specs.map((s) => s.id));
  return { id: ms.id, handle: ms.handle, tagId: ms.tag.id, title: `Done reads ${label} ${valueSeq}` };
}

async function finish(spec: FixtureSpec) {
  await updateDocStatus(fx.memexId, spec.id, "verify", { ctx });
  await updateDocStatus(fx.memexId, spec.id, "done", { ctx });
}

async function read(id: string): Promise<MilestoneDetail> {
  const m = await getMilestone(fx.memexId, id);
  expect(m).not.toBeNull();
  return m as MilestoneDetail;
}

/** A milestone taken through Start, Sign off and Mark done, with something in every bucket. */
async function doneMilestone(label: string) {
  const s = {
    delivered: await seedSpec(fx.memexId, { status: "build" }),
    wontDo: await seedSpec(fx.memexId, { status: "build" }),
    moved: await seedSpec(fx.memexId, { status: "build" }),
  };
  const ms = await newMilestone(label, Object.values(s));
  const other = await newMilestone(`${label}-next`, []);
  await addMilestoneAc(ctx, fx.memexId, ms.handle, "Customers can pay by card");
  await addMilestoneAc(ctx, fx.memexId, ms.handle, "Receipts are emailed");
  await startMilestone(ctx, fx.memexId, ms.handle);
  const added = await seedSpec(fx.memexId, { status: "build" });
  await linkTag(fx.memexId, ms.tagId, [added.id]);
  await finish(s.delivered);
  await finish(added);
  await changeMilestoneStage(ctx, fx.memexId, ms.handle, "sign_off");
  await settleLeftoverSpec(ctx, fx.memexId, ms.handle, s.wontDo.handle, { wontDo: { reason: "Dropped from launch" } });
  await settleLeftoverSpec(ctx, fx.memexId, ms.handle, s.moved.handle, { moveTo: { milestone: other.handle, reason: "Next release" } });
  const settled = await createIssue({ memexId: fx.memexId, docId: s.delivered.id, title: "Old layout", body: "x", type: "bug" });
  await settleIssue(ctx, fx.memexId, ms.handle, { spec: s.delivered.handle, issue: `issue-${settled.seq}` }, { wontFix: { reason: "Out of support" } });
  const leftOpen = await createIssue({ memexId: fx.memexId, docId: added.id, title: "Slow first load", body: "x", type: "todo" });
  await setMilestoneAcAcceptance(ctx, fx.memexId, ms.handle, 1, { kind: "accept", exception: "Amex later" });
  await setMilestoneAcAcceptance(ctx, fx.memexId, ms.handle, 2, { kind: "accept" });
  await changeMilestoneStage(ctx, fx.memexId, ms.handle, "done");
  return { ms, other, s: { ...s, added }, settled, leftOpen };
}

describe("getMilestone on a Done milestone (dec-10)", () => {
  let fixture: Awaited<ReturnType<typeof doneMilestone>>;

  beforeAll(async () => {
    fixture = await doneMilestone("record");
  });

  it("returns the frozen record with the record page's words (ac-6)", async () => {
    tagAc(AC(6));
    const m = await read(fixture.ms.id);
    const { s, ms, other } = fixture;
    expect(m.stage).toBe("done");
    expect(m.signOff).toBeNull();
    const done = m.done!;
    expect(done.doneAt).toBeInstanceOf(Date);
    expect(m.doneAt).toEqual(done.doneAt);
    expect(done.record.delivered.map((d) => d.handle).sort()).toEqual([s.delivered.handle, s.added.handle].sort());
    const early = daysBefore(TARGET, done.doneAt);
    expect(done.headline).toBe(`${ms.title} delivered ${fullDate(done.doneAt)}, ${early} days before target`);
    expect(done.subline).toBe("Original plan 3 · added 1 · delivered 2 · 1 won't do · 1 moved");
    // Won't do, then moved, then archived elsewhere: the record's own order.
    expect(done.rows.descoped).toEqual([
      `${s.wontDo.handle} · Won't do: Dropped from launch`,
      `${s.moved.handle} · Moved to ${other.handle}: Next release`,
    ]);
    expect(done.rows.issues).toEqual([
      `issue-${fixture.settled.seq} on ${s.delivered.handle} · Won't fix: Out of support`,
      `Left open: issue-${fixture.leftOpen.seq} on ${s.added.handle}`,
    ]);
    expect(done.rows.acceptance).toEqual([
      expect.stringMatching(new RegExp(`^ac-1: Customers can pay by card · Accepted with exception by ${fx.actor.name}, \\d{1,2} [A-Z][a-z]{2} \\d{4}: Amex later$`)),
      expect.stringMatching(new RegExp(`^ac-2: Receipts are emailed · Accepted by ${fx.actor.name}, \\d{1,2} [A-Z][a-z]{2} \\d{4}$`)),
    ]);
    expect(done.rows.scope).toEqual([`Original plan: 3 Specs · 2 ACs · target 15 Jan 2027`, `Added: ${s.added.handle}`]);
    expect(done.rows.people).toEqual([`Owner: ${fx.actor.name}`]);
    expect(done.rows.timeline[0]).toMatch(/^Started \d{1,2} [A-Z][a-z]{2} \d{4} → done \d{1,2} [A-Z][a-z]{2} \d{4}$/);
    expect(done.rows.timeline[1]).toBe("0 days, 0 active");
    expect(done.whatHappensNow).toBe(
      "This milestone is on the Done tab of the Milestones page. Its tag stays on its Specs, so the board filter and this record keep working.",
    );
    expect(done.sinceDone).toEqual({ reopened: [], raised: [], total: 0, text: null });
  });

  it("reads the same record after a member Spec reopens, and flags the reopen and new issues Since Done (ac-6, ac-23)", async () => {
    tagAc(AC(6));
    tagAc(AC(23));
    const before = (await read(fixture.ms.id)).done!.record;
    await updateDocStatus(fx.memexId, fixture.s.delivered.id, "build", { ctx, reason: "A regression turned up" });
    const raised = await createIssue({ memexId: fx.memexId, docId: fixture.s.added.id, title: "Crash on export", body: "x", type: "bug" });
    const after = (await read(fixture.ms.id)).done!;
    expect(after.record).toEqual(before);
    expect(after.sinceDone.reopened).toEqual([
      expect.objectContaining({ spec: fixture.s.delivered.handle, reason: "A regression turned up", byName: fx.actor.name }),
    ]);
    // Strictly after done_at: the issue left open before Mark done is not "raised since".
    expect(after.sinceDone.raised).toEqual([
      expect.objectContaining({ issue: `issue-${raised.seq}`, onSpec: fixture.s.added.handle, title: "Crash on export" }),
    ]);
    expect(after.sinceDone.total).toBe(2);
    expect(after.sinceDone.text).toBe(
      `Since Done: ${fixture.s.delivered.handle} reopened · issue-${raised.seq} raised on ${fixture.s.added.handle}`,
    );
  });
});

describe("a reopened and re-done milestone (dec-9)", () => {
  it("counts the reopen, names its reason in the timeline, and keeps time Done as dead time", async () => {
    tagAc(AC(6));
    const spec = await seedSpec(fx.memexId, { status: "build" });
    const ms = await newMilestone("twice", [spec]);
    await startMilestone(ctx, fx.memexId, ms.handle);
    await finish(spec);
    await changeMilestoneStage(ctx, fx.memexId, ms.handle, "sign_off");
    await changeMilestoneStage(ctx, fx.memexId, ms.handle, "done");
    await changeMilestoneStage(ctx, fx.memexId, ms.handle, "sign_off", "A late bug report");
    const signOff = await read(ms.id);
    expect(signOff.time).toMatchObject({ reopenCount: 1, text: "0 days, 0 active · reopened once" });
    await changeMilestoneStage(ctx, fx.memexId, ms.handle, "done");
    const done = (await read(ms.id)).done!;
    expect(done.record.time.reopenCount).toBe(1);
    expect(done.rows.timeline).toEqual([
      expect.stringMatching(/^Started .+ → done .+$/),
      "0 days, 0 active · reopened once",
      expect.stringMatching(/^First marked done \d{1,2} [A-Z][a-z]{2} \d{4}$/),
      expect.stringMatching(new RegExp(`^Reopened \\d{1,2} [A-Z][a-z]{2} \\d{4} by ${fx.actor.name}: A late bug report$`)),
    ]);
    const row = (await getMilestoneList(fx.memexId, { stage: "done" })).items.find((i) => i.id === ms.id)!;
    expect(row.done).toMatchObject({ reopenCount: 1, reopenedText: "reopened once" });
  });
});

// ── the listing ───────────────────────────────────────────────────────────────

async function countStatements<T>(fn: () => Promise<T>) {
  let statements = 0;
  const plumbing = /^\s*(SELECT set_config\(|begin\b)/i;
  type Unsafe = (...args: unknown[]) => unknown;
  type Tx = postgres.TransactionSql;
  const originalBegin = sqlClient.begin.bind(sqlClient) as unknown as (cb: (tx: Tx) => unknown) => Promise<unknown>;
  const originalUnsafe = sqlClient.unsafe.bind(sqlClient) as Unsafe;
  const begin = vi.spyOn(sqlClient, "begin").mockImplementation(((cb: (tx: Tx) => unknown) =>
    originalBegin(async (tx) => {
      const txUnsafe = tx.unsafe.bind(tx) as Unsafe;
      tx.unsafe = ((...args: unknown[]) => {
        if (!plumbing.test(String(args[0]))) statements++;
        return txUnsafe(...args);
      }) as never;
      return cb(tx);
    })) as never);
  const unsafe = vi.spyOn(sqlClient, "unsafe").mockImplementation(((...args: unknown[]) => {
    if (!plumbing.test(String(args[0]))) statements++;
    return originalUnsafe(...args);
  }) as never);
  try {
    return { result: await fn(), statements };
  } finally {
    begin.mockRestore();
    unsafe.mockRestore();
  }
}

describe("the milestone listing by stage (dec-10, ac-25)", () => {
  let memexId: string;
  let plan: { id: string; handle: string };
  let progress: { id: string; handle: string };
  let signOff: { id: string; handle: string };
  let firstDone: { id: string; handle: string };
  let secondDone: { id: string; handle: string };

  beforeAll(async () => {
    // A Memex of its own, so the listing holds exactly these.
    const own = await seedMilestoneMemex("s591rdls");
    memexId = own.memexId;
    const c: RequestCtx = { actorUserId: own.actor.id, channel: "rest_ui" };
    const make = async (label: string, stage: "plan" | "in_progress" | "sign_off" | "done") => {
      valueSeq += 1;
      const ms = await createMilestone(c, memexId, {
        title: `List ${label}`,
        ownerUserId: own.actor.id,
        targetDate: TARGET,
        tag: { kind: "new", value: `list-${label}-${valueSeq}` },
      });
      const spec = await seedSpec(memexId, { status: "build" });
      await linkTag(memexId, ms.tag.id, [spec.id]);
      if (stage === "plan") return ms;
      await startMilestone(c, memexId, ms.handle);
      if (stage === "in_progress") return ms;
      await updateDocStatus(memexId, spec.id, "verify", { ctx: c });
      await updateDocStatus(memexId, spec.id, "done", { ctx: c });
      await changeMilestoneStage(c, memexId, ms.handle, "sign_off");
      if (stage === "sign_off") return ms;
      await changeMilestoneStage(c, memexId, ms.handle, "done");
      return ms;
    };
    // Created (and so ranked) in this order; the Done ones finish oldest first.
    firstDone = await make("first-done", "done");
    plan = await make("plan", "plan");
    progress = await make("progress", "in_progress");
    secondDone = await make("second-done", "done");
    signOff = await make("signoff", "sign_off");
  });

  it("leaves Done milestones out of Priorities, in rank order, and counts them (ac-25)", async () => {
    tagAc(AC(25));
    const list = await getMilestoneList(memexId);
    expect(list.stage).toBeNull();
    const handles = list.items.map((i) => i.handle);
    expect(handles).toHaveLength(3);
    expect(handles).toEqual(expect.arrayContaining([plan.handle, progress.handle, signOff.handle]));
    expect(list.items.map((i) => i.position)).toEqual([1, 2, 3]);
    expect(list.doneCount).toBe(2);
    expect(list.items.every((i) => i.done === null && i.doneAt === null)).toBe(true);
    // listMilestones is the same Priorities list.
    expect((await listMilestones(memexId)).map((i) => i.handle)).toEqual(handles);
  });

  it("returns only the asked stage, and Done newest first with its counts from the record (ac-25)", async () => {
    tagAc(AC(25));
    tagAc(AC(6));
    expect((await getMilestoneList(memexId, { stage: "plan" })).items.map((i) => i.handle)).toEqual([plan.handle]);
    expect((await getMilestoneList(memexId, { stage: "in_progress" })).items.map((i) => i.handle)).toEqual([progress.handle]);
    expect((await getMilestoneList(memexId, { stage: "sign_off" })).items.map((i) => i.handle)).toEqual([signOff.handle]);
    const done = await getMilestoneList(memexId, { stage: "done" });
    expect(done.stage).toBe("done");
    expect(done.doneCount).toBe(2);
    expect(done.items.map((i) => i.handle)).toEqual([secondDone.handle, firstDone.handle]);
    const row = done.items[0]!;
    expect(row.doneAt).toBeInstanceOf(Date);
    const early = daysBefore(TARGET, row.doneAt!);
    expect(row.done).toEqual({
      doneDateText: fullDate(row.doneAt!),
      planned: 1,
      delivered: 1,
      wontDo: 0,
      moved: 0,
      archivedElsewhere: 0,
      exceptions: 0,
      reopenCount: 0,
      elapsedDays: 0,
      activeDays: 0,
      daysEarly: early,
      targetText: `${early} days early`,
      summaryText: "Planned 1 · delivered 1 · 0 won't do · 0 moved",
      exceptionsText: null,
      reopenedText: null,
    });
    expect(row.statusText).toBe(`Done ${fullDate(row.doneAt!)}`);
  });

  it("reads exceptions from the record", async () => {
    tagAc(AC(25));
    const f = await doneMilestone("exceptions");
    const row = (await getMilestoneList(fx.memexId, { stage: "done" })).items.find((i) => i.id === f.ms.id)!;
    expect(row.done).toMatchObject({
      planned: 3,
      delivered: 2,
      wontDo: 1,
      moved: 1,
      exceptions: 1,
      exceptionsText: "1 exception",
      summaryText: "Planned 3 · delivered 2 · 1 won't do · 1 moved",
    });
  });

  it("is one statement for every listing, an empty one included (std-39)", async () => {
    tagAc(AC(25));
    for (const stage of [undefined, "plan", "in_progress", "sign_off", "done"] as const) {
      const counted = await countStatements(() => getMilestoneList(memexId, stage ? { stage } : {}));
      expect(counted.statements).toBe(1);
    }
    const empty = await seedMilestoneMemex("s591rdle");
    const counted = await countStatements(() => getMilestoneList(empty.memexId, { stage: "done" }));
    expect(counted.result).toEqual({ stage: "done", items: [], doneCount: 0 });
    expect(counted.statements).toBe(1);
  });

  it("refuses a stage that is not one of the four", async () => {
    tagAc(AC(25));
    await expect(getMilestoneList(memexId, { stage: "archived" as never })).rejects.toBeInstanceOf(ValidationError);
  });

  it("returns a reopened milestone to its rank place and off the Done tab (dec-9)", async () => {
    tagAc(AC(25));
    const own = await seedMilestoneMemex("s591rdlr");
    const c: RequestCtx = { actorUserId: own.actor.id, channel: "rest_ui" };
    const ids: string[] = [];
    let target = "";
    for (const label of ["a", "b", "c"]) {
      valueSeq += 1;
      const ms = await createMilestone(c, own.memexId, {
        title: `Rank ${label}`,
        ownerUserId: own.actor.id,
        targetDate: TARGET,
        tag: { kind: "new", value: `rank-${label}-${valueSeq}` },
      });
      ids.push(ms.handle);
      if (label === "b") {
        target = ms.handle;
        const spec = await seedSpec(own.memexId, { status: "build" });
        await linkTag(own.memexId, ms.tag.id, [spec.id]);
        await startMilestone(c, own.memexId, ms.handle);
        await updateDocStatus(own.memexId, spec.id, "verify", { ctx: c });
        await updateDocStatus(own.memexId, spec.id, "done", { ctx: c });
        await changeMilestoneStage(c, own.memexId, ms.handle, "sign_off");
        await changeMilestoneStage(c, own.memexId, ms.handle, "done");
      }
    }
    const before = (await getMilestoneList(own.memexId)).items.map((i) => i.handle);
    expect(before).not.toContain(target);
    await changeMilestoneStage(c, own.memexId, target, "sign_off", "Reopened to fix a gap");
    const after = await getMilestoneList(own.memexId);
    expect(after.items.map((i) => i.handle)).toEqual(ids);
    expect(after.doneCount).toBe(0);
  });
});
