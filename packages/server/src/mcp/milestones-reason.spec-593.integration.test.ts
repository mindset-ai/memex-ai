// spec-593 t-4 (dec-5; ac-19, ac-20, ac-7) — an agent sees which of a milestone's scope
// changes still need a reason and gives one over MCP, driven through createMcpServer's
// registered handlers like milestones-tools.spec-590.integration:
//   - milestone(verb: 'reason', ref, spec, reason) opens the Memex through the same
//     write-gated openMilestones as every milestone verb: a non-member and a read-only
//     caller are refused there, before anything is read, and nothing is written;
//   - it answers that Spec's ONE pending change through addScopeChangeReason (both rows
//     of a move), stamped with the caller and reason_added_channel 'mcp';
//   - refusals with guidance: nothing pending, a blank / overlong / control-character
//     reason; an unknown milestone or Spec is the module's not-found (std-7); no event
//     id crosses the boundary either way (std-10), and the tool count is unchanged;
//   - get on the milestone renders a "Needs a reason" block only when there is one, and
//     list({ of: 'milestones' }) shows each milestone's count.
//
// Scope changes are made through the real tag paths (removeTagFromDoc / applyTagString /
// archiveDoc); members are linked before Start with the fixture helper (setup).
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { MILESTONE_MOVE_REASON_MAX, toolManifest } from "@memex/shared";
import { db, runWithMemexId } from "../db/connection.js";
import { documents, memexes, milestoneEvents } from "../db/schema.js";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import { READ_ONLY_PUBLIC_MESSAGE } from "./auth.js";
import type { RequestCtx } from "../services/mutate.js";
import { archiveDoc } from "../services/documents.js";
import { applyTagString, removeTagFromDoc } from "../services/tags.js";
import {
  MILESTONES_DISABLED_MESSAGE,
  addScopeChangeReason,
  createMilestone,
  getMilestone,
  startMilestone,
} from "../services/milestones/index.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-593/acs/ac-${n}`;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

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

/** A reason reply: as expectOk, and it leads with the milestone ref (the ref-emission skip relies on it). */
function expectReply(r: ToolResult): string {
  const t = expectOk(r);
  expect(t.startsWith("ref: "), t).toBe(true);
  return t;
}

function expectRefused(r: ToolResult, ...needles: string[]): string {
  const t = text(r);
  expect(r.isError, t).toBe(true);
  expect(t).not.toMatch(UUID_RE);
  for (const needle of needles) expect(t).toContain(needle);
  return t;
}

type Slugs = { namespace: string; memex: string };

let fx: MilestoneFixtureMemex;
let pub: MilestoneFixtureMemex;
let off: MilestoneFixtureMemex;
let slugs: Slugs;
let pubSlugs: Slugs;
let offSlugs: Slugs;
let seq = 0;

interface Ms {
  id: string;
  handle: string;
  tagId: string;
  tagString: string;
  ref: string;
  title: string;
}

/** A started milestone of `memex` with `members` linked before Start (setup). */
async function startedMilestone(
  memex: MilestoneFixtureMemex,
  memexSlugs: Slugs,
  members: readonly FixtureSpec[],
  opts: { start?: boolean } = {},
): Promise<Ms> {
  const ctx: RequestCtx = { actorUserId: memex.actor.id, channel: "rest_ui" };
  seq += 1;
  const title = `Reasoned launch ${seq}`;
  const ms = await createMilestone(ctx, memex.memexId, {
    title,
    ownerUserId: memex.actor.id,
    targetDate: "2027-03-01",
    tag: { kind: "new", value: `reasoned-${seq}-${Date.now().toString(36)}` },
  });
  await linkTag(memex.memexId, ms.tag.id, members.map((s) => s.id));
  if (opts.start !== false) await startMilestone(ctx, memex.memexId, ms.handle);
  return {
    id: ms.id,
    handle: ms.handle,
    tagId: ms.tag.id,
    tagString: `${ms.tag.scope}::${ms.tag.value}`,
    ref: `${memexSlugs.namespace}/${memexSlugs.memex}/milestones/${ms.handle}`,
    title,
  };
}

const board = (memex: MilestoneFixtureMemex): RequestCtx => ({ actorUserId: memex.actor.id, channel: "rest_ui" });

