// spec-599 t-3 (dec-3, dec-6; ac-6, ac-8, ac-10, ac-11, ac-14, ac-21) — the MCP surface
// for archiving and restoring milestones and tags, driven through createMcpServer's
// registered handlers like milestones-reason.spec-593:
//   - milestone(verb: 'restore', ref, reason) on the existing tool, the reason required for
//     archive and restore alike; who and how come from the MCP context (channel mcp);
//   - tag(verb: 'archive' | 'restore') on the existing `tag` tool, refused for a milestone's
//     tag with the milestone named; tag_delete on a carried tag names tag(verb: "archive");
//   - list({ of: 'milestones' }) leaves archived ones out, `archived: true` lists only them;
//     get on an archived ms-N (content, history, burn-up) opens with its archive line;
//   - every write on an archived milestone, `reason` included, says it is archived;
//   - another Memex's ms-N or tag is not-found (std-7), and a non-member is refused;
//   - no tool is added (TOOL_CEILING), and the new verbs are not destructive.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { toolManifest } from "@memex/shared";
import { db, runWithMemexId } from "../db/connection.js";
import { documents, milestoneEvents, tags } from "../db/schema.js";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import type { RequestCtx } from "../services/mutate.js";
import { getOrCreateTag, setTagOnDoc } from "../services/tags.js";
import { archiveMilestone, createMilestone, startMilestone } from "../services/milestones/index.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-599/acs/ac-${n}`;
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

let fx: MilestoneFixtureMemex;
let other: MilestoneFixtureMemex;
let slugs: { namespace: string; memex: string };
let otherSlugs: { namespace: string; memex: string };
let page: RequestCtx;
let n = 0;

interface Ms {
  id: string;
  handle: string;
  ref: string;
  title: string;
  tagId: string;
  tagString: string;
  member: FixtureSpec;
}

const memexOf = (s: { namespace: string; memex: string }) => `${s.namespace}/${s.memex}`;

/** A started milestone of `memex` with one member Spec; archived (by the page) unless `live`. */
async function milestone(
  memex: MilestoneFixtureMemex,
  memexSlugs: { namespace: string; memex: string },
  opts: { archived?: boolean } = {},
): Promise<Ms> {
  n += 1;
  const ctx: RequestCtx = { actorUserId: memex.actor.id, channel: "rest_ui" };
  const title = `Archivable ${n}`;
  const ms = await createMilestone(ctx, memex.memexId, {
    title,
    ownerUserId: memex.actor.id,
    targetDate: "2027-03-01",
    tag: { kind: "new", value: `archivable-${n}-${Date.now().toString(36)}` },
  });
  const member = await seedSpec(memex.memexId);
  await linkTag(memex.memexId, ms.tag.id, [member.id]);
  await startMilestone(ctx, memex.memexId, ms.handle);
  if (opts.archived) await archiveMilestone(ctx, memex.memexId, ms.handle, "Shelved for next year");
  return {
    id: ms.id,
    handle: ms.handle,
    ref: `${memexOf(memexSlugs)}/milestones/${ms.handle}`,
    title,
    tagId: ms.tag.id,
    tagString: `${ms.tag.scope}::${ms.tag.value}`,
    member,
  };
}

/** A plain tag (no milestone) carried by one Spec. */
async function carriedTag(memex: MilestoneFixtureMemex, label: string) {
  n += 1;
  const ctx: RequestCtx = { actorUserId: memex.actor.id, channel: "rest_ui" };
  const tag = await runWithMemexId(memex.memexId, () => getOrCreateTag(ctx, memex.memexId, "area", `${label}-${n}`));
  const spec = await seedSpec(memex.memexId);
  await runWithMemexId(memex.memexId, () => setTagOnDoc(ctx, memex.memexId, spec.id, tag));
  return { tag, spec, name: `area::${label}-${n}` };
}

const archivedAt = async (memexId: string, docId: string) =>
  (
    await runWithMemexId(memexId, async () =>
      db.select({ archivedAt: documents.archivedAt }).from(documents).where(eq(documents.id, docId)),
    )
  )[0].archivedAt;

const tagRow = async (memexId: string, tagId: string) =>
  (await runWithMemexId(memexId, async () => db.select().from(tags).where(eq(tags.id, tagId))))[0];

