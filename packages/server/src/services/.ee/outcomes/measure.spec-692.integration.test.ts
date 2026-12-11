// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-4 (ac-1) — an agent gives a behaviour a measure and changes it, through the
// `measure` verb on the existing `milestone` tool, driven through createMcpServer's
// registered handlers (the spec-608 remove-ac test's pattern), and through the service
// behind it:
//   - a first measure takes the event key, the target and the window together; an
//     incomplete one is refused naming what is missing, and nothing is written;
//   - the target or window changes with a reason, kept with who and when; without a reason,
//     or with nothing changed, it is refused;
//   - the event key cannot change once set (spec-684 dec-4), and one event key counts for
//     one behaviour in a Memex;
//   - a removed criterion and an archived Outcome are refused as every milestone AC write is;
//   - the verb is additive: the tool keeps destructiveHint false and the tool count is
//     unchanged (std-54).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { toolManifest } from "@memex/shared";
import { db } from "../../../db/connection.js";
import { milestoneAcs } from "../../../db/schema.js";
import { createMcpServer } from "../../../mcp/tools.js";
import { memexSlugsById } from "../../../mcp/refs.js";
import type { RequestCtx } from "../../mutate.js";
import { addMilestoneAc, archiveMilestone, createMilestone, removeMilestoneAc } from "../../milestones/index.js";
import { cleanupMilestoneFixtures, seedMilestoneMemex, type MilestoneFixtureMemex } from "../../milestones/__test__/fixtures.js";
import { setBehaviourMeasure } from "./measure.js";

const AC1 = "mindset-prod/memex-building-itself/specs/spec-692/acs/ac-1";
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<
  string,
  { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult>; annotations?: { destructiveHint?: boolean } }
>;
const registry = (userId: string) => (createMcpServer(userId) as unknown as { _registeredTools: Registry })._registeredTools;
const call = (userId: string, args: Record<string, unknown>) => registry(userId).milestone.handler({ verb: "measure", ...args }, {});
const text = (r: ToolResult) => r.content.map((c) => c.text).join("\n");

let fx: MilestoneFixtureMemex;
let slugs: { namespace: string; memex: string };
let ctx: RequestCtx;
let n = 0;
const tag = `${Date.now().toString(36)}-${process.env.VITEST_POOL_ID ?? "0"}`;

/** A fresh Outcome with one criterion, its refs and the row's id. */
async function behaviour() {
  n += 1;
  const ms = await createMilestone(ctx, fx.memexId, { title: `Measured ${n}`, ownerUserId: fx.actor.id, tag: { kind: "new", value: `measure-${tag}-${n}` } });
  const ac = await addMilestoneAc(ctx, fx.memexId, ms.handle, "New people sign up");
  const msRef = `${slugs.namespace}/${slugs.memex}/milestones/${ms.handle}`;
  return { handle: ms.handle, id: ac.id, seq: ac.seq, msRef, acRef: `${msRef}/acs/ac-${ac.seq}`, key: `m.${tag}.${n}` };
}
const row = async (id: string) => (await db.select().from(milestoneAcs).where(eq(milestoneAcs.id, id)))[0]!;

beforeAll(async () => {
  fx = await seedMilestoneMemex("measure");
  slugs = (await memexSlugsById(fx.memexId))!;
  ctx = { actorUserId: fx.actor.id, channel: "rest_ui" };
});
afterAll(() => cleanupMilestoneFixtures());