/** A started milestone of `fx` whose first member was untagged after Start: one pending spec_left. */
async function withPendingLeave(memex = fx, memexSlugs = slugs): Promise<{ ms: Ms; leaver: FixtureSpec; stays: FixtureSpec }> {
  const leaver = await seedSpec(memex.memexId);
  const stays = await seedSpec(memex.memexId);
  const ms = await startedMilestone(memex, memexSlugs, [leaver, stays]);
  await removeTagFromDoc(board(memex), memex.memexId, leaver.id, ms.tagId);
  return { ms, leaver, stays };
}

const reason = (userId: string, ms: Ms, spec: string, why: unknown) =>
  call(userId, "milestone", { verb: "reason", ref: ms.ref, spec, reason: why });

async function scopeRows(ms: Ms, spec: FixtureSpec) {
  return db
    .select({
      kind: milestoneEvents.kind,
      reason: milestoneEvents.reason,
      channel: milestoneEvents.channel,
      reasonAddedByUserId: milestoneEvents.reasonAddedByUserId,
      reasonAddedChannel: milestoneEvents.reasonAddedChannel,
    })
    .from(milestoneEvents)
    .where(and(eq(milestoneEvents.milestoneId, ms.id), eq(milestoneEvents.specId, spec.id)));
}

const pendingCount = async (memex: MilestoneFixtureMemex, ms: Ms) =>
  (await runWithMemexId(memex.memexId, () => getMilestone(memex.memexId, ms.id)))!.pendingReasonCount;

beforeAll(async () => {
  fx = await seedMilestoneMemex("s593t4r");
  pub = await seedMilestoneMemex("s593t4r-pub");
  off = await seedMilestoneMemex("s593t4r-off");
  await db.update(memexes).set({ visibility: "public" }).where(eq(memexes.id, pub.memexId));
  slugs = (await memexSlugsById(fx.memexId))!;
  pubSlugs = (await memexSlugsById(pub.memexId))!;
  offSlugs = (await memexSlugsById(off.memexId))!;
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

// ── ac-19: the gate comes first ─────────────────────────────────────────────

describe("spec-593 ac-19: reason opens the Memex through openMilestones' read + write gate", () => {
  it("a non-member is refused with the Memex not-found, nothing about the milestone is read, nothing is written", async () => {
    tagAc(AC(19));
    const { ms, leaver } = await withPendingLeave();
    const t = expectRefused(await reason(fx.outsider.id, ms, leaver.handle, "Out of scope"));
    expect(t).toContain("not found");
    expect(t).not.toContain(ms.title);
    expect(t).not.toContain(leaver.handle);
    expect((await scopeRows(ms, leaver)).every((r) => r.reason === null)).toBe(true);
    expect(await pendingCount(fx, ms)).toBe(1);
  });

  it("a read-only caller (a non-member of a public Memex) is refused by the write gate, before anything is read", async () => {
    tagAc(AC(19));
    const { ms, leaver } = await withPendingLeave(pub, pubSlugs);
    // The read gate lets them read it…
    expectOk(await call(pub.outsider.id, "get", { ref: ms.ref }));
    // …but the write gate refuses the verb with the one fixed sentence, naming nothing.
    const t = expectRefused(await reason(pub.outsider.id, ms, leaver.handle, "Out of scope"), READ_ONLY_PUBLIC_MESSAGE);
    expect(t).not.toContain(leaver.handle);
    expect((await scopeRows(ms, leaver)).every((r) => r.reason === null)).toBe(true);
    expect(await pendingCount(pub, ms)).toBe(1);
  });

  it("with Milestones switched off it is the fixed refusal", async () => {
    tagAc(AC(19));
    const leaver = await seedSpec(off.memexId);
    const ms = await startedMilestone(off, offSlugs, [leaver, await seedSpec(off.memexId)]);
    await removeTagFromDoc(board(off), off.memexId, leaver.id, ms.tagId);
    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, off.memexId));
    const r = await reason(off.actor.id, ms, leaver.handle, "Out of scope");
    expect(r.isError).toBe(true);
    expect(text(r)).toBe(`Not found: ${MILESTONES_DISABLED_MESSAGE}`);
  });
});

