// spec-593 t-7 — the "a change after Start needs a reason" smoke's steps, run in-process
// against a local database (std-17's live run is the deploy tail's, after merge + deploy;
// this is the offline proof that the steps and shapes match what the deployed code renders).
//
// On the seeded started milestone (db/seed-smoke-milestones.ts), the smoke's calls
// (__smoke__/milestones.spec-593.smoke.test.ts) are replayed call for call through
// createMcpServer's registered handlers: take the member Spec out (`spec update`
// removeTags) → `get` shows "Needs a reason (1)" → `milestone reason` → back to zero; put
// it back (`spec update` tags) → that rejoin needs a reason too (dec-4: after a reasoned
// leave, a reason-less join is a new change) → answer it → zero again. Twice, because the
// smoke runs on every deploy and must leave the fixture as it found it: the Spec a member,
// nothing pending. A run cut short in between is put right by the next seed. The pure
// helpers (milestone-smoke-steps.ts) are also checked to say what is wrong with a bad reply.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documentTags, documents, milestones } from "../db/schema.js";
import { seedSmokeMilestones } from "../db/seed-smoke-milestones.js";
import { readPendingReasons } from "../services/milestones/index.js";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";
import {
  SMOKE_LEAVE_REASON,
  SMOKE_REJOIN_REASON,
  SMOKE_STARTED_MILESTONE_TITLE,
  findMilestoneRef,
  firstMemberSpecRef,
  milestoneTagOf,
  needsReasonProblems,
  pendingCountOf,
  reasonReplyProblems,
} from "../__smoke__/milestone-smoke-steps.js";

const AC26 = "mindset-prod/memex-building-itself/specs/spec-593/acs/ac-26";
const MEMBER_TITLE = "Smoke started milestone member (spec-592)";

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

let fx: MilestoneFixtureMemex;
let memexArg: string;

/** One MCP tool call as the smoke makes it; the text, after asserting it was not refused. */
async function mcpText(tool: string, args: Record<string, unknown>): Promise<string> {
  const server = createMcpServer(fx.actor.id) as unknown as { _registeredTools: Registry };
  const r = await server._registeredTools[tool].handler(args, {});
  const text = r.content.map((c) => c.text).join("\n");
  expect(Boolean(r.isError), text).toBe(false);
  return text;
}

/** The started fixture as the database holds it: is its Spec a member, and what is pending. */
async function fixtureState() {
  const [m] = await db
    .select({ id: documents.id, tagId: milestones.tagId })
    .from(documents)
    .innerJoin(milestones, eq(milestones.documentId, documents.id))
    .where(and(eq(documents.memexId, fx.memexId), eq(documents.title, SMOKE_STARTED_MILESTONE_TITLE)));
  const [spec] = await db
    .select({ id: documents.id, status: documents.status })
    .from(documents)
    .where(and(eq(documents.memexId, fx.memexId), eq(documents.title, MEMBER_TITLE)));
  const tagged = await db
    .select({ docId: documentTags.docId })
    .from(documentTags)
    .where(and(eq(documentTags.docId, spec.id), eq(documentTags.tagId, m.tagId)));
  const pending = (await readPendingReasons(fx.memexId, [m.id])).get(m.id) ?? [];
  return { member: tagged.length === 1, status: spec.status, pending: pending.length };
}

async function startedRef(): Promise<string> {
  const list = await mcpText("list", { of: "milestones", memex: memexArg });
  const ref = findMilestoneRef(list, SMOKE_STARTED_MILESTONE_TITLE);
  expect(ref).toMatch(new RegExp(`^${memexArg}/milestones/ms-\\d+$`));
  return ref!;
}

/** The milestone's tag and its member Spec, from `get`, which must show nothing pending. */
async function readStart(msRef: string): Promise<{ tag: string; specRef: string }> {
  const detail = await mcpText("get", { ref: msRef });
  expect(pendingCountOf(detail)).toBe(0);
  const tag = milestoneTagOf(detail);
  const specRef = firstMemberSpecRef(detail);
  expect(tag).toBe("milestone::smoke-592-started");
  expect(specRef).toMatch(new RegExp(`^${memexArg}/specs/spec-\\d+$`));
  return { tag: tag!, specRef: specRef! };
}

/** One change and its reason: the change is listed under "Needs a reason (1)", then answered to zero. */
async function answer(msRef: string, specRef: string, what: string, reason: string): Promise<void> {
  expect(needsReasonProblems(await mcpText("get", { ref: msRef }), specRef, what)).toEqual([]);
  const spec = specRef.split("/").at(-1);
  const reply = await mcpText("milestone", { verb: "reason", ref: msRef, spec, reason });
  expect(reasonReplyProblems(reply, msRef, specRef, what, reason)).toEqual([]);
  expect(pendingCountOf(await mcpText("get", { ref: msRef }))).toBe(0);
}

