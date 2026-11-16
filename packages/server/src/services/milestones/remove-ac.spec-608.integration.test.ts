// spec-608 t-3 (dec-1, dec-2) — removing a milestone AC, and every reader counting the
// active ACs only. Asserted through the real entry points: removeMilestoneAc (the one write
// path every surface will call), getMilestone (the page's and MCP's read), the Mark done
// check and the stage machine (stage.ts), Start (lifecycle.ts) and the MCP `get` tool.
//
//   - dec-1: in Plan any channel may remove, the reason optional; after Start (In progress,
//     Sign off) only a person on the page (rest_ui) may, refused for every other channel
//     before the transaction, and the reason is required; Done and an archived milestone
//     refuse. An already-removed AC is refused, and so is every other AC write on it.
//   - dec-2: the row keeps its words and gains who / when / why; an accepted AC loses its
//     acceptance, note and exception in the same UPDATE; one ac_removed event keeps the AC as
//     it stood (acceptance included, dec-8's shape) with the std-32 stamps.
//   - readers: ACs accepted, the Sign off view's Mark done, the Mark done check and the gate
//     itself, the original plan, the Done record and MCP `get` count active ACs only; the
//     detail carries the removed ones apart, for the page's "Removed (n)" group; ac-N is
//     never reused.
// Each test seeds its own milestone (std-37).
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, asc, eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  AC_ALREADY_REMOVED_CODE,
  AC_REMOVAL_NEEDS_REASON_CODE,
  MILESTONE_AC_REMOVAL_REASON_MAX,
  MILESTONE_DONE_CODE,
} from "@memex/shared";
import { db } from "../../db/connection.js";
import { documentTags, documents, milestoneAcs, milestoneEvents } from "../../db/schema.js";
import { ConflictError, NotFoundError, ValidationError } from "../../types/errors.js";
import { bus, type ChangeEvent } from "../bus.js";
import type { RequestCtx } from "../mutate.js";
import { createMcpServer } from "../../mcp/tools.js";
import { memexSlugsById } from "../../mcp/refs.js";
import { addMilestoneAc, editMilestoneAc } from "./acs.js";
import { setMilestoneAcAcceptance } from "./acceptance.js";
import { editMilestoneAcEvidence } from "./evidence.js";
import { archiveMilestone } from "./lifecycle.js";
import { getMilestone, type MilestoneDetail } from "./reads.js";
import { removeMilestoneAc } from "./remove-ac.js";
import { changeMilestoneStage, getMarkDoneCheck } from "./stage.js";
import { cleanupMilestoneFixtures, seedMilestoneMemex, type MilestoneFixtureMemex } from "./__test__/fixtures.js";
import {
  markDoneThroughStageMachine,
  seedAcceptanceMilestone,
  signOffAcceptanceMilestone,
  startAcceptanceMilestone,
  type AcceptanceFixture,
} from "./__test__/acceptance-fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-608/acs/ac-${n}`;

let fx: MilestoneFixtureMemex;
let pageCtx: RequestCtx;
let memberPageCtx: RequestCtx;
let captured: ChangeEvent[] = [];
let unsubscribe: () => void = () => {};

beforeAll(async () => {
  fx = await seedMilestoneMemex("s608rm");
  pageCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  memberPageCtx = { actorUserId: fx.member.id, channel: "rest_ui" };
  unsubscribe = bus.subscribe({ memexId: fx.memexId }, (e) => captured.push(e));
});

afterAll(async () => {
  unsubscribe();
  await cleanupMilestoneFixtures();
});

const ctxOn = (channel: NonNullable<RequestCtx["channel"]>): RequestCtx => ({ actorUserId: fx.member.id, channel });

async function acRow(milestoneId: string, seq: number) {
  const [row] = await db
    .select()
    .from(milestoneAcs)
    .where(and(eq(milestoneAcs.milestoneId, milestoneId), eq(milestoneAcs.seq, seq)));
  return row;
}

async function removalEvents(ms: AcceptanceFixture) {
  return db
    .select()
    .from(milestoneEvents)
    .where(and(eq(milestoneEvents.milestoneId, ms.milestoneId), eq(milestoneEvents.kind, "ac_removed")))
    .orderBy(asc(milestoneEvents.createdAt), asc(milestoneEvents.id));
}