// ── ac-19 / ac-7: the write ─────────────────────────────────────────────────

describe("spec-593 ac-19, ac-7: reason writes the Spec's one pending change, from MCP", () => {
  it("a leave: the reason, the caller and channel mcp land on the row; the scope change's own channel is kept", async () => {
    tagAc(AC(19));
    tagAc(AC(7));
    const { ms, leaver } = await withPendingLeave();
    const t = expectReply(await reason(fx.member.id, ms, leaver.handle, "  Split into its own milestone  "));
    expect(t).toContain(`ref: ${ms.ref}`);
    expect(t).toContain(`${slugs.namespace}/${slugs.memex}/specs/${leaver.handle}`);
    expect(t).toContain('"Split into its own milestone"');
    expect(t).toContain("Nothing else on");
    const [row] = await scopeRows(ms, leaver).then((rows) => rows.filter((r) => r.kind === "spec_left"));
    expect(row).toMatchObject({
      reason: "Split into its own milestone",
      channel: "rest_ui",
      reasonAddedByUserId: fx.member.id,
      reasonAddedChannel: "mcp",
    });
    expect(await pendingCount(fx, ms)).toBe(0);
  });

  it("a canonical Spec ref works as well as a handle", async () => {
    tagAc(AC(19));
    const { ms, leaver } = await withPendingLeave();
    expectReply(await reason(fx.actor.id, ms, `${slugs.namespace}/${slugs.memex}/specs/${leaver.handle}`, "Dropped"));
    expect(await pendingCount(fx, ms)).toBe(0);
  });

  it("a move: asked on the milestone it left, and the reason is written on both rows", async () => {
    tagAc(AC(19));
    const mover = await seedSpec(fx.memexId);
    const from = await startedMilestone(fx, slugs, [mover, await seedSpec(fx.memexId)]);
    const to = await startedMilestone(fx, slugs, [await seedSpec(fx.memexId)]);
    await runWithMemexId(fx.memexId, () => applyTagString(board(fx), fx.memexId, mover.id, to.tagString, fx.actor.id));
    // The join side never asks on its own: refused there, with guidance.
    expectRefused(await reason(fx.actor.id, to, mover.handle, "Fits better"), "Nothing on", "needs a reason");
    const t = expectReply(await reason(fx.actor.id, from, mover.handle, "Fits better"));
    expect(t).toContain(`${to.handle}`);
    const left = (await scopeRows(from, mover)).find((r) => r.kind === "spec_left")!;
    const joined = (await scopeRows(to, mover)).find((r) => r.kind === "spec_joined")!;
    for (const row of [left, joined]) expect(row).toMatchObject({ reason: "Fits better", reasonAddedChannel: "mcp" });
    expect(await pendingCount(fx, from)).toBe(0);
  });

  it("a join after Start and an archive are answered the same way", async () => {
    tagAc(AC(19));
    const joiner = await seedSpec(fx.memexId);
    const archived = await seedSpec(fx.memexId);
    const ms = await startedMilestone(fx, slugs, [archived, await seedSpec(fx.memexId)]);
    await runWithMemexId(fx.memexId, () => applyTagString(board(fx), fx.memexId, joiner.id, ms.tagString, fx.actor.id));
    await runWithMemexId(fx.memexId, () => archiveDoc(fx.memexId, archived.id, board(fx)));
    expect(await pendingCount(fx, ms)).toBe(2);
    const first = expectReply(await reason(fx.actor.id, ms, joiner.handle, "Needed for launch"));
    expect(first).toContain("1 more change on");
    expectReply(await reason(fx.actor.id, ms, archived.handle, "No longer needed"));
    expect(await pendingCount(fx, ms)).toBe(0);
    const rows = [...(await scopeRows(ms, joiner)), ...(await scopeRows(ms, archived))].filter((r) => r.reason);
    expect(rows.map((r) => r.reasonAddedChannel)).toEqual(["mcp", "mcp"]);
  });
});

// ── ac-19: refusals ─────────────────────────────────────────────────────────

