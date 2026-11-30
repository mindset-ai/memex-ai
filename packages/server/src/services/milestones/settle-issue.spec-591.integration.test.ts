// spec-591 t-4 — settling an open issue at sign-off (dec-12, dec-1): won't fix (with a
// required reason, stored on issues.resolution_reason), a task on its own Spec (Build
// and Verify convert in place; Done only through the explicit "Reopen and create
// task", in steps), or a new Spec in Draft carrying a milestone's tag (in steps). Each
// writes issue_settled (dec-8), every issue write records its actor (std-32), every
// refusal lands before any write (std-53 cl-9), and each after-commit step that fails
// returns a success with the std-53 warning and logs the original error object.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, asc, eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import type { DoneRecord } from "@memex/shared";

// The issue and tag services are stubbed only to FORCE an after-commit step to fail;
// otherwise they are the real ones.
const forced = vi.hoisted(() => ({
  convert: null as Error | null,
  mark: null as Error | null,
  tag: null as Error | null,
  /** Fails the milestone row lock, so the issue_settled record step fails after commit. */
  lock: null as Error | null,
  /** Runs just before the real step: a concurrent settle landing between read and write. */
  beforeConvert: null as (() => Promise<void>) | null,
  beforeMark: null as (() => Promise<void>) | null,
}));
vi.mock("../issues.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../issues.js")>();
  return {
    ...real,
    convertIssueToTask: async (...args: Parameters<typeof real.convertIssueToTask>) => {
      if (forced.convert) throw forced.convert;
      if (forced.beforeConvert) await forced.beforeConvert();
      return real.convertIssueToTask(...args);
    },
    markIssuePromoted: async (...args: Parameters<typeof real.markIssuePromoted>) => {
      if (forced.mark) throw forced.mark;
      if (forced.beforeMark) await forced.beforeMark();
      return real.markIssuePromoted(...args);
    },
  };
});
vi.mock("./write-context.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("./write-context.js")>();
  return {
    ...real,
    lockMilestone: (...args: Parameters<typeof real.lockMilestone>) =>
      forced.lock ? Promise.reject(forced.lock) : real.lockMilestone(...args),
  };
});
vi.mock("../tags.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../tags.js")>();
  return {
    ...real,
    setTagOnDoc: (...args: Parameters<typeof real.setTagOnDoc>) =>
      forced.tag ? Promise.reject(forced.tag) : real.setTagOnDoc(...args),
  };
});

import { db } from "../../db/connection.js";
import {
  acParentLinks,
  documentTags,
  documents,
  issues,
  milestoneEvents,
  milestones,
  specLifecycleEvents,
  tasks,
} from "../../db/schema.js";
import { bus, type ChangeEvent } from "../bus.js";
import type { RequestCtx } from "../mutate.js";
import { createIssue, updateIssueStatus } from "../issues.js";
import { REOPEN_NEEDS_REASON } from "../spec-reopen.js";
import { pauseSpec } from "../spec-pause.js";
import { ConflictError, NotFoundError, ValidationError } from "../../types/errors.js";
import { archiveMilestone, createMilestone, startMilestone } from "./index.js";
import { settleIssue } from "./settle-issue.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "./__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;

let fx: MilestoneFixtureMemex;
let ownerCtx: RequestCtx;
/** dec-5: a member who is not the milestone's owner takes the sign-off acts. */
let memberCtx: RequestCtx;
let captured: ChangeEvent[] = [];
let unsubscribe: () => void = () => {};

beforeAll(async () => {
  fx = await seedMilestoneMemex("msissue");
  ownerCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  memberCtx = { actorUserId: fx.member.id, channel: "rest_ui" };
  unsubscribe = bus.subscribe({ memexId: fx.memexId }, (e) => captured.push(e));
});

afterEach(() => {
  captured = [];
  forced.convert = null;
  forced.mark = null;
  forced.tag = null;
  forced.lock = null;
  forced.beforeConvert = null;
  forced.beforeMark = null;
  vi.restoreAllMocks();
});

afterAll(async () => {
  unsubscribe();
  await cleanupMilestoneFixtures();
});

/**
 * A new Memex for the next test. promoteToSpec takes the Memex's next spec-N, which the
 * fixtures' own handle counter would hand out again later, so a test that may create a
 * Spec through promoteToSpec, or seed after one did, gets a Memex of its own.
 */