async function refusal(op: Promise<unknown>): Promise<Error & { code?: string }> {
  const err = await op.then(
    () => null,
    (e: unknown) => e as Error & { code?: string },
  );
  expect(err, "expected the removal to be refused").not.toBeNull();
  return err as Error & { code?: string };
}

/** Make every member Spec of the milestone Done (fixture setup: Mark done needs it). */
async function membersDone(ms: AcceptanceFixture): Promise<void> {
  await db
    .update(documents)
    .set({ status: "done", statusChangedAt: new Date() })
    .where(sql`${documents.id} IN (SELECT ${documentTags.docId} FROM ${documentTags} WHERE ${documentTags.tagId} = ${ms.tagId})`);
}

async function read(ms: AcceptanceFixture): Promise<MilestoneDetail> {
  const detail = await getMilestone(fx.memexId, ms.milestoneId);
  if (!detail) throw new Error("fixture milestone not readable");
  return detail;
}

// ── who may remove, when (dec-1) ────────────────────────────────────────────

describe("removeMilestoneAc in Plan", () => {
  it("any channel may remove, without a reason; the row keeps its words and gains who and when", async () => {
    tagAc(AC(13));
    tagAc(AC(1));
    for (const channel of ["rest_ui", "mcp", "in_app_agent", "server"] as const) {
      const ms = await seedAcceptanceMilestone(fx, `plan-${channel}`);
      const removed = await removeMilestoneAc(ctxOn(channel), fx.memexId, ms.handle, ms.seq, {});
      expect(removed, channel).toMatchObject({ handle: `ac-${ms.seq}`, removalReason: null, acceptanceCleared: false });
      const row = await acRow(ms.milestoneId, ms.seq);
      expect(row, channel).toMatchObject({
        status: "removed",
        statement: "Customers can pay by card",
        removedByUserId: fx.member.id,
        removedByName: fx.member.name,
        removalReason: null,
        channel,
      });
      expect(row.removedAt).toBeInstanceOf(Date);
    }
  });

  it("keeps a reason when one is given, trimmed", async () => {
    tagAc(AC(13));
    const ms = await seedAcceptanceMilestone(fx, "plan-reason");
    await removeMilestoneAc(pageCtx, fx.memexId, ms.handle, ms.seq, { reason: "  Folded into ac-2  " });
    expect((await acRow(ms.milestoneId, ms.seq)).removalReason).toBe("Folded into ac-2");
  });
});

