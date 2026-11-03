// spec-608 t-5 (dec-1; ac-5, ac-14) — an agent removes a milestone AC over MCP, through the
// `remove-ac` verb on the existing `milestone` tool (std-54: a verb, not a tool), driven
// through createMcpServer's registered handlers like milestones-reason.spec-593:
//   - in Plan the verb removes the AC (the reason optional), and the reply names it by its
//     canonical ref, never an id (std-10);
//   - after Start the removal service refuses every channel but rest_ui before its
//     transaction opens (assertFromMilestonePage): the reply hands the step to a person on
//     the milestone page (std-34) and the AC stays active; a person on the page still can;
//   - Done, an already-removed AC and a milestone ref with no AC are refused with guidance;
//   - the verb is soft and additive: the tool keeps destructiveHint false and the tool
//     count is unchanged (std-54 cl-3, cl-5).
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { MILESTONE_NOT_STARTED_CODE, toolManifest, type DoneRecord } from "@memex/shared";
import { db, runWithMemexId } from "../db/connection.js";
import { milestoneAcs, milestoneEvents, milestones } from "../db/schema.js";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import type { RequestCtx } from "../services/mutate.js";
import {
  addMilestoneAc,
  createMilestone,
  removeMilestoneAc,
  setMilestoneAcAcceptance,
  startMilestone,
} from "../services/milestones/index.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-608/acs/ac-${n}`;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<
  string,
  {
    handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult>;
    annotations?: { destructiveHint?: boolean; readOnlyHint?: boolean };
  }
>;

const registryFor = (userId: string) =>
  (createMcpServer(userId) as unknown as { _registeredTools: Registry })._registeredTools;

async function call(userId: string, tool: string, args: Record<string, unknown>): Promise<ToolResult> {
  return registryFor(userId)[tool].handler(args, {} as unknown);
}

const text = (r: ToolResult) => r.content.map((c) => c.text).join("\n");

function expectOk(r: ToolResult): string {
  const t = text(r);
  expect(r.isError, t).toBeFalsy();
  expect(t).not.toMatch(UUID_RE);
  return t;
}

function expectRefused(r: ToolResult, ...needles: string[]): string {
  const t = text(r);
  expect(r.isError, t).toBe(true);
  expect(t).not.toMatch(UUID_RE);
  for (const needle of needles) expect(t).toContain(needle);
  return t;
}

/** The minimal Done record the milestones_done_iff_stage_done CHECK requires (fixture write). */
const doneRecord = (owner: string): DoneRecord => ({
  doneAt: new Date().toISOString(),
  originalPlan: { targetDate: "2027-03-01", specs: [], acs: [] },
  delivered: [],
  doneBeforeStart: [],
  wontDo: [],
  moved: [],
  removed: [],
  archivedElsewhere: [],
  issues: { settled: [], open: [] },
  acs: [],
  owner,
  assignees: [],
  targetDate: "2027-03-01",
  time: { elapsedDays: 1, activeDays: 1, reopenCount: 0 },
});

let fx: MilestoneFixtureMemex;
let slugs: { namespace: string; memex: string };
let page: RequestCtx;
let n = 0;

interface Ms {
  id: string;
  handle: string;
  ref: string;
  acRef: (seq: number) => string;
}

/** A milestone with one member Spec and one AC (ac-1), in Plan or started. */
async function milestoneWithAc(stage: "plan" | "in_progress" | "done" = "plan"): Promise<Ms & { seq: number }> {
  n += 1;
  const ms = await createMilestone(page, fx.memexId, {
    title: `Removal ${n}`,
    ownerUserId: fx.actor.id,
    targetDate: "2027-03-01",
    tag: { kind: "new", value: `remove-ac-${n}-${Date.now().toString(36)}` },
  });
  await linkTag(fx.memexId, ms.tag.id, [(await seedSpec(fx.memexId)).id]);
  const ac = await addMilestoneAc(page, fx.memexId, ms.handle, "Customers can pay by card");
  if (stage !== "plan") await startMilestone(page, fx.memexId, ms.handle);
  // Done's own entry conditions are spec-591's; only the stage matters here (fixture write).
  if (stage === "done") await db.update(milestones).set({ stage: "done", doneAt: new Date(), doneRecord: doneRecord(fx.actor.name) }).where(eq(milestones.documentId, ms.id));
  const ref = `${slugs.namespace}/${slugs.memex}/milestones/${ms.handle}`;
  return { id: ms.id, handle: ms.handle, ref, acRef: (s) => `${ref}/acs/ac-${s}`, seq: ac.seq };
}