async function useFreshMemex(): Promise<void> {
  unsubscribe();
  fx = await seedMilestoneMemex("msissuespec");
  ownerCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  memberCtx = { actorUserId: fx.member.id, channel: "rest_ui" };
  unsubscribe = bus.subscribe({ memexId: fx.memexId }, (e) => captured.push(e));
}

let valueSeq = 0;

interface Ms {
  readonly id: string;
  readonly handle: string;
  readonly tagId: string;
}

/** A milestone with `specs` as members, started, then put in `stage` directly. */
async function milestoneIn(stage: "in_progress" | "sign_off" | "done", specs: readonly FixtureSpec[]): Promise<Ms> {
  valueSeq += 1;
  const ms = await createMilestone(ownerCtx, fx.memexId, {
    title: `Issues ${valueSeq}`,
    ownerUserId: fx.actor.id,
    targetDate: "2027-01-15",
    tag: { kind: "new", value: `issues-${valueSeq}` },
  });
  const anchor = await seedSpec(fx.memexId);
  await linkTag(fx.memexId, ms.tag.id, [anchor.id, ...specs.map((s) => s.id)]);
  await startMilestone(ownerCtx, fx.memexId, ms.handle);
  if (stage !== "in_progress") {
    await db
      .update(milestones)
      .set(stage === "done" ? { stage, doneAt: new Date(), doneRecord: {} as DoneRecord } : { stage })
      .where(eq(milestones.documentId, ms.id));
  }
  return { id: ms.id, handle: ms.handle, tagId: ms.tag.id };
}

/** A Spec in `status`, a member of a milestone in Sign off, with one open issue on it. */
async function leftoverIssue(status: string, opts: { pauseReason?: string } = {}) {
  const spec = await seedSpec(fx.memexId, { status });
  if (opts.pauseReason) await pauseSpec(fx.memexId, spec.id, opts.pauseReason, { actorUserId: fx.actor.id, channel: "rest_ui" });
  const ms = await milestoneIn("sign_off", [spec]);
  const issue = await createIssue({
    memexId: fx.memexId,
    docId: spec.id,
    title: "Export drops the last row",
    body: "Exporting 10 rows gives 9.",
    type: "bug",
  });
  return { spec, ms, issue, ref: { spec: spec.handle, issue: `issue-${issue.seq}` } };
}

async function issueRow(id: string) {
  const [row] = await db.select().from(issues).where(eq(issues.id, id));
  return row;
}

async function docRow(id: string) {
  const [row] = await db.select().from(documents).where(eq(documents.id, id));
  return row;
}

async function settledRows(milestoneId: string) {
  return db
    .select()
    .from(milestoneEvents)
    .where(and(eq(milestoneEvents.milestoneId, milestoneId), eq(milestoneEvents.kind, "issue_settled")))
    .orderBy(asc(milestoneEvents.createdAt), asc(milestoneEvents.id));
}

async function tasksOn(specId: string) {
  return db.select().from(tasks).where(eq(tasks.docId, specId));
}

/** The issue-updated bus events the issue service emitted for `issueSpecId`'s issues. */
function issueEvents(issueSpecId: string): ChangeEvent[] {
  return captured.filter((e) => e.entity === "issue" && e.action === "updated" && e.docId === issueSpecId);
}

const attributedTo = (who: { id: string; name: string }) => ({
  actorUserId: who.id,
  actorName: who.name,
  channel: "rest_ui",
});

function silenceAndCaptureErrors() {
  return vi.spyOn(console, "error").mockImplementation(() => {});
}