describe("removeMilestoneAc after Start", () => {
  it("in In progress, a person on the page removes with a reason", async () => {
    tagAc(AC(13));
    const ms = await seedAcceptanceMilestone(fx, "inprogress");
    await startAcceptanceMilestone(fx, ms);
    await removeMilestoneAc(memberPageCtx, fx.memexId, ms.handle, ms.seq, { reason: "No longer part of the outcome" });
    expect(await acRow(ms.milestoneId, ms.seq)).toMatchObject({
      status: "removed",
      removalReason: "No longer part of the outcome",
      channel: "rest_ui",
    });
  });

  it("in Sign off, a person on the page removes with a reason", async () => {
    tagAc(AC(13));
    const ms = await seedAcceptanceMilestone(fx, "signoff");
    await signOffAcceptanceMilestone(fx, ms);
    await removeMilestoneAc(pageCtx, fx.memexId, ms.handle, ms.seq, { reason: "Out of scope after review" });
    expect((await acRow(ms.milestoneId, ms.seq)).status).toBe("removed");
  });

  it("refuses a missing or blank reason in In progress and Sign off, and writes nothing", async () => {
    tagAc(AC(13));
    for (const stage of ["in_progress", "sign_off"] as const) {
      const ms = await seedAcceptanceMilestone(fx, `noreason-${stage}`);
      if (stage === "in_progress") await startAcceptanceMilestone(fx, ms);
      else await signOffAcceptanceMilestone(fx, ms);
      for (const input of [{}, { reason: null }, { reason: "   \n " }]) {
        const err = await refusal(removeMilestoneAc(pageCtx, fx.memexId, ms.handle, ms.seq, input));
        expect(err, `${stage} ${JSON.stringify(input)}`).toBeInstanceOf(ValidationError);
        expect(err.code).toBe(AC_REMOVAL_NEEDS_REASON_CODE);
      }
      expect((await acRow(ms.milestoneId, ms.seq)).status, stage).toBe("active");
      expect(await removalEvents(ms), stage).toHaveLength(0);
    }
  });

  it("refuses every channel but rest_ui, with the people-only words, and the AC stays active", async () => {
    tagAc(AC(13));
    tagAc(AC(14));
    const ms = await seedAcceptanceMilestone(fx, "agents");
    await startAcceptanceMilestone(fx, ms);
    captured = [];
    for (const channel of ["mcp", "in_app_agent", "server"] as const) {
      const err = await refusal(
        removeMilestoneAc(ctxOn(channel), fx.memexId, ms.handle, ms.seq, { reason: "An agent thinks so" }),
      );
      expect(err, channel).toBeInstanceOf(ValidationError);
      expect(err.message, channel).toMatch(/is done by a person, on the milestone page/);
    }
    expect((await acRow(ms.milestoneId, ms.seq)).status).toBe("active");
    expect(await removalEvents(ms)).toHaveLength(0);
    expect(captured).toHaveLength(0);
  });

  it("refuses on a Done milestone with MILESTONE_DONE_CODE, and writes nothing", async () => {
    tagAc(AC(13));
    const ms = await seedAcceptanceMilestone(fx, "done");
    await signOffAcceptanceMilestone(fx, ms);
    await membersDone(ms);
    await markDoneThroughStageMachine(fx, ms);
    const err = await refusal(removeMilestoneAc(pageCtx, fx.memexId, ms.handle, ms.seq, { reason: "Too late" }));
    expect(err).toBeInstanceOf(ConflictError);
    expect(err.code).toBe(MILESTONE_DONE_CODE);
    expect((await acRow(ms.milestoneId, ms.seq)).status).toBe("active");
    expect(await removalEvents(ms)).toHaveLength(0);
  });

  it("refuses on an archived milestone as archived (spec-599 ac-17), and writes nothing", async () => {
    tagAc(AC(13));
    const ms = await seedAcceptanceMilestone(fx, "archived");
    await archiveMilestone(pageCtx, fx.memexId, ms.handle, "Archived in a test");
    const err = await refusal(removeMilestoneAc(pageCtx, fx.memexId, ms.handle, ms.seq, {}));
    expect(err).toMatchObject({ code: "milestone_archived", message: `${ms.handle} is archived. Restore it to change it.` });
    expect((await acRow(ms.milestoneId, ms.seq)).status).toBe("active");
  });

  it("refuses an AC that is already removed, and an AC the milestone lacks", async () => {
    tagAc(AC(13));
    const ms = await seedAcceptanceMilestone(fx, "twice");
    await removeMilestoneAc(pageCtx, fx.memexId, ms.handle, ms.seq, {});
    const again = await refusal(removeMilestoneAc(pageCtx, fx.memexId, ms.handle, ms.seq, { reason: "Again" }));
    expect(again).toBeInstanceOf(ConflictError);
    expect(again.code).toBe(AC_ALREADY_REMOVED_CODE);
    expect(await removalEvents(ms)).toHaveLength(1);
    expect(await refusal(removeMilestoneAc(pageCtx, fx.memexId, ms.handle, 99, {}))).toBeInstanceOf(NotFoundError);
  });

  it("a removed AC can no longer be edited, accepted or given evidence", async () => {
    tagAc(AC(1));
    tagAc(AC(13));
    const ms = await seedAcceptanceMilestone(fx, "frozen");
    await startAcceptanceMilestone(fx, ms);
    await removeMilestoneAc(pageCtx, fx.memexId, ms.handle, ms.seq, { reason: "Gone" });
    const writes = [
      () => editMilestoneAc(pageCtx, fx.memexId, ms.handle, ms.seq, "New words"),
      () => setMilestoneAcAcceptance(pageCtx, fx.memexId, ms.handle, ms.seq, { kind: "accept" }),
      () => editMilestoneAcEvidence(pageCtx, fx.memexId, ms.handle, ms.seq, { add: "Evidence" }),
    ];
    for (const w of writes) {
      const err = await refusal(w());
      expect(err).toBeInstanceOf(ConflictError);
      expect(err.code).toBe(AC_ALREADY_REMOVED_CODE);
    }
    expect(await acRow(ms.milestoneId, ms.seq)).toMatchObject({ statement: "Customers can pay by card", acceptedAt: null });
  });
});

