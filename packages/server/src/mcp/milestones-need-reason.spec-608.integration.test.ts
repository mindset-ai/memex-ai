// spec-608 t-5 (dec-4; ac-6, ac-11, ac-17) — an agent answers a pending need edit over MCP.
// A need section edited after Start is a change that needs a reason (need-edits.ts); get
// ms-N lists it in its "Needs a reason" block by the section's canonical ref, and
// milestone(verb: 'reason') takes that ref (or `s-N`) as `section`, the counterpart of
// `spec` for a Spec's change — no new verb (std-54), never an event id (std-10).
//   - the block names each pending need edit with its section ref and says how to answer
//     it; the footer and the nothing-pending refusal are honest about need edits (std-34);
//   - `section` answers the section's ONE pending edit through addScopeChangeReason,
//     stamped with the caller and reason_added_channel 'mcp', and the item clears;
//   - a deleted section's pending edit is still named by its ref and answered by it;
//   - refusals: spec and section together or neither, a section of another milestone, a
//     section with nothing pending.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, runWithMemexId } from "../db/connection.js";
import { milestoneEvents } from "../db/schema.js";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import type { RequestCtx } from "../services/mutate.js";
import { deleteSection, updateSection } from "../services/sections.js";
import { removeTagFromDoc } from "../services/tags.js";
import { addMilestoneSection, createMilestone, getMilestone, startMilestone } from "../services/milestones/index.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-608/acs/ac-${n}`;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