describe("spec-593 ac-19: refusals with guidance, never an event id", () => {
  it("nothing pending for that Spec: refused, saying where to look", async () => {
    tagAc(AC(19));
    const { ms, stays } = await withPendingLeave();
    expectRefused(
      await reason(fx.actor.id, ms, stays.handle, "Why not"),
      `Nothing on ${ms.handle} needs a reason for ${stays.handle}`,
      `get({ ref: "${ms.ref}" })`,
    );
  });

  it("an already-answered change: refused as nothing pending", async () => {
    tagAc(AC(19));
    const { ms, leaver } = await withPendingLeave();
    expectReply(await reason(fx.actor.id, ms, leaver.handle, "First"));
    expectRefused(await reason(fx.actor.id, ms, leaver.handle, "Second"), "Nothing on");
    expect((await scopeRows(ms, leaver)).find((r) => r.kind === "spec_left")!.reason).toBe("First");
  });

  it("a blank, overlong or control-character reason is refused before anything is written", async () => {
    tagAc(AC(19));
    const { ms, leaver } = await withPendingLeave();
    expectRefused(await reason(fx.actor.id, ms, leaver.handle, "   "), "reason");
    expectRefused(await reason(fx.actor.id, ms, leaver.handle, undefined), "reason");
    expectRefused(
      await reason(fx.actor.id, ms, leaver.handle, "x".repeat(MILESTONE_MOVE_REASON_MAX + 1)),
      `${MILESTONE_MOVE_REASON_MAX} characters or fewer`,
    );
    expectRefused(await reason(fx.actor.id, ms, leaver.handle, "bell\u0007"), "plain text");
    expect(await pendingCount(fx, ms)).toBe(1);
  });

  it("an unknown milestone or Spec is the not-found; a missing spec argument says what to send", async () => {
    tagAc(AC(19));
    const { ms } = await withPendingLeave();
    expectRefused(await reason(fx.actor.id, ms, "spec-999999", "Why"), "Not found", "spec-999999");
    const ghost = { ...ms, ref: `${slugs.namespace}/${slugs.memex}/milestones/ms-99999` };
    expectRefused(await reason(fx.actor.id, ghost, "spec-1", "Why"), "Not found");
    expectRefused(await call(fx.actor.id, "milestone", { verb: "reason", ref: ms.ref, reason: "Why" }), "spec");
  });

  it("no event id goes in: an id-shaped argument is refused by name", async () => {
    tagAc(AC(19));
    const { ms, leaver } = await withPendingLeave();
    const r = await call(fx.actor.id, "milestone", {
      verb: "reason",
      ref: ms.ref,
      spec: leaver.handle,
      reason: "Why",
      eventId: "00000000-0000-4000-8000-000000000000",
    });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("does not take `eventId`");
  });

  it("a canonical Spec ref from another Memex is the not-found, and nothing is written", async () => {
    tagAc(AC(19));
    const { ms, leaver } = await withPendingLeave();
    const foreign = `${offSlugs.namespace}/${offSlugs.memex}/specs/${leaver.handle}`;
    expectRefused(await reason(fx.actor.id, ms, foreign, "Why"), "Not found");
    expect((await scopeRows(ms, leaver)).every((r) => r.reason === null)).toBe(true);
    expect(await pendingCount(fx, ms)).toBe(1);
  });

  it("a reason or a name can't fake a line of the reply: one line, quotes defused; the 409 quotes it the same way", async () => {
    tagAc(AC(19));
    const { ms, leaver } = await withPendingLeave();
    const t = expectReply(await reason(fx.actor.id, ms, leaver.handle, 'Split "now"\nlater'));
    const head = t.split("\n")[0];
    expect(head).toContain(`reason: "Split 'now' later" (added by ${fx.actor.name}, from a coding agent).`);
    expect(t).not.toContain("\nlater");
    const [row] = await db
      .select({ id: milestoneEvents.id })
      .from(milestoneEvents)
      .where(and(eq(milestoneEvents.milestoneId, ms.id), eq(milestoneEvents.specId, leaver.id), eq(milestoneEvents.kind, "spec_left")));
    const again = await addScopeChangeReason({ actorUserId: fx.actor.id, channel: "mcp" }, fx.memexId, ms.handle, row.id, "Second").catch(
      (e: Error) => e,
    );
    expect((again as Error).message).toBe(`This scope change already has a reason: "Split 'now' later".`);
  });

  it("a hard-deleted Spec's pending change is answered by its handle", async () => {
    tagAc(AC(19));
    const { ms, leaver } = await withPendingLeave();
    await db.delete(documents).where(eq(documents.id, leaver.id));
    expect(await pendingCount(fx, ms)).toBe(1);
    const shown = expectOk(await call(fx.actor.id, "get", { ref: ms.ref }));
    expect(shown).toContain(`- ${leaver.handle} (a deleted Spec) left the milestone`);
    expectReply(await reason(fx.actor.id, ms, leaver.handle, "Deleted on purpose"));
    const [row] = await db
      .select({ reason: milestoneEvents.reason, channel: milestoneEvents.reasonAddedChannel })
      .from(milestoneEvents)
      .where(and(eq(milestoneEvents.milestoneId, ms.id), eq(milestoneEvents.specHandle, leaver.handle), eq(milestoneEvents.kind, "spec_left")));
    expect(row).toEqual({ reason: "Deleted on purpose", channel: "mcp" });
    expect(await pendingCount(fx, ms)).toBe(0);
  });

  it("the verb rides the existing tool: the tool count is unchanged (std-54)", async () => {
    tagAc(AC(19));
    const entry = toolManifest.find((e) => e.name === "milestone")!;
    expect(Object.keys(entry.verbs)).toContain("reason");
    expect(toolManifest.length).toBeLessThanOrEqual(37);
    expect(Object.keys(registryFor(fx.actor.id)).length).toBe(toolManifest.length);
  });
});