// ── the row and its history (dec-2) ─────────────────────────────────────────

describe("removing an accepted AC", () => {
  it("clears the acceptance, note and exception in the same write, and records one ac_removed event", async () => {
    tagAc(AC(13));
    tagAc(AC(15));
    tagAc(AC(1));
    const ms = await seedAcceptanceMilestone(fx, "accepted");
    await startAcceptanceMilestone(fx, ms);
    await setMilestoneAcAcceptance(pageCtx, fx.memexId, ms.handle, ms.seq, {
      kind: "accept",
      exception: "Amex lands next quarter",
      note: "Checked with finance",
    });
    const before = await acRow(ms.milestoneId, ms.seq);
    captured = [];

    const removed = await removeMilestoneAc(memberPageCtx, fx.memexId, ms.handle, ms.seq, {
      reason: "The card work moved to another milestone",
    });

    expect(removed.acceptanceCleared).toBe(true);
    const after = await acRow(ms.milestoneId, ms.seq);
    expect(after).toMatchObject({
      status: "removed",
      statement: "Customers can pay by card",
      acceptedAt: null,
      acceptedBy: null,
      note: null,
      exception: null,
      removedByUserId: fx.member.id,
      removedByName: fx.member.name,
      removalReason: "The card work moved to another milestone",
      actorUserId: fx.member.id,
      actorName: fx.member.name,
      channel: "rest_ui",
    });

    const events = await removalEvents(ms);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      milestoneHandle: ms.handle,
      reason: "The card work moved to another milestone",
      actorUserId: fx.member.id,
      actorName: fx.member.name,
      channel: "rest_ui",
      specId: null,
    });
    // dec-8's shape: the AC as it stood, its acceptance included, so nothing is lost.
    expect(events[0].fromValue).toEqual({
      ac: `ac-${ms.seq}`,
      seq: ms.seq,
      statement: "Customers can pay by card",
      acceptedBy: fx.actor.name,
      acceptedAt: before.acceptedAt!.toISOString(),
      exception: "Amex lands next quarter",
      note: "Checked with finance",
    });
    expect(events[0].toValue).toEqual({ ac: `ac-${ms.seq}`, seq: ms.seq, status: "removed" });
    // One change on the bus, the AC's, scoped to its milestone like every AC write (std-8).
    expect(captured.map((e) => `${e.entity}/${e.action}`)).toEqual(["milestone_ac/removed"]);
    expect(captured[0]).toMatchObject({ docId: ms.milestoneId });
    expect(captured[0].payload).toMatchObject({ milestone: ms.handle, ac: `ac-${ms.seq}`, acceptanceCleared: true });
  });
});

describe("the removal reason is plain text (cleanAcText)", () => {
  it("refuses control characters, non-text and an over-long reason before anything is written", async () => {
    tagAc(AC(18));
    const ms = await seedAcceptanceMilestone(fx, "reason-text");
    const bad: unknown[] = ["Bell\u0007", 42, "x".repeat(MILESTONE_AC_REMOVAL_REASON_MAX + 1)];
    for (const reason of bad) {
      const err = await refusal(
        removeMilestoneAc(pageCtx, fx.memexId, ms.handle, ms.seq, { reason } as { reason: string }),
      );
      expect(err, String(reason).slice(0, 20)).toBeInstanceOf(ValidationError);
    }
    expect((await acRow(ms.milestoneId, ms.seq)).status).toBe("active");
  });

  it("keeps markdown and HTML literally, multi-line allowed, and reads it back unchanged", async () => {
    tagAc(AC(18));
    const ms = await seedAcceptanceMilestone(fx, "reason-literal");
    const reason = "**Not** needed <b>now</b>\nsee [this](javascript:alert(1))";
    await removeMilestoneAc(pageCtx, fx.memexId, ms.handle, ms.seq, { reason });
    const detail = await read(ms);
    expect(detail.removedAcs[0].removalReason).toBe(reason);
    expect(detail.removedAcs[0].text).toContain(reason);
  });
});

// ── readers count active ACs only ───────────────────────────────────────────