beforeAll(async () => {
  fx = await seedMilestoneMemex("s599t3mcp");
  other = await seedMilestoneMemex("s599t3mcp-other");
  slugs = (await memexSlugsById(fx.memexId))!;
  otherSlugs = (await memexSlugsById(other.memexId))!;
  page = { actorUserId: fx.actor.id, channel: "rest_ui" };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

// ── ac-14: verbs on existing tools, TOOL_CEILING unchanged ─────────────────

describe("spec-599 ac-14: restore and tag archive / restore are verbs on the existing tools", () => {
  it("milestone gains restore, tag gains archive and restore; no tool is added and none is destructive", () => {
    tagAc(AC(14));
    const milestone = toolManifest.find((e) => e.name === "milestone")!;
    const tag = toolManifest.find((e) => e.name === "tag")!;
    expect(milestone.verbs.restore).toEqual({ homePhase: null, readOnly: false, destructive: false });
    expect(tag.verbs.archive).toEqual({ homePhase: null, readOnly: false, destructive: false });
    expect(tag.verbs.restore).toEqual({ homePhase: null, readOnly: false, destructive: false });
    expect(toolManifest.length).toBeLessThanOrEqual(37);
    const registry = registryFor(fx.actor.id);
    expect(Object.keys(registry).length).toBe(toolManifest.length);
    expect(registry.milestone.annotations?.destructiveHint).toBe(false);
    expect(registry.tag.annotations?.destructiveHint).toBe(false);
    expect(toolManifest.find((e) => e.name === "list")!.args).toContain("archived?");
  });
});

// ── ac-10 / ac-6 / ac-21: archive and restore a milestone ──────────────────

describe("spec-599 ac-6, ac-10, ac-21: an agent archives and restores a milestone", () => {
  it("archive and restore each refuse a missing or blank reason, and nothing changes", async () => {
    tagAc(AC(10));
    const live = await milestone(fx, slugs);
    expectRefused(await call(fx.actor.id, "milestone", { verb: "archive", ref: live.ref }), "reason");
    expectRefused(await call(fx.actor.id, "milestone", { verb: "archive", ref: live.ref, reason: "  " }), "reason");
    expect(await archivedAt(fx.memexId, live.id)).toBeNull();
    const shelved = await milestone(fx, slugs, { archived: true });
    expectRefused(await call(fx.actor.id, "milestone", { verb: "restore", ref: shelved.ref }), "reason");
    expect(await archivedAt(fx.memexId, shelved.id)).not.toBeNull();
  });

  it("archives then restores with a reason, stamped with the caller and channel mcp", async () => {
    tagAc(AC(6));
    tagAc(AC(21));
    const ms = await milestone(fx, slugs);
    const archived = expectOk(await call(fx.member.id, "milestone", { verb: "archive", ref: ms.ref, reason: "Paused for the merger" }));
    expect(archived).toContain(`ref: ${ms.ref} archived`);
    const restored = expectOk(await call(fx.member.id, "milestone", { verb: "restore", ref: ms.ref, reason: "Merger is off" }));
    expect(restored.startsWith(`ref: ${ms.ref} restored`), restored).toBe(true);
    expect(restored).toContain("In progress");
    // The history names the restore and its stage in words, never "restored: — → —".
    const history = expectOk(await call(fx.actor.id, "get", { ref: ms.ref, view: "history" }));
    expect(history).toContain(`restored in In progress · by ${fx.member.name} (mcp) · reason: "Merger is off"`);
    expect(await archivedAt(fx.memexId, ms.id)).toBeNull();
    const rows = await runWithMemexId(fx.memexId, async () =>
      db
        .select({ kind: milestoneEvents.kind, actorUserId: milestoneEvents.actorUserId, channel: milestoneEvents.channel, reason: milestoneEvents.reason })
        .from(milestoneEvents)
        .where(and(eq(milestoneEvents.milestoneId, ms.id), eq(milestoneEvents.kind, "restored"))),
    );
    expect(rows).toEqual([{ kind: "restored", actorUserId: fx.member.id, channel: "mcp", reason: "Merger is off" }]);
  });

  it("another Memex's ms-N, an unknown one and a non-member are each not-found, and nothing is restored", async () => {
    tagAc(AC(21));
    const elsewhere = await milestone(other, otherSlugs, { archived: true });
    // fx's member names other's archived milestone by its own canonical ref: they can't read
    // that Memex, so it is the not-found (std-7), and nothing in it is restored.
    const crossRef = `${memexOf(otherSlugs)}/milestones/${elsewhere.handle}`;
    expectRefused(await call(fx.actor.id, "milestone", { verb: "restore", ref: crossRef, reason: "Why" }), "not found");
    expectRefused(
      await call(fx.actor.id, "milestone", { verb: "restore", ref: `${memexOf(slugs)}/milestones/ms-99999`, reason: "Why" }),
      "not found",
    );
    const mine = await milestone(fx, slugs, { archived: true });
    const t = expectRefused(await call(fx.outsider.id, "milestone", { verb: "restore", ref: mine.ref, reason: "Why" }), "not found");
    expect(t).not.toContain(mine.title);
    expect(await archivedAt(other.memexId, elsewhere.id)).not.toBeNull();
    expect(await archivedAt(fx.memexId, mine.id)).not.toBeNull();
  });

  it("restoring a live milestone is not-found, never a second restore", async () => {
    tagAc(AC(21));
    const live = await milestone(fx, slugs);
    expectRefused(await call(fx.actor.id, "milestone", { verb: "restore", ref: live.ref, reason: "Why" }), "not found");
  });
});

// ── ac-6 / ac-14: reads ─────────────────────────────────────────────────────

describe("spec-599 ac-6, ac-14: archived milestones are seen only when asked for", () => {
  it("list leaves archived milestones out; archived: true lists only them, each with its archive line", async () => {
    tagAc(AC(14));
    tagAc(AC(6));
    const live = await milestone(fx, slugs);
    const shelved = await milestone(fx, slugs, { archived: true });
    const memex = memexOf(slugs);
    const plain = expectOk(await call(fx.actor.id, "list", { of: "milestones", memex }));
    expect(plain).toContain(live.ref);
    expect(plain).not.toContain(shelved.ref);
    const archived = expectOk(await call(fx.actor.id, "list", { of: "milestones", memex, archived: true }));
    expect(archived).not.toContain(`${live.ref} `);
    const line = archived.split("\n").find((l) => l.includes(`ref: ${shelved.ref} `));
    expect(line, archived).toBeDefined();
    expect(line).toContain(`Archived`);
    expect(line).toContain(`by ${fx.actor.name}: "Shelved for next year"`);
    expect(line).toContain("In progress");
    expect(archived).toContain("milestone(verb: 'restore'");
    // archived and stage don't combine.
    expectRefused(await call(fx.actor.id, "list", { of: "milestones", memex, archived: true, stage: "done" }), "archived", "stage");
  });

  it("get on an archived ms-N opens with its archive line; the history and burn-up views read it too", async () => {
    tagAc(AC(14));
    tagAc(AC(6));
    const shelved = await milestone(fx, slugs, { archived: true });
    const got = expectOk(await call(fx.actor.id, "get", { ref: shelved.ref }));
    const first = got.split("\n")[0];
    expect(first).toContain("Archived");
    expect(first).toContain(`by ${fx.actor.name}: "Shelved for next year"`);
    expect(got).toContain(`milestone(verb: 'restore', ref: "${shelved.ref}"`);
    expect(got).toContain(`ref: ${shelved.ref}`);
    expect(got).toContain(shelved.title);
    expect(got).not.toContain("Content withheld");
    // std-34: its child refs read as not-found while archived (spec-521 ac-12), and it says so.
    expect(got).toContain("Its AC and section refs below open again once it is restored");
    // Every view opens with the archive line, first.
    for (const view of ["history", "burnup"]) {
      const t = expectOk(await call(fx.actor.id, "get", { ref: shelved.ref, view }));
      expect(t.split("\n")[0], view).toContain(`Archived`);
      expect(t.split("\n")[0], view).toContain(`by ${fx.actor.name}: "Shelved for next year"`);
    }
  });

  it("the prompt view on an archived milestone gives the archive line and the restore, never the planning prompt", async () => {
    tagAc(AC(6));
    n += 1;
    const ctx: RequestCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
    const ms = await createMilestone(ctx, fx.memexId, {
      title: `Planned then shelved ${n}`,
      ownerUserId: fx.actor.id,
      tag: { kind: "new", value: `planned-shelved-${n}-${Date.now().toString(36)}` },
    });
    await archiveMilestone(ctx, fx.memexId, ms.handle, "Not this year");
    const ref = `${memexOf(slugs)}/milestones/${ms.handle}`;
    const t = expectOk(await call(fx.actor.id, "get", { ref, view: "prompt" }));
    expect(t.split("\n")[0]).toContain("Archived");
    expect(t).toContain(`milestone(verb: 'restore', ref: "${ref}"`);
    // Nothing of the planning prompt, which names the milestone's tag for the Specs it drafts.
    expect(t).not.toContain(`${ms.tag.scope}::${ms.tag.value}`);
    expect(t).not.toContain("Plan this milestone");
  });

  it("an archived ms-N in another Memex, or for a non-member, is the not-found", async () => {
    tagAc(AC(21));
    const elsewhere = await milestone(other, otherSlugs, { archived: true });
    expectRefused(await call(fx.actor.id, "get", { ref: elsewhere.ref }), "not found");
    const mine = await milestone(fx, slugs, { archived: true });
    const t = expectRefused(await call(fx.outsider.id, "get", { ref: mine.ref }), "not found");
    expect(t).not.toContain(mine.title);
  });

  it("reason on an archived milestone is the archived refusal, not not-found", async () => {
    tagAc(AC(6));
    const shelved = await milestone(fx, slugs, { archived: true });
    expectRefused(
      await call(fx.actor.id, "milestone", { verb: "reason", ref: shelved.ref, spec: shelved.member.handle, reason: "Why" }),
      `${shelved.handle} is archived. Restore it to change it.`,
    );
  });
});

// ── tags ────────────────────────────────────────────────────────────────────

describe("spec-599 ac-6, ac-21, ac-3: an agent archives and restores a tag", () => {
  it("archives a carried tag with no reason, stamped with the caller; the Spec keeps it; restore brings it back", async () => {
    tagAc(AC(3));
    tagAc(AC(6));
    tagAc(AC(21));
    tagAc(AC(10));
    const { tag, name } = await carriedTag(fx, "billing");
    const archived = expectOk(await call(fx.member.id, "tag", { verb: "archive", memex: memexOf(slugs), tag: name }));
    expect(archived).toContain(`Archived tag ${name}`);
    expect(await tagRow(fx.memexId, tag.id)).toMatchObject({ archivedByUserId: fx.member.id, archivedByName: fx.member.name });
    const again = expectOk(await call(fx.member.id, "tag", { verb: "archive", memex: memexOf(slugs), tag: name }));
    expect(again).toContain("already archived");
    const restored = expectOk(await call(fx.member.id, "tag", { verb: "restore", memex: memexOf(slugs), tag: name }));
    expect(restored).toContain(`Restored tag ${name}`);
    expect((await tagRow(fx.memexId, tag.id)).archivedAt).toBeNull();
  });

  it("a milestone's tag is refused on its own, naming the milestone", async () => {
    tagAc(AC(10));
    tagAc(AC(3));
    const ms = await milestone(fx, slugs);
    expectRefused(await call(fx.actor.id, "tag", { verb: "archive", memex: memexOf(slugs), tag: ms.tagString }), ms.handle);
    expect((await tagRow(fx.memexId, ms.tagId)).archivedAt).toBeNull();
  });

  it("another Memex's tag, and a non-member, are not-found; nothing is archived", async () => {
    tagAc(AC(21));
    const { tag, name } = await carriedTag(other, "elsewhere");
    expectRefused(await call(fx.actor.id, "tag", { verb: "archive", memex: memexOf(slugs), tag: name }), "not found");
    expectRefused(await call(fx.outsider.id, "tag", { verb: "archive", memex: memexOf(otherSlugs), tag: name }), "not found");
    expect((await tagRow(other.memexId, tag.id)).archivedAt).toBeNull();
  });

  it("tag_delete on a carried tag names tag(verb: \"archive\") as the next step", async () => {
    tagAc(AC(8));
    const { tag, name } = await carriedTag(fx, "carried");
    const r = await call(fx.actor.id, "tag_delete", { memex: memexOf(slugs), tag: name });
    expectRefused(r, `tag(verb: "archive", tag: "${name}")`);
    expect(text(r)).not.toContain("tag tool's archive verb");
    expect(await tagRow(fx.memexId, tag.id)).toBeDefined();
  });

  it("spec(verb: 'update') with a title and an archived tag is refused whole: nothing is written (std-53)", async () => {
    tagAc(AC(11));
    const { name } = await carriedTag(fx, "halfapplied");
    expectOk(await call(fx.actor.id, "tag", { verb: "archive", memex: memexOf(slugs), tag: name }));
    const target = await seedSpec(fx.memexId);
    const statusOf = async () =>
      (await runWithMemexId(fx.memexId, async () => db.select({ status: documents.status }).from(documents).where(eq(documents.id, target.id))))[0]
        .status;
    const before = await statusOf();
    expectRefused(
      await call(fx.actor.id, "spec", {
        verb: "update",
        ref: `${memexOf(slugs)}/specs/${target.handle}`,
        title: "Renamed while refused",
        tags: [name.toUpperCase()],
      }),
      "archived",
    );
    expect(await statusOf()).toBe(before);
    const [row] = await runWithMemexId(fx.memexId, async () =>
      db.select({ title: documents.title }).from(documents).where(eq(documents.id, target.id)),
    );
    expect(row.title).not.toBe("Renamed while refused");
  });

  it("spec(verb: 'update') adding an archived tag is refused with words pointing to restore", async () => {
    tagAc(AC(11));
    const { name } = await carriedTag(fx, "shelved");
    expectOk(await call(fx.actor.id, "tag", { verb: "archive", memex: memexOf(slugs), tag: name }));
    const target = await seedSpec(fx.memexId);
    expectRefused(
      await call(fx.actor.id, "spec", { verb: "update", ref: `${memexOf(slugs)}/specs/${target.handle}`, tags: [name] }),
      "archived",
      "estore",
    );
  });
});