const acRow = async (ms: Ms, seq: number) =>
  (
    await runWithMemexId(fx.memexId, async () =>
      db
        .select()
        .from(milestoneAcs)
        .where(and(eq(milestoneAcs.milestoneId, ms.id), eq(milestoneAcs.seq, seq))),
    )
  )[0];

const removedEvents = async (ms: Ms) =>
  runWithMemexId(fx.memexId, async () =>
    db
      .select()
      .from(milestoneEvents)
      .where(and(eq(milestoneEvents.milestoneId, ms.id), eq(milestoneEvents.kind, "ac_removed"))),
  );

const removeAc = (userId: string, ref: string, reason?: unknown) =>
  call(userId, "milestone", { verb: "remove-ac", ref, ...(reason === undefined ? {} : { reason }) });

beforeAll(async () => {
  fx = await seedMilestoneMemex("s608t5mcp");
  slugs = (await memexSlugsById(fx.memexId))!;
  page = { actorUserId: fx.actor.id, channel: "rest_ui" };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-608 ac-14, ac-5: an agent removes a milestone AC in Plan", () => {
  it("removes it with no reason: the row is removed, recorded as the agent's act on mcp, the reply leads with its ref", async () => {
    tagAc(AC(14));
    tagAc(AC(5));
    const ms = await milestoneWithAc("plan");
    const t = expectOk(await removeAc(fx.member.id, ms.acRef(ms.seq)));
    expect(t.startsWith(`ref: ${ms.acRef(ms.seq)} removed "Customers can pay by card"`), t).toBe(true);
    expect(t).toContain("no longer counts toward Done");
    const row = await acRow(ms, ms.seq);
    expect(row).toMatchObject({ status: "removed", removedByUserId: fx.member.id, removalReason: null, channel: "mcp" });
    const [event] = await removedEvents(ms);
    expect(event).toMatchObject({ channel: "mcp", actorUserId: fx.member.id, reason: null });
    // The read shows it apart, counted nowhere.
    const got = expectOk(await call(fx.actor.id, "get", { ref: ms.ref }));
    expect(got).toContain("Milestone ACs (0)");
    expect(got).toContain("Removed milestone ACs (1), not counted, newest first:");
  });

  it("get names the 20 newest removed ACs and counts the rest (std-39 cl-4: removals only grow)", async () => {
    tagAc(AC(14));
    const ms = await milestoneWithAc("plan");
    const removedSeqs: number[] = [ms.seq];
    await removeMilestoneAc(page, fx.memexId, ms.handle, ms.seq, {});
    for (let i = 0; i < 21; i += 1) {
      const ac = await addMilestoneAc(page, fx.memexId, ms.handle, `Removable ${i}`);
      await removeMilestoneAc(page, fx.memexId, ms.handle, ac.seq, {});
      removedSeqs.push(ac.seq);
    }
    const got = expectOk(await call(fx.actor.id, "get", { ref: ms.ref }));
    expect(got).toContain("Removed milestone ACs (22), not counted, newest first:");
    const named = got.split("\n").filter((l) => l.includes("[removed]"));
    expect(named).toHaveLength(20);
    expect(named[0]).toContain(ms.acRef(removedSeqs.at(-1)!));
    expect(got).toContain("… 2 more removed, not shown; each still reads by its ref.");
    expect(got).not.toContain(`${ms.acRef(ms.seq)} [removed]`);
  });

  it("a reason given in Plan is kept on the record and echoed in the reply as one quoted line", async () => {
    tagAc(AC(14));
    tagAc(AC(5));
    const ms = await milestoneWithAc("plan");
    const t = expectOk(await removeAc(fx.actor.id, ms.acRef(ms.seq), 'Covered by "billing"\nlater'));
    expect(t).toContain(`reason: "Covered by 'billing' later"`);
    expect((await acRow(ms, ms.seq)).removalReason).toBe('Covered by "billing"\nlater');
  });

  it("an AC in Plan is never accepted (spec-608 t-1), so a Plan removal never reports an acceptance", async () => {
    tagAc(AC(14));
    const ms = await milestoneWithAc("plan");
    await expect(
      setMilestoneAcAcceptance(page, fx.memexId, ms.handle, ms.seq, { kind: "accept" }),
    ).rejects.toMatchObject({ code: MILESTONE_NOT_STARTED_CODE });
    const t = expectOk(await removeAc(fx.actor.id, ms.acRef(ms.seq)));
    expect(t).not.toContain("Its acceptance went with it.");
    expect((await acRow(ms, ms.seq)).status).toBe("removed");
  });
});