describe("a removed AC leaves every count", () => {
  it("leaves ACs accepted and the AC list, and sits in removedAcs with who, when and why", async () => {
    tagAc(AC(16));
    tagAc(AC(2));
    tagAc(AC(1));
    const ms = await seedAcceptanceMilestone(fx, "counts");
    const second = await addMilestoneAc(pageCtx, fx.memexId, ms.handle, "Receipts are emailed");
    await startAcceptanceMilestone(fx, ms);
    await setMilestoneAcAcceptance(pageCtx, fx.memexId, ms.handle, ms.seq, { kind: "accept" });
    expect((await read(ms)).facts.acsAccepted).toMatchObject({ accepted: 1, total: 2, text: "1/2" });

    await removeMilestoneAc(memberPageCtx, fx.memexId, ms.handle, second.seq, { reason: "Emails are another team's" });

    const detail = await read(ms);
    expect(detail.facts.acsAccepted).toMatchObject({ accepted: 1, total: 1, text: "1/1" });
    expect(detail.acs.map((a) => a.seq)).toEqual([ms.seq]);
    expect(detail.removedAcs).toHaveLength(1);
    const removed = detail.removedAcs[0];
    expect(removed).toMatchObject({
      seq: second.seq,
      handle: `ac-${second.seq}`,
      statement: "Receipts are emailed",
      removedByName: fx.member.name,
      removalReason: "Emails are another team's",
    });
    expect(removed.removedAt).toBeInstanceOf(Date);
    expect(removed.text).toMatch(
      new RegExp(`^ac-${second.seq} · Removed \\d{1,2} [A-Z][a-z]{2} \\d{4} by ${fx.member.name}: Emails are another team's$`),
    );
  });

  it("a removal in Plan leaves the AC out of the original plan Start records", async () => {
    tagAc(AC(16));
    const ms = await seedAcceptanceMilestone(fx, "plan-start");
    const second = await addMilestoneAc(pageCtx, fx.memexId, ms.handle, "Receipts are emailed");
    await removeMilestoneAc(pageCtx, fx.memexId, ms.handle, second.seq, {});
    await startAcceptanceMilestone(fx, ms);
    const detail = await read(ms);
    expect(detail.originalPlan?.acs.map((a) => a.statement)).toEqual(["Customers can pay by card"]);
    expect(detail.originalPlan?.acCount).toBe(1);
  });

  it("the Mark done gate passes once the only unaccepted AC is removed, and the Done record says n removed", async () => {
    tagAc(AC(16));
    tagAc(AC(2));
    const ms = await seedAcceptanceMilestone(fx, "gate");
    const second = await addMilestoneAc(pageCtx, fx.memexId, ms.handle, "Receipts are emailed");
    await signOffAcceptanceMilestone(fx, ms);
    await setMilestoneAcAcceptance(pageCtx, fx.memexId, ms.handle, ms.seq, { kind: "accept" });
    await membersDone(ms);

    const held = await getMarkDoneCheck(fx.memexId, ms.handle);
    expect(held.ready).toBe(false);
    expect(held.acsNotAccepted.map((a) => a.seq)).toEqual([second.seq]);
    expect((await read(ms)).signOff?.markDone).toMatchObject({ ready: false, acsNotAccepted: 1 });

    await removeMilestoneAc(pageCtx, fx.memexId, ms.handle, second.seq, { reason: "Not needed for launch" });

    const check = await getMarkDoneCheck(fx.memexId, ms.handle);
    expect(check).toMatchObject({ ready: true, acsNotAccepted: [] });
    expect(check.warnings.noAcs).toBe(false);
    expect(check.summary.join("\n")).toContain("1 milestone AC accepted");
    expect((await read(ms)).signOff?.markDone).toMatchObject({ ready: true, acsNotAccepted: 0 });

    await changeMilestoneStage(pageCtx, fx.memexId, ms.handle, "done");
    const done = await read(ms);
    expect(done.stage).toBe("done");
    const record = done.done!.record;
    expect(record.acs.map((a) => a.seq)).toEqual([ms.seq]);
    expect(record.removedAcs).toEqual([
      expect.objectContaining({
        seq: second.seq,
        statement: "Receipts are emailed",
        removedBy: fx.actor.name,
        reason: "Not needed for launch",
      }),
    ]);
    expect(done.done!.rows.acceptance).toContain("1 removed");
    expect(done.done!.rows.acceptance.join("\n")).toContain(`ac-${second.seq}: Receipts are emailed · Removed`);
  });

  it("with every AC removed, the gate warns that there are no ACs", async () => {
    tagAc(AC(16));
    const ms = await seedAcceptanceMilestone(fx, "none-left");
    await signOffAcceptanceMilestone(fx, ms);
    await removeMilestoneAc(pageCtx, fx.memexId, ms.handle, ms.seq, { reason: "Not needed" });
    await membersDone(ms);
    const check = await getMarkDoneCheck(fx.memexId, ms.handle);
    expect(check).toMatchObject({ ready: true, acsNotAccepted: [] });
    expect(check.warnings.noAcs).toBe(true);
  });

  it("never reuses a removed AC's seq", async () => {
    tagAc(AC(16));
    const ms = await seedAcceptanceMilestone(fx, "seq");
    const second = await addMilestoneAc(pageCtx, fx.memexId, ms.handle, "Receipts are emailed");
    await removeMilestoneAc(pageCtx, fx.memexId, ms.handle, second.seq, {});
    const third = await addMilestoneAc(pageCtx, fx.memexId, ms.handle, "Refunds are possible");
    expect(third.seq).toBe(second.seq + 1);
    const detail = await read(ms);
    expect(detail.acs.map((a) => a.seq)).toEqual([ms.seq, third.seq]);
    expect(detail.removedAcs.map((a) => a.seq)).toEqual([second.seq]);
  });
});