describe("won't fix (ac-27, ac-20, ac-2)", () => {
  it("is refused without a non-blank reason, or past the cap, before any write", async () => {
    tagAc(AC(27));
    const { ms, issue, ref } = await leftoverIssue("build");
    for (const reason of ["", "   ", undefined]) {
      await expect(
        settleIssue(ownerCtx, fx.memexId, ms.handle, ref, { wontFix: { reason: reason as string } }),
      ).rejects.toBeInstanceOf(ValidationError);
    }
    await expect(
      settleIssue(ownerCtx, fx.memexId, ms.handle, ref, { wontFix: { reason: "x".repeat(501) } }),
    ).rejects.toThrow(/500/);
    expect((await issueRow(issue.id)).status).toBe("open");
    expect(await settledRows(ms.id)).toHaveLength(0);
  });

  it("closes the issue with resolution_reason, attributed to a non-owner, and writes issue_settled (ac-13)", async () => {
    tagAc(AC(27));
    tagAc(AC(20));
    tagAc(AC(2));
    tagAc(AC(13));
    tagAc(AC(31));
    const { spec, ms, issue, ref } = await leftoverIssue("verify");

    const settled = await settleIssue(memberCtx, fx.memexId, ms.handle, ref, {
      wontFix: { reason: "  Only affects a format nobody uses  " },
    });

    expect(settled).toMatchObject({ outcome: "wont_fix", milestone: ms.handle, issue: ref.issue, task: null, spec: null });
    expect(settled.warnings).toBeUndefined();
    const row = await issueRow(issue.id);
    expect(row.status).toBe("wont_fix");
    expect(row.resolutionReason).toBe("Only affects a format nobody uses");
    expect(issueEvents(spec.id)).toEqual([expect.objectContaining({ action: "updated", ...attributedTo(fx.member) })]);
    expect(await settledRows(ms.id)).toEqual([
      expect.objectContaining({
        specId: spec.id,
        specHandle: spec.handle,
        reason: "Only affects a format nobody uses",
        toValue: { issue: ref.issue, action: "wont_fix" },
        ...attributedTo(fx.member),
      }),
    ]);
  });
});