describe("spec-608 ac-14, ac-5: after Start the verb hands the removal to a person", () => {
  it("is refused with words that send it to a person on the milestone page, and the AC is still active", async () => {
    tagAc(AC(14));
    tagAc(AC(5));
    const ms = await milestoneWithAc("in_progress");
    const t = expectRefused(await removeAc(fx.actor.id, ms.acRef(ms.seq), "No longer needed"), "a person", "milestone page");
    expect(t).toContain("Removing a milestone AC after the milestone has started");
    expect((await acRow(ms, ms.seq)).status).toBe("active");
    expect(await removedEvents(ms)).toEqual([]);
    // A person on the page still can.
    await removeMilestoneAc(page, fx.memexId, ms.handle, ms.seq, { reason: "No longer needed" });
    expect((await acRow(ms, ms.seq)).status).toBe("removed");
  });

  it("with no reason it is still the hand-to-a-person refusal, never the give-a-reason one", async () => {
    tagAc(AC(14));
    tagAc(AC(5));
    const ms = await milestoneWithAc("in_progress");
    const t = expectRefused(await removeAc(fx.actor.id, ms.acRef(ms.seq)), "a person", "milestone page");
    expect(t).not.toContain("Give a reason");
    expect((await acRow(ms, ms.seq)).status).toBe("active");
  });

  it("a Done milestone is refused, with reopening named as a person's act", async () => {
    tagAc(AC(5));
    const ms = await milestoneWithAc("done");
    expectRefused(await removeAc(fx.actor.id, ms.acRef(ms.seq), "Late"), "Done", "a person does this on the milestone page");
    expect((await acRow(ms, ms.seq)).status).toBe("active");
  });
});

describe("spec-608 ac-5: refusals with guidance", () => {
  it("an already-removed AC is refused, its record kept", async () => {
    tagAc(AC(5));
    const ms = await milestoneWithAc("plan");
    expectOk(await removeAc(fx.actor.id, ms.acRef(ms.seq), "First"));
    expectRefused(await removeAc(fx.actor.id, ms.acRef(ms.seq), "Second"), "was removed");
    expect((await acRow(ms, ms.seq)).removalReason).toBe("First");
  });

  it("a milestone ref with no AC, an unknown AC and an argument the verb does not take are refused by name", async () => {
    tagAc(AC(5));
    const ms = await milestoneWithAc("plan");
    expectRefused(await removeAc(fx.actor.id, ms.ref), "…/milestones/ms-N/acs/ac-N");
    expectRefused(await removeAc(fx.actor.id, ms.acRef(999)), "ac-999");
    // A number past the integer column is the same not-found, never a database error.
    expectRefused(await removeAc(fx.actor.id, ms.acRef(99999999999)), "not found", "ac-99999999999");
    const r = await call(fx.actor.id, "milestone", { verb: "remove-ac", ref: ms.acRef(ms.seq), statement: "x" });
    expectRefused(r, "does not take `statement`");
    expect((await acRow(ms, ms.seq)).status).toBe("active");
  });

  it("a non-member is refused with the not-found, and nothing is written", async () => {
    tagAc(AC(5));
    const ms = await milestoneWithAc("plan");
    const t = expectRefused(await removeAc(fx.outsider.id, ms.acRef(ms.seq)), "not found");
    expect(t).not.toContain("Customers can pay by card");
    expect((await acRow(ms, ms.seq)).status).toBe("active");
  });

  it("rides the existing tool: soft and additive (destructiveHint false), and the tool count is unchanged (std-54)", async () => {
    tagAc(AC(5));
    const entry = toolManifest.find((e) => e.name === "milestone")!;
    expect(entry.verbs["remove-ac"]).toEqual({ homePhase: null, readOnly: false, destructive: false });
    expect(entry.args).toContain("reason?");
    expect(toolManifest.length).toBeLessThanOrEqual(37);
    const registry = registryFor(fx.actor.id);
    expect(Object.keys(registry).length).toBe(toolManifest.length);
    expect(registry.milestone.annotations?.destructiveHint).toBe(false);
  });
});