// ── MCP get ─────────────────────────────────────────────────────────────────

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

async function mcpGet(ref: string, view?: string): Promise<string> {
  const server = createMcpServer(fx.actor.id) as unknown as { _registeredTools: Registry };
  const r = await server._registeredTools.get.handler(view ? { ref, view } : { ref }, {});
  const text = r.content.map((c) => c.text).join("\n");
  expect(r.isError, text).toBeFalsy();
  return text;
}

describe("MCP get counts active ACs and lists the removed ones apart", () => {
  it("get ms-N counts the active ACs; get on the removed AC's ref reads it as removed", async () => {
    tagAc(AC(16));
    tagAc(AC(1));
    const slugs = (await memexSlugsById(fx.memexId))!;
    const ms = await seedAcceptanceMilestone(fx, "mcp-get");
    const second = await addMilestoneAc(pageCtx, fx.memexId, ms.handle, "Receipts are emailed");
    await startAcceptanceMilestone(fx, ms);
    await removeMilestoneAc(pageCtx, fx.memexId, ms.handle, second.seq, { reason: "Emails are another team's" });
    const msRef = `${slugs.namespace}/${slugs.memex}/milestones/${ms.handle}`;

    const text = await mcpGet(msRef);
    expect(text).toContain("ACs accepted: 0/1");
    expect(text).toContain("Milestone ACs (1)");
    expect(text).toContain("Removed milestone ACs (1)");
    expect(text).toContain(`ac-${second.seq} · Removed`);

    const acText = await mcpGet(`${msRef}/acs/ac-${second.seq}`);
    expect(acText).toContain("[removed]");
    expect(acText).toContain("Receipts are emailed");
    expect(acText).toContain("Emails are another team's");
  });

  it("the history names the removed AC and its reason, never \"— → —\"", async () => {
    tagAc(AC(15));
    tagAc(AC(1));
    const slugs = (await memexSlugsById(fx.memexId))!;
    const ms = await seedAcceptanceMilestone(fx, "mcp-history");
    const second = await addMilestoneAc(pageCtx, fx.memexId, ms.handle, "Receipts are emailed");
    await startAcceptanceMilestone(fx, ms);
    await setMilestoneAcAcceptance(pageCtx, fx.memexId, ms.handle, ms.seq, { kind: "accept" });
    await removeMilestoneAc(pageCtx, fx.memexId, ms.handle, ms.seq, { reason: "Cards moved to ms-9" });
    await removeMilestoneAc(pageCtx, fx.memexId, ms.handle, second.seq, { reason: "Emails are another team's" });
    const msRef = `${slugs.namespace}/${slugs.memex}/milestones/${ms.handle}`;

    for (const text of [await mcpGet(msRef), await mcpGet(msRef, "history")]) {
      expect(text).toContain(`milestone AC ac-${ms.seq} removed, its acceptance with it`);
      expect(text).toMatch(new RegExp(`milestone AC ac-${second.seq} removed · by [^\\n]+ · reason: "Emails are another team's"`));
      expect(text).not.toMatch(/ac removed: /);
    }
  });
});