describe("convert to a task (ac-8, ac-20, ac-2)", () => {
  it("on a Build Spec: creates the task and its verifying AC, attributed, and writes issue_settled", async () => {
    tagAc(AC(8));
    tagAc(AC(20));
    tagAc(AC(2));
    tagAc(AC(31));
    const { spec, ms, issue, ref } = await leftoverIssue("build");

    const settled = await settleIssue(ownerCtx, fx.memexId, ms.handle, ref, { task: {} });

    const [task] = await tasksOn(spec.id);
    expect(task.title).toBe("Export drops the last row");
    expect(settled).toMatchObject({ outcome: "task", task: `t-${task.seq}`, reopened: false });
    expect(settled.ac).toMatch(/^ac-\d+$/);
    const row = await issueRow(issue.id);
    expect(row.status).toBe("converted");
    expect(row.satisfyingTaskId).toBe(task.id);
    const links = await db.select().from(acParentLinks).where(eq(acParentLinks.parentId, issue.id));
    expect(links).toHaveLength(1);
    expect(issueEvents(spec.id)).toEqual([expect.objectContaining({ action: "updated", ...attributedTo(fx.actor) })]);
    expect(await settledRows(ms.id)).toEqual([
      expect.objectContaining({
        specId: spec.id,
        reason: null,
        toValue: { issue: ref.issue, action: "task", task: `t-${task.seq}` },
        ...attributedTo(fx.actor),
      }),
    ]);
  });

  it("on a Verify Spec: creates the task and leaves the Spec in Verify", async () => {
    tagAc(AC(8));
    const { spec, ms, ref } = await leftoverIssue("verify");

    const settled = await settleIssue(ownerCtx, fx.memexId, ms.handle, ref, { task: { title: "Keep the last row" } });

    expect((await docRow(spec.id)).status).toBe("verify");
    const [task] = await tasksOn(spec.id);
    expect(task.title).toBe("Keep the last row");
    expect(settled).toMatchObject({ outcome: "task", onSpec: { handle: spec.handle, phase: "verify" }, reopened: false });
    expect(settled.notes).toEqual([`${spec.handle} stays in Verify. Whoever picks up the task moves it back to Build.`]);
  });

  it("on a paused Spec: converts, names the pause in the reply, and leaves paused_at as it was (ac-26)", async () => {
    tagAc(AC(26));
    const { spec, ms, ref } = await leftoverIssue("build", { pauseReason: "Waiting on the vendor" });
    const pausedAt = (await docRow(spec.id)).pausedAt;
    expect(pausedAt).not.toBeNull();

    const settled = await settleIssue(ownerCtx, fx.memexId, ms.handle, ref, { task: {} });

    expect(settled.onSpec).toMatchObject({ handle: spec.handle, paused: true });
    expect(settled.notes).toEqual([
      `${spec.handle} is paused (paused by ${fx.actor.name}): Waiting on the vendor. The pause stays in place.`,
    ]);
    expect(await tasksOn(spec.id)).toHaveLength(1);
    expect((await docRow(spec.id)).pausedAt?.toISOString()).toBe(pausedAt?.toISOString());
  });

  it("refuses reopen on a Spec that is not Done, before any write", async () => {
    tagAc(AC(8));
    tagAc(AC(27));
    const { spec, ms, ref } = await leftoverIssue("build");
    await expect(
      settleIssue(ownerCtx, fx.memexId, ms.handle, ref, { task: { reopen: { reason: "Why not" } } }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(await tasksOn(spec.id)).toHaveLength(0);
  });
});

describe("Reopen and create task on a Done Spec (ac-9)", () => {
  it("is refused without the explicit reopen, or with a blank reason, and changes nothing", async () => {
    tagAc(AC(9));
    tagAc(AC(27));
    const { spec, ms, issue, ref } = await leftoverIssue("done");

    const bare = settleIssue(ownerCtx, fx.memexId, ms.handle, ref, { task: {} });
    await expect(bare).rejects.toMatchObject({ code: REOPEN_NEEDS_REASON });
    await expect(bare).rejects.toThrow(new RegExp(`${spec.handle} is Done`));
    await expect(
      settleIssue(ownerCtx, fx.memexId, ms.handle, ref, { task: { reopen: { reason: "   " } } }),
    ).rejects.toMatchObject({ code: REOPEN_NEEDS_REASON });

    expect((await docRow(spec.id)).status).toBe("done");
    expect((await issueRow(issue.id)).status).toBe("open");
    expect(await tasksOn(spec.id)).toHaveLength(0);
    expect(await settledRows(ms.id)).toHaveLength(0);
  });

  it("reopens the Spec (spec_reopened with the reason), then creates the task and writes issue_settled", async () => {
    tagAc(AC(9));
    tagAc(AC(8));
    tagAc(AC(20));
    const { spec, ms, issue, ref } = await leftoverIssue("done");

    const settled = await settleIssue(memberCtx, fx.memexId, ms.handle, ref, {
      task: { reopen: { reason: "The export bug ships with it" } },
    });

    expect(settled).toMatchObject({ outcome: "task", reopened: true, onSpec: { handle: spec.handle, phase: "build" } });
    expect(settled.warnings).toBeUndefined();
    expect((await docRow(spec.id)).status).toBe("build");
    const reopens = await db
      .select()
      .from(specLifecycleEvents)
      .where(and(eq(specLifecycleEvents.briefId, spec.id), eq(specLifecycleEvents.kind, "spec_reopened")));
    expect(reopens).toEqual([
      expect.objectContaining({ reason: "The export bug ships with it", actorUserId: fx.member.id, channel: "rest_ui" }),
    ]);
    const [task] = await tasksOn(spec.id);
    expect((await issueRow(issue.id)).satisfyingTaskId).toBe(task.id);
    expect(await settledRows(ms.id)).toEqual([
      expect.objectContaining({ toValue: { issue: ref.issue, action: "task", task: `t-${task.seq}` } }),
    ]);
  });

  it("when the conversion fails after the reopen commits: a success with the std-53 warning, and the error logged", async () => {
    tagAc(AC(9));
    const { spec, ms, issue, ref } = await leftoverIssue("done");
    const boom = new Error("convert stub: forced failure");
    forced.convert = boom;
    const logged = silenceAndCaptureErrors();

    const settled = await settleIssue(ownerCtx, fx.memexId, ms.handle, ref, {
      task: { reopen: { reason: "Needs one more fix" } },
    });

    expect(settled).toMatchObject({ outcome: "task", reopened: true, task: null });
    const [warning] = settled.warnings ?? [];
    // Outcome first, then what didn't happen, then the forbidden retry, then the repair.
    expect(warning.startsWith(`${spec.handle} is reopened (in Build)`)).toBe(true);
    expect(warning).toContain(`${ref.issue} is not converted`);
    expect(warning).toContain(`Do not reopen ${spec.handle} again`);
    expect(warning).toContain("Issues panel");
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("[after-commit]"), boom);
    expect((await docRow(spec.id)).status).toBe("build");
    expect((await issueRow(issue.id)).status).toBe("open");
    expect(await settledRows(ms.id)).toHaveLength(0);
  });
});

describe("convert to a new Spec (ac-28, ac-20, ac-2)", () => {
  beforeEach(useFreshMemex);

  it("creates it in Specify under the issue's Spec, tagged to the destination, marks the issue and writes issue_settled", async () => {
    tagAc(AC(28));
    tagAc(AC(20));
    tagAc(AC(2));
    tagAc(AC(31));
    const { spec, ms, issue, ref } = await leftoverIssue("done");
    const dest = await milestoneIn("in_progress", []);

    const settled = await settleIssue(memberCtx, fx.memexId, ms.handle, ref, {
      spec: { title: "Exports keep every row", milestone: dest.handle },
    });

    expect(settled).toMatchObject({ outcome: "spec", milestone: ms.handle, task: null });
    expect(settled.warnings).toBeUndefined();
    const [child] = await db
      .select()
      .from(documents)
      .where(and(eq(documents.memexId, fx.memexId), eq(documents.handle, settled.spec as string)));
    expect(child).toMatchObject({ status: "specify", title: "Exports keep every row", parentDocId: spec.id });
    const childTags = await db.select().from(documentTags).where(eq(documentTags.docId, child.id));
    expect(childTags.map((t) => t.tagId)).toEqual([dest.tagId]);
    const row = await issueRow(issue.id);
    expect(row).toMatchObject({ status: "converted", promotedDocId: child.id });
    // The issue's Spec stays where it was: no conversion moves a phase but the reopen (ac-8).
    expect((await docRow(spec.id)).status).toBe("done");
    expect(issueEvents(spec.id)).toEqual([expect.objectContaining({ action: "updated", ...attributedTo(fx.member) })]);
    expect(await settledRows(ms.id)).toEqual([
      expect.objectContaining({
        specId: spec.id,
        reason: null,
        toValue: { issue: ref.issue, action: "spec", spec: child.handle, milestone: dest.handle, tagged: true, linked: true },
        ...attributedTo(fx.member),
      }),
    ]);
  });

  it("is refused for a Done, archived or unknown destination, or a blank title, before any write", async () => {
    tagAc(AC(28));
    tagAc(AC(27));
    const { ms, issue, ref } = await leftoverIssue("build");
    const done = await milestoneIn("done", []);
    const archived = await milestoneIn("in_progress", []);
    await archiveMilestone(ownerCtx, fx.memexId, archived.handle, "Shelved");
    const [{ count: before }] = (await db.execute(
      sql`SELECT count(*)::int AS count FROM documents WHERE memex_id = ${fx.memexId}::uuid`,
    )) as unknown as Array<{ count: number }>;

    await expect(
      settleIssue(ownerCtx, fx.memexId, ms.handle, ref, { spec: { title: "New", milestone: done.handle } }),
    ).rejects.toBeInstanceOf(ConflictError);
    await expect(
      settleIssue(ownerCtx, fx.memexId, ms.handle, ref, { spec: { title: "New", milestone: archived.handle } }),
    ).rejects.toThrow(new RegExp(`${archived.handle} is archived`));
    await expect(
      settleIssue(ownerCtx, fx.memexId, ms.handle, ref, { spec: { title: "New", milestone: "ms-999999" } }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      settleIssue(ownerCtx, fx.memexId, ms.handle, ref, { spec: { title: "  ", milestone: ms.handle } }),
    ).rejects.toBeInstanceOf(ValidationError);

    const [{ count: after }] = (await db.execute(
      sql`SELECT count(*)::int AS count FROM documents WHERE memex_id = ${fx.memexId}::uuid`,
    )) as unknown as Array<{ count: number }>;
    expect(after).toBe(before);
    expect((await issueRow(issue.id)).status).toBe("open");
  });

  it("when tagging fails after the Spec is created: a success with the warning, the rest still done, the error logged", async () => {
    tagAc(AC(28));
    const { ms, issue, ref } = await leftoverIssue("build");
    const boom = new Error("tag stub: forced failure");
    forced.tag = boom;
    const logged = silenceAndCaptureErrors();

    const settled = await settleIssue(ownerCtx, fx.memexId, ms.handle, ref, {
      spec: { title: "Exports keep every row", milestone: ms.handle },
    });

    expect(settled.outcome).toBe("spec");
    const child = settled.spec as string;
    const [warning] = settled.warnings ?? [];
    expect(warning.startsWith(`${child} is created in Specify from ${ref.issue}`)).toBe(true);
    expect(warning).toContain(`isn't tagged to ${ms.handle}`);
    expect(warning).toContain(`Do not convert ${ref.issue} to a Spec again`);
    expect(warning).toContain(`${ms.handle}'s page`);
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("[after-commit]"), boom);
    // The later steps still ran: the issue links to the new Spec and the history has it,
    // saying the tag didn't go on.
    expect((await issueRow(issue.id)).status).toBe("converted");
    expect(await settledRows(ms.id)).toEqual([
      expect.objectContaining({
        toValue: { issue: ref.issue, action: "spec", spec: child, milestone: ms.handle, tagged: false, linked: true },
      }),
    ]);
  });

  it("when marking the issue fails after the Spec is created: a success with the warning naming the repair", async () => {
    tagAc(AC(28));
    const { spec, ms, issue, ref } = await leftoverIssue("build");
    const boom = new Error("mark stub: forced failure");
    forced.mark = boom;
    const logged = silenceAndCaptureErrors();

    const settled = await settleIssue(ownerCtx, fx.memexId, ms.handle, ref, {
      spec: { title: "Exports keep every row", milestone: ms.handle },
    });

    const child = settled.spec as string;
    const [warning] = settled.warnings ?? [];
    expect(warning.startsWith(`${child} is created in Specify from ${ref.issue}`)).toBe(true);
    expect(warning).toContain(`${ref.issue}'s link to ${child} wasn't recorded`);
    expect(warning).toContain(`Do not convert ${ref.issue} to a Spec again`);
    expect(warning).toContain(`${spec.handle}'s Issues panel`);
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("[after-commit]"), boom);
    expect((await issueRow(issue.id)).status).toBe("open");
    // The conversion happened, so the history has it, saying the link wasn't recorded.
    expect(await settledRows(ms.id)).toEqual([
      expect.objectContaining({
        toValue: { issue: ref.issue, action: "spec", spec: child, milestone: ms.handle, tagged: true, linked: false },
      }),
    ]);
  });
});