/** The smoke's out → reason → back → reason sequence, call for call. */
async function runSmokeSteps(msRef: string): Promise<void> {
  const { tag, specRef } = await readStart(msRef);
  await mcpText("spec", { verb: "update", ref: specRef, removeTags: [tag] });
  await answer(msRef, specRef, "left the milestone", SMOKE_LEAVE_REASON);
  await mcpText("spec", { verb: "update", ref: specRef, tags: [tag] });
  await answer(msRef, specRef, "joined the milestone", SMOKE_REJOIN_REASON);
  expect(firstMemberSpecRef(await mcpText("get", { ref: msRef }))).toBe(specRef);
}

beforeAll(async () => {
  fx = await seedMilestoneMemex("mssmoke593");
  const slugs = await memexSlugsById(fx.memexId);
  memexArg = `${slugs!.namespace}/${slugs!.memex}`;
  await seedSmokeMilestones(fx.memexId, fx.actor.id);
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-593 milestone reason smoke steps, against the real MCP rendering", () => {
  it("out, reason, back, reason: back to zero each time, the fixture left as found, twice", async () => {
    tagAc(AC26);
    const msRef = await startedRef();
    const before = await fixtureState();
    expect(before).toMatchObject({ member: true, pending: 0 });

    await runSmokeSteps(msRef);
    await runSmokeSteps(msRef);

    expect(await fixtureState()).toEqual(before);
  });

  it("a run cut short after the leave: the next seed puts the Spec back and leaves nothing pending", async () => {
    tagAc(AC26);
    const msRef = await startedRef();
    const { tag, specRef } = await readStart(msRef);
    await mcpText("spec", { verb: "update", ref: specRef, removeTags: [tag] });
    expect(await fixtureState()).toMatchObject({ member: false, pending: 1 });

    await seedSmokeMilestones(fx.memexId, fx.actor.id);
    expect(await fixtureState()).toMatchObject({ member: true, pending: 0 });
    await runSmokeSteps(msRef);
  });

  it("a run cut short after the leave's reason: the seed's rejoin is answered too", async () => {
    tagAc(AC26);
    const msRef = await startedRef();
    const { tag, specRef } = await readStart(msRef);
    await mcpText("spec", { verb: "update", ref: specRef, removeTags: [tag] });
    await answer(msRef, specRef, "left the milestone", SMOKE_LEAVE_REASON);

    await seedSmokeMilestones(fx.memexId, fx.actor.id);
    expect(await fixtureState()).toMatchObject({ member: true, pending: 0 });
    await runSmokeSteps(msRef);
  });
});

// The red side: each helper names what is wrong with a reply that does not hold.
describe("spec-593 milestone smoke steps say what is wrong", () => {
  const ms = "zzz-smoke/main/milestones/ms-3";
  const spec = "zzz-smoke/main/specs/spec-9";
  const reason = SMOKE_LEAVE_REASON;

  it("the tag and the count, from get", () => {
    expect(milestoneTagOf(`ref: ${ms}\nMilestone ms-3 "x" · In progress · tag area::smoke`)).toBe("area::smoke");
    expect(milestoneTagOf(`ref: ${ms}`)).toBeNull();
    expect(pendingCountOf("Needs a reason (2):\n- …")).toBe(2);
    expect(pendingCountOf(`ref: ${ms}`)).toBe(0);
  });

  it("the Needs a reason block: no block, another count, or another Spec", () => {
    const block = (n: number, s: string) => `Needs a reason (${n}):\n- ref: ${s} left the milestone · by Smoke Owner (mcp) · 25 Oct 09:00`;
    expect(needsReasonProblems(block(1, spec), spec, "left the milestone")).toEqual([]);
    expect(needsReasonProblems(block(2, spec), spec, "left the milestone")).toHaveLength(1);
    expect(needsReasonProblems(block(1, "zzz-smoke/main/specs/spec-4"), spec, "left the milestone")).toHaveLength(1);
    expect(needsReasonProblems(`ref: ${ms}`, spec, "left the milestone")).toHaveLength(2);
  });

  it("the reason reply: a refusal, another change, or more still pending", () => {
    const head = `ref: ${ms} reason given: ${spec} left the milestone · reason: "${reason}" (added by Smoke Owner, from a coding agent).`;
    expect(reasonReplyProblems(`${head}\nNothing else on ms-3 needs a reason.`, ms, spec, "left the milestone", reason)).toEqual([]);
    expect(
      reasonReplyProblems(`${head}\n1 more change on ms-3 still needs a reason: …`, ms, spec, "left the milestone", reason),
    ).toHaveLength(1);
    expect(reasonReplyProblems(`${head}\nNothing else on ms-3 needs a reason.`, ms, spec, "joined the milestone", reason)).toHaveLength(1);
    expect(reasonReplyProblems("Nothing on ms-3 needs a reason for spec-9: …", ms, spec, "left the milestone", reason)).toHaveLength(2);
  });
});