async function call(userId: string, tool: string, args: Record<string, unknown>): Promise<ToolResult> {
  const registry = (createMcpServer(userId) as unknown as { _registeredTools: Registry })._registeredTools;
  return registry[tool].handler(args, {} as unknown);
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

let fx: MilestoneFixtureMemex;
let slugs: { namespace: string; memex: string };
let page: RequestCtx;
let n = 0;

interface Ms {
  id: string;
  handle: string;
  ref: string;
  tagId: string;
  member: FixtureSpec;
}

/** A started milestone with one member Spec. */
async function started(): Promise<Ms> {
  n += 1;
  const ms = await createMilestone(page, fx.memexId, {
    title: `Need reason ${n}`,
    ownerUserId: fx.actor.id,
    targetDate: "2027-03-01",
    tag: { kind: "new", value: `need-reason-${n}-${Date.now().toString(36)}` },
  });
  const member = await seedSpec(fx.memexId);
  await linkTag(fx.memexId, ms.tag.id, [member.id]);
  await startMilestone(page, fx.memexId, ms.handle);
  return { id: ms.id, handle: ms.handle, ref: `${slugs.namespace}/${slugs.memex}/milestones/${ms.handle}`, tagId: ms.tag.id, member };
}

/** A need section added and then edited after Start: one pending need_edited. */
async function editedSection(ms: Ms, title: string) {
  const s = await runWithMemexId(fx.memexId, async () =>
    addMilestoneSection(page, fx.memexId, ms.handle, { sectionType: "custom", title, content: "One." }),
  );
  await updateSection(fx.memexId, s.id, "Two.", {}, page);
  return { ...s, ref: `${ms.ref}/sections/s-${s.seq}` };
}

const pending = async (ms: Ms) => (await runWithMemexId(fx.memexId, () => getMilestone(fx.memexId, ms.id)))!.pendingReasons;

const needRows = (ms: Ms) =>
  runWithMemexId(fx.memexId, async () =>
    db
      .select()
      .from(milestoneEvents)
      .where(and(eq(milestoneEvents.milestoneId, ms.id), eq(milestoneEvents.kind, "need_edited"))),
  );

const reason = (ms: Ms, args: Record<string, unknown>) =>
  call(fx.member.id, "milestone", { verb: "reason", ref: ms.ref, ...args });

beforeAll(async () => {
  fx = await seedMilestoneMemex("s608t5need");
  slugs = (await memexSlugsById(fx.memexId))!;
  page = { actorUserId: fx.actor.id, channel: "rest_ui" };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-608 ac-6: get names a pending need edit by its section ref and says how to answer it", () => {
  it("the block lists the section ref and the section how-to; with only need edits pending, no Spec how-to", async () => {
    tagAc(AC(6));
    tagAc(AC(11));
    const ms = await started();
    const s = await editedSection(ms, "Who it's for");
    const t = expectOk(await call(fx.actor.id, "get", { ref: ms.ref }));
    expect(t).toContain("Needs a reason (1):");
    const line = t.split("\n").find((l) => l.startsWith('- need section "Who it\'s for" was edited'));
    expect(line, t).toBeDefined();
    expect(line).toContain(`ref: ${s.ref}`);
    expect(t).toContain(`milestone(verb: 'reason', ref: "${ms.ref}", section: "s-N", reason: "…")`);
    // Nothing tells the agent to put a tag back when no Spec's change is pending.
    expect(t).not.toContain('spec: "spec-N"');
    expect(t).not.toContain("put the tag back");
    expect(t).not.toContain("put a Spec back");
    expect(t).toContain("1 change needs a reason: `milestone(verb: 'reason', …)` for each.");
  });

  it("with a Spec's change and a need edit both pending, each how-to is shown", async () => {
    tagAc(AC(6));
    const ms = await started();
    await editedSection(ms, "Goals");
    await removeTagFromDoc(page, fx.memexId, ms.member.id, ms.tagId);
    const t = expectOk(await call(fx.actor.id, "get", { ref: ms.ref }));
    expect(t).toContain("Needs a reason (2):");
    expect(t).toContain(`spec: "spec-N"`);
    expect(t).toContain(`section: "s-N"`);
    expect(t).toContain("put a Spec back with `spec update` tags");
  });
});

describe("spec-608 ac-6: milestone(verb: 'reason') answers a need edit by its section", () => {
  it("by the section's canonical ref: the reason, the caller and channel mcp land on the edit, and the item clears", async () => {
    tagAc(AC(6));
    tagAc(AC(17));
    const ms = await started();
    const s = await editedSection(ms, "Who it's for");
    const [before] = await pending(ms);
    expect(before.kind).toBe("need_edited");
    const t = expectOk(await reason(ms, { section: s.ref, reason: "Narrowed to first-time buyers" }));
    expect(t.startsWith(`ref: ${ms.ref} reason given: need section "Who it's for" was edited`), t).toBe(true);
    expect(t).toContain(`ref: ${s.ref}`);
    expect(t).toContain(`(added by ${fx.member.name}, from a coding agent)`);
    expect(t).toContain(`Nothing else on ${ms.handle} needs a reason.`);
    const row = (await needRows(ms)).find((r) => r.id === before.eventId)!;
    expect(row).toMatchObject({ reason: "Narrowed to first-time buyers", reasonAddedByUserId: fx.member.id, reasonAddedChannel: "mcp" });
    expect(await pending(ms)).toEqual([]);
    const after = expectOk(await call(fx.actor.id, "get", { ref: ms.ref }));
    expect(after).not.toContain("Needs a reason");
  });

  it("by `s-N`, and a deleted section's pending edit is named by its ref and answered by it", async () => {
    tagAc(AC(6));
    const ms = await started();
    const s = await editedSection(ms, "Out of scope");
    await deleteSection(fx.memexId, s.id, page);
    const t = expectOk(await call(fx.actor.id, "get", { ref: ms.ref }));
    expect(t).toContain(`ref: ${s.ref}`);
    expectOk(await reason(ms, { section: `s-${s.seq}`, reason: "Folded into Goals" }));
    expect(await pending(ms)).toEqual([]);
  });

  it("refuses spec and section together, neither, a section of another milestone, and a section with nothing pending", async () => {
    tagAc(AC(6));
    const ms = await started();
    const s = await editedSection(ms, "Goals");
    const other = await started();
    const quiet = await runWithMemexId(fx.memexId, async () =>
      addMilestoneSection(page, fx.memexId, ms.handle, { sectionType: "custom", title: "Quiet", content: "Unchanged." }),
    );
    // Adding after Start is itself an edit that asks; answer it so the section is quiet.
    expectOk(await reason(ms, { section: `s-${quiet.seq}`, reason: "Added for context" }));

    expectRefused(await reason(ms, { spec: ms.member.handle, section: s.ref, reason: "Why" }), "spec", "section");
    expectRefused(await reason(ms, { reason: "Why" }), "spec", "section");
    expectRefused(await reason(ms, { section: `${other.ref}/sections/s-${s.seq}`, reason: "Why" }), ms.handle);
    expectRefused(
      await reason(ms, { section: `s-${quiet.seq}`, reason: "Why" }),
      `Nothing on ${ms.handle} needs a reason for need section s-${quiet.seq}`,
      `get({ ref: "${ms.ref}" })`,
    );
    expectRefused(await reason(ms, { section: "s-9999", reason: "Why" }), "s-9999");
    // A number past the integer column is the not-found, never a database error.
    expectRefused(await reason(ms, { section: "s-99999999999", reason: "Why" }), "not found", "s-99999999999");
    expectRefused(await reason(ms, { section: `${ms.ref}/sections/s-99999999999`, reason: "Why" }), "not found");
    // Another Memex's section ref is the not-found (std-7); a Spec's section is not a need section.
    expectRefused(await reason(ms, { section: "elsewhere/other/milestones/ms-1/sections/s-1", reason: "Why" }), "not found");
    expectRefused(
      await reason(ms, { section: `${slugs.namespace}/${slugs.memex}/specs/${ms.member.handle}/sections/s-1`, reason: "Why" }),
      "section must be a need section",
    );
    expectRefused(await reason(ms, { section: "x".repeat(513), reason: "Why" }), "at most 512 characters");
    expect((await pending(ms)).map((p) => p.section?.id)).toEqual([s.id]);
  });

  it("the history view names each need edit by its section and what was done, never its text", async () => {
    tagAc(AC(11));
    const ms = await started();
    await editedSection(ms, "Who it's for");
    const t = expectOk(await call(fx.actor.id, "get", { ref: ms.ref, view: "history" }));
    expect(t).toContain(`need section "Who it's for" added`);
    expect(t).toContain(`need section "Who it's for" edited`);
    expect(t).not.toContain("Two.");
    expect(t).not.toMatch(/need edited: /);
  });

  it("a Spec with nothing pending is told that a need edit is answered by its section", async () => {
    tagAc(AC(6));
    const ms = await started();
    await editedSection(ms, "Goals");
    expectRefused(
      await reason(ms, { spec: ms.member.handle, reason: "Why" }),
      `Nothing on ${ms.handle} needs a reason for ${ms.member.handle}`,
      "section:",
    );
  });
});