describe("which issues sign-off settles (ac-27, ac-2)", () => {
  beforeEach(useFreshMemex);

  it("refuses an issue on a Spec not in Build, Verify or Done, a settled issue, and an unknown one", async () => {
    tagAc(AC(27));
    tagAc(AC(2));
    const early = await leftoverIssue("specify");
    await expect(
      settleIssue(ownerCtx, fx.memexId, early.ms.handle, early.ref, { wontFix: { reason: "No" } }),
    ).rejects.toThrow(/Build, Verify or Done/);

    const { ms, issue, ref } = await leftoverIssue("build");
    await settleIssue(ownerCtx, fx.memexId, ms.handle, ref, { wontFix: { reason: "No" } });
    await expect(settleIssue(ownerCtx, fx.memexId, ms.handle, ref, { task: {} })).rejects.toThrow(/wont_fix|won't fix/);
    expect((await issueRow(issue.id)).status).toBe("wont_fix");

    await expect(
      settleIssue(ownerCtx, fx.memexId, ms.handle, { spec: ref.spec, issue: "issue-999" }, { task: {} }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(settleIssue(ownerCtx, fx.memexId, ms.handle, ref, {} as never)).rejects.toBeInstanceOf(ValidationError);
    expect(await settledRows(early.ms.id)).toHaveLength(0);
  });

  it("refuses unless the milestone is in Sign off and the Spec is one of its members", async () => {
    tagAc(AC(27));
    const { ms, ref } = await leftoverIssue("build");
    const other = await milestoneIn("sign_off", []);
    await expect(settleIssue(ownerCtx, fx.memexId, other.handle, ref, { task: {} })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await db.update(milestones).set({ stage: "in_progress" }).where(eq(milestones.documentId, ms.id));
    await expect(settleIssue(ownerCtx, fx.memexId, ms.handle, ref, { task: {} })).rejects.toThrow(/Sign off/);
  });
});

describe("after-commit failures of the history record (ac-31, ac-20)", () => {
  beforeEach(useFreshMemex);

  it("won't fix: the issue stays closed with its reason; the reply warns, forbids closing it again, and logs", async () => {
    tagAc(AC(31));
    tagAc(AC(27));
    const { ms, issue, ref } = await leftoverIssue("build");
    const boom = new Error("lock stub: forced failure");
    forced.lock = boom;
    const logged = silenceAndCaptureErrors();

    const settled = await settleIssue(ownerCtx, fx.memexId, ms.handle, ref, { wontFix: { reason: "Not worth it" } });

    const [warning] = settled.warnings ?? [];
    expect(warning.startsWith(`${ref.issue} is closed as won't fix`)).toBe(true);
    expect(warning).toContain(`${ms.handle}'s history doesn't show it`);
    expect(warning).toContain(`Do not close ${ref.issue} again`);
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("[after-commit]"), boom);
    expect(await issueRow(issue.id)).toMatchObject({ status: "wont_fix", resolutionReason: "Not worth it" });
    expect(await settledRows(ms.id)).toHaveLength(0);
  });

  it("task: the task stands; the reply warns and forbids converting again", async () => {
    tagAc(AC(31));
    tagAc(AC(8));
    const { spec, ms, ref } = await leftoverIssue("build");
    const boom = new Error("lock stub: forced failure");
    forced.lock = boom;
    const logged = silenceAndCaptureErrors();

    const settled = await settleIssue(ownerCtx, fx.memexId, ms.handle, ref, { task: {} });

    const [task] = await tasksOn(spec.id);
    const [warning] = settled.warnings ?? [];
    expect(settled.task).toBe(`t-${task.seq}`);
    expect(warning.startsWith(`${ref.issue} is converted to t-${task.seq}`)).toBe(true);
    expect(warning).toContain(`Do not convert ${ref.issue} again`);
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("[after-commit]"), boom);
  });
});

describe("two people settling one issue at once (dec-5, ac-27)", () => {
  beforeEach(useFreshMemex);

  it("exactly one settle wins; the other is refused, and one issue_settled row is written", async () => {
    tagAc(AC(27));
    tagAc(AC(20));
    const { spec, ms, issue, ref } = await leftoverIssue("build");

    const results = await Promise.allSettled([
      settleIssue(ownerCtx, fx.memexId, ms.handle, ref, { wontFix: { reason: "Not needed" } }),
      settleIssue(memberCtx, fx.memexId, ms.handle, ref, { task: {} }),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const row = await issueRow(issue.id);
    const tasksMade = await tasksOn(spec.id);
    // Never both: a won't-fix issue with a live task, or a converted one with a reason.
    if (row.status === "wont_fix") expect(tasksMade).toHaveLength(0);
    else expect(row).toMatchObject({ status: "converted", resolutionReason: null });
    expect(await settledRows(ms.id)).toHaveLength(1);
  });

  it("a guarded issue write refuses an issue that is no longer in the expected status", async () => {
    tagAc(AC(27));
    const { issue } = await leftoverIssue("build");
    await updateIssueStatus(fx.memexId, issue.id, "resolved", ownerCtx);
    await expect(
      updateIssueStatus(fx.memexId, issue.id, "wont_fix", ownerCtx, { expectedStatus: "open", resolutionReason: "x" }),
    ).rejects.toBeInstanceOf(ConflictError);
    expect(await issueRow(issue.id)).toMatchObject({ status: "resolved", resolutionReason: null });
  });

  it("Reopen and create task, with the issue settled elsewhere after the reopen: the warning says so", async () => {
    tagAc(AC(9));
    const { spec, ms, issue, ref } = await leftoverIssue("done");
    forced.beforeConvert = async () => {
      await db.update(issues).set({ status: "wont_fix" }).where(eq(issues.id, issue.id));
    };
    silenceAndCaptureErrors();

    const settled = await settleIssue(ownerCtx, fx.memexId, ms.handle, ref, {
      task: { reopen: { reason: "One more fix" } },
    });

    const [warning] = settled.warnings ?? [];
    expect(warning.startsWith(`${spec.handle} is reopened (in Build)`)).toBe(true);
    expect(warning).toContain("settled by someone else");
    expect(warning).toContain(`Do not reopen ${spec.handle} again`);
    expect(await tasksOn(spec.id)).toHaveLength(0);
    expect(await settledRows(ms.id)).toHaveLength(0);
  });

  it("a new Spec, with the issue settled elsewhere before it is linked: the warning names the duplicate", async () => {
    tagAc(AC(28));
    const { ms, issue, ref } = await leftoverIssue("build");
    forced.beforeMark = async () => {
      await db.update(issues).set({ status: "wont_fix" }).where(eq(issues.id, issue.id));
    };
    silenceAndCaptureErrors();

    const settled = await settleIssue(ownerCtx, fx.memexId, ms.handle, ref, {
      spec: { title: "Exports keep every row", milestone: ms.handle },
    });

    const child = settled.spec as string;
    const [warning] = settled.warnings ?? [];
    expect(warning.startsWith(`${child} is created in Specify from ${ref.issue}`)).toBe(true);
    expect(warning).toContain("settled by someone else");
    expect(warning).toContain(`archive it from its page`);
    expect(await issueRow(issue.id)).toMatchObject({ status: "wont_fix", promotedDocId: null });
    expect(await settledRows(ms.id)).toHaveLength(0);
  });
});

describe("tenancy, attribution and the won't-fix reason elsewhere (std-7, std-32, ac-27)", () => {
  beforeEach(useFreshMemex);

  it("settling is a person's act on the milestone page: any channel but rest_ui is refused before any write", async () => {
    tagAc(AC(32));
    const { ms, issue, ref } = await leftoverIssue("build");
    for (const channel of ["mcp", "in_app_agent"] as const) {
      await expect(
        settleIssue({ actorUserId: fx.member.id, channel }, fx.memexId, ms.handle, ref, { wontFix: { reason: "No" } }),
        channel,
      ).rejects.toThrow(/on the milestone page/);
    }
    expect((await issueRow(issue.id)).status).toBe("open");
  });

  it("another Memex's milestone is not found, and a ctx without a channel is refused, before any write", async () => {
    tagAc(AC(27));
    tagAc(AC(20));
    const { ms, issue, ref } = await leftoverIssue("build");
    const other = await seedMilestoneMemex("msissueother");

    await expect(
      settleIssue(
        { actorUserId: other.actor.id, channel: "rest_ui" },
        other.memexId,
        ms.handle,
        ref,
        { wontFix: { reason: "No" } },
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      settleIssue({ actorUserId: fx.actor.id }, fx.memexId, ms.handle, ref, { wontFix: { reason: "No" } }),
    ).rejects.toThrow(/channel/);
    expect((await issueRow(issue.id)).status).toBe("open");
  });

  it("updateIssueStatus keeps the reason on a won't fix sent without one, and clears it when the issue leaves won't fix", async () => {
    tagAc(AC(27));
    const { issue } = await leftoverIssue("build");
    await updateIssueStatus(fx.memexId, issue.id, "wont_fix", ownerCtx, { resolutionReason: "  Out of scope  " });
    expect((await issueRow(issue.id)).resolutionReason).toBe("Out of scope");
    await updateIssueStatus(fx.memexId, issue.id, "wont_fix", ownerCtx);
    expect((await issueRow(issue.id)).resolutionReason).toBe("Out of scope");
    await updateIssueStatus(fx.memexId, issue.id, "open", ownerCtx);
    expect((await issueRow(issue.id)).resolutionReason).toBeNull();
  });
});

describe("a settle racing Mark done (M-1, ac-31)", () => {
  beforeEach(useFreshMemex);

  it("still records issue_settled when the milestone went Done meanwhile, and the reply says so", async () => {
    tagAc(AC(31));
    tagAc(AC(8));
    const { spec, ms, ref } = await leftoverIssue("build");
    // Mark done lands between the settle's early read and its history row.
    forced.beforeConvert = async () => {
      await db
        .update(milestones)
        .set({ stage: "done", doneAt: new Date(), doneRecord: {} as DoneRecord })
        .where(eq(milestones.documentId, ms.id));
    };

    const settled = await settleIssue(ownerCtx, fx.memexId, ms.handle, ref, { task: {} });

    const [task] = await tasksOn(spec.id);
    const [warning] = settled.warnings ?? [];
    expect(warning.startsWith(`${ref.issue} is converted to t-${task.seq} on ${spec.handle}.`)).toBe(true);
    expect(warning).toContain(`${ms.handle} was marked done meanwhile`);
    expect(await settledRows(ms.id)).toHaveLength(1);
  });
});

describe("a resolution reason with another status (L-3, std-50)", () => {
  beforeEach(useFreshMemex);

  it("is refused, not dropped", async () => {
    tagAc(AC(27));
    const { issue } = await leftoverIssue("build");
    await expect(
      updateIssueStatus(fx.memexId, issue.id, "resolved", ownerCtx, { resolutionReason: "Because" }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect((await issueRow(issue.id)).status).toBe("open");
  });
});