// ── ac-20 / ac-7: the reads ─────────────────────────────────────────────────

describe("spec-593 ac-20, ac-7: get shows what needs a reason; the list shows each count", () => {
  it("get on a milestone with a pending change renders the block, the how-to and the footer line", async () => {
    tagAc(AC(20));
    tagAc(AC(7));
    const { ms, leaver } = await withPendingLeave();
    const t = expectOk(await call(fx.actor.id, "get", { ref: ms.ref }));
    expect(t).toContain("Needs a reason (1):");
    const line = t.split("\n").find((l) => l.includes(`specs/${leaver.handle}`) && l.includes("left the milestone"));
    expect(line, t).toBeDefined();
    expect(line).toContain(`by ${fx.actor.name} (rest_ui)`);
    expect(line).toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z/);
    expect(t).toContain(`milestone(verb: 'reason', ref: "${ms.ref}", spec: "spec-N", reason: "…")`);
    expect(t).toContain("1 change needs a reason: `milestone(verb: 'reason', …)` for each, or put a Spec back with `spec update` tags.");
    // The agent answers it, and the record says it came from a coding agent.
    expectReply(await reason(fx.member.id, ms, leaver.handle, "Moved to next quarter"));
    const after = expectOk(await call(fx.actor.id, "get", { ref: ms.ref }));
    expect(after).not.toContain("Needs a reason");
    expect(after).not.toContain("need a reason");
    expect(after).toContain(`reason: "Moved to next quarter" (added later by ${fx.member.name}, from a coding agent)`);
  });

  it("get on a milestone with nothing pending renders no block", async () => {
    tagAc(AC(20));
    const ms = await startedMilestone(fx, slugs, [await seedSpec(fx.memexId)]);
    const t = expectOk(await call(fx.actor.id, "get", { ref: ms.ref }));
    expect(t).not.toContain("Needs a reason");
  });

  it("list({ of: 'milestones' }) shows each milestone's pending count, and none at zero", async () => {
    tagAc(AC(20));
    const two = await withPendingLeave();
    const other = await seedSpec(fx.memexId);
    await runWithMemexId(fx.memexId, () => applyTagString(board(fx), fx.memexId, other.id, two.ms.tagString, fx.actor.id));
    const clean = await startedMilestone(fx, slugs, [await seedSpec(fx.memexId)]);
    const t = expectOk(await call(fx.actor.id, "list", { of: "milestones", memex: `${slugs.namespace}/${slugs.memex}` }));
    const lineOf = (m: Ms) => t.split("\n").find((l) => l.includes(`ref: ${m.ref} `))!;
    expect(lineOf(two.ms)).toContain("· 2 changes need a reason");
    expect(lineOf(clean)).not.toContain("need a reason");
    expect(lineOf(clean)).not.toContain("needs a reason");
  });
});