describe("spec-692 t-4: milestone(verb: 'measure') (ac-1)", () => {
  it("sets a whole measure, attributed to the agent's user, and the reply names it by ref", async () => {
    tagAc(AC1);
    const b = await behaviour();
    const res = await call(fx.member.id, { ref: b.acRef, measure: { eventKey: b.key, target: 50, windowDays: 28 } });
    const t = text(res);
    expect(res.isError, t).toBeFalsy();
    expect(t).not.toMatch(UUID_RE);
    expect(t).toContain(`ref: ${b.acRef} measure set`);
    expect(t).toContain(`event ${b.key} · target 50 people in 28 days`);
    expect(t).toContain(`get({ ref: "${b.msRef}", view: "measures" })`);
    const r = await row(b.id);
    expect([r.measureEventKey, r.measureTarget, r.measureWindowDays]).toEqual([b.key, 50, 28]);
    expect(r.measureChangedByUserId).toBe(fx.member.id);
    expect(r.measureChangedAt).not.toBeNull();
    expect(r.channel).toBe("mcp");
  });

  it("refuses an incomplete first measure, naming what is missing, and writes nothing", async () => {
    tagAc(AC1);
    const b = await behaviour();
    const res = await call(fx.member.id, { ref: b.acRef, measure: { eventKey: b.key, target: 50 } });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("missing: windowDays");
    const nothing = await call(fx.member.id, { ref: b.acRef, measure: {} });
    expect(nothing.isError).toBe(true);
    expect(text(nothing)).toContain("Nothing to set");
    expect((await row(b.id)).measureEventKey).toBeNull();
  });

  it("refuses values out of bounds before anything is read", async () => {
    tagAc(AC1);
    const b = await behaviour();
    for (const measure of [
      { eventKey: "has space", target: 5, windowDays: 7 },
      { eventKey: b.key, target: 0, windowDays: 7 },
      { eventKey: b.key, target: 5, windowDays: 91 },
    ]) {
      const res = await call(fx.member.id, { ref: b.acRef, measure });
      expect(res.isError, JSON.stringify(measure)).toBe(true);
    }
    expect((await row(b.id)).measureEventKey).toBeNull();
  });

  it("changes the target or window with a reason, kept with who and when; refuses one with no reason or no change", async () => {
    tagAc(AC1);
    const b = await behaviour();
    await setBehaviourMeasure(ctx, fx.memexId, b.handle, b.seq, { eventKey: b.key, target: 50, windowDays: 28 });

    const noReason = await call(fx.member.id, { ref: b.acRef, measure: { target: 80 } });
    expect(noReason.isError).toBe(true);
    expect(text(noReason)).toContain("needs a reason");

    const same = await call(fx.member.id, { ref: b.acRef, measure: { target: 50 }, reason: "no change" });
    expect(same.isError).toBe(true);
    expect(text(same)).toContain("nothing to change");

    const changed = await call(fx.member.id, { ref: b.acRef, measure: { target: 80, windowDays: 14 }, reason: "Baseline was low" });
    expect(changed.isError, text(changed)).toBeFalsy();
    expect(text(changed)).toContain("measure changed");
    expect(text(changed)).toContain("(was target 50 in 28 days)");
    const r = await row(b.id);
    expect([r.measureEventKey, r.measureTarget, r.measureWindowDays, r.measureChangeReason]).toEqual([b.key, 80, 14, "Baseline was low"]);
    expect(r.measureChangedByUserId).toBe(fx.member.id);
  });

  it("never changes the event key once set, and one event key counts for one behaviour in a Memex", async () => {
    tagAc(AC1);
    const b = await behaviour();
    const other = await behaviour();
    await setBehaviourMeasure(ctx, fx.memexId, b.handle, b.seq, { eventKey: b.key, target: 50, windowDays: 28 });

    const rekey = await call(fx.member.id, { ref: b.acRef, measure: { eventKey: `${b.key}.v2`, target: 60 }, reason: "rename" });
    expect(rekey.isError).toBe(true);
    expect(text(rekey)).toContain("cannot change once set");
    // The same key again is not a change of key.
    const sameKey = await call(fx.member.id, { ref: b.acRef, measure: { eventKey: b.key, target: 60 }, reason: "raise" });
    expect(sameKey.isError, text(sameKey)).toBeFalsy();

    const taken = await call(fx.member.id, { ref: other.acRef, measure: { eventKey: b.key, target: 5, windowDays: 7 } });
    expect(taken.isError).toBe(true);
    expect(text(taken)).toContain("already measured by another behaviour");
    expect((await row(other.id)).measureEventKey).toBeNull();
    expect((await row(b.id)).measureEventKey).toBe(b.key);
  });

  it("refuses a removed criterion, an archived Outcome, a milestone ref and a non-member", async () => {
    tagAc(AC1);
    const removed = await behaviour();
    await removeMilestoneAc(ctx, fx.memexId, removed.handle, removed.seq, { reason: "gone" });
    const r1 = await call(fx.member.id, { ref: removed.acRef, measure: { eventKey: removed.key, target: 5, windowDays: 7 } });
    expect(r1.isError).toBe(true);
    expect(text(r1)).toContain("was removed");

    const archived = await behaviour();
    await archiveMilestone(ctx, fx.memexId, archived.handle, "parked");
    const r2 = await call(fx.member.id, { ref: archived.acRef, measure: { eventKey: archived.key, target: 5, windowDays: 7 } });
    expect(r2.isError).toBe(true);

    const plain = await behaviour();
    const r3 = await call(fx.member.id, { ref: plain.msRef, measure: { eventKey: plain.key, target: 5, windowDays: 7 } });
    expect(r3.isError).toBe(true);
    expect(text(r3)).toContain("milestone AC ref");

    const r4 = await call(fx.outsider.id, { ref: plain.acRef, measure: { eventKey: plain.key, target: 5, windowDays: 7 } });
    expect(r4.isError).toBe(true);
    expect((await row(plain.id)).measureEventKey).toBeNull();
  });

  it("refuses an argument another verb takes, by name", async () => {
    const b = await behaviour();
    const res = await call(fx.member.id, { ref: b.acRef, measure: { eventKey: b.key, target: 5, windowDays: 7 }, statement: "x" });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("does not take `statement`");
  });

  it("is a verb on the existing tool: not destructive, in the manifest, no new tool (std-54)", () => {
    tagAc(AC1);
    const entry = toolManifest.find((t) => t.name === "milestone")!;
    expect(entry.verbs.measure).toEqual({ homePhase: null, readOnly: false, destructive: false });
    expect(entry.args).toContain("measure?");
    expect(registry(fx.member.id).milestone.annotations?.destructiveHint).toBe(false);
    expect(toolManifest.filter((t) => t.name === "measure")).toHaveLength(0);
  });
});
