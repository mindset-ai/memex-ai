// spec-599 t-6 — the archive smoke's steps, run in-process against a local database (std-17's
// live run is the deploy tail's, after merge + deploy; this is the offline proof that the
// steps and shapes match what the deployed code renders).
//
// On the seeded archive fixture (db/seed-smoke-milestones.ts), the smoke's calls
// (__smoke__/milestones.spec-599.smoke.test.ts) are replayed call for call through
// createMcpServer's registered handlers: archive with a reason → gone from the live list,
// named in the archived list → get opens with the archive line → a write refused → restore
// with a reason → back in the live list, last; then the tag's archive and restore. Twice, as
// the smoke runs on every deploy and must leave both fixtures live. A run cut short after
// either archive is put right by the next seed. The pure helpers are also checked to say
// what is wrong with a bad reply.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents, milestones, tags } from "../db/schema.js";
import { seedSmokeMilestones } from "../db/seed-smoke-milestones.js";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";
import {
  SMOKE_ARCHIVE_MILESTONE_TITLE,
  SMOKE_ARCHIVE_REASON,
  SMOKE_ARCHIVE_TAG,
  SMOKE_RESTORE_REASON,
  archiveReplyProblems,
  archivedListProblems,
  archivedReadProblems,
  archivedRefusalProblems,
  findMilestoneRef,
  restoreReplyProblems,
  tagArchiveReplyProblems,
  tagRestoreReplyProblems,
} from "../__smoke__/milestone-smoke-steps.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-599/acs/ac-${n}`;

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

let fx: MilestoneFixtureMemex;
let memexArg: string;

async function call(tool: string, args: Record<string, unknown>): Promise<{ text: string; refused: boolean }> {
  const server = createMcpServer(fx.actor.id) as unknown as { _registeredTools: Registry };
  try {
    const r = await server._registeredTools[tool].handler(args, {});
    return { text: r.content.map((c) => c.text).join("\n"), refused: Boolean(r.isError) };
  } catch (err) {
    // A handler throws its refusal; the MCP layer renders it as an isError result.
    return { text: err instanceof Error ? err.message : String(err), refused: true };
  }
}

/** One call as the smoke makes it, which must succeed; its text. */
async function mcpText(tool: string, args: Record<string, unknown>): Promise<string> {
  const r = await call(tool, args);
  expect(r.refused, r.text).toBe(false);
  return r.text;
}

/** The archive fixture and its tag as the database holds them. */
async function fixtureState() {
  const [m] = await db
    .select({ archivedAt: documents.archivedAt, tagArchivedAt: tags.archivedAt })
    .from(documents)
    .innerJoin(milestones, eq(milestones.documentId, documents.id))
    .innerJoin(tags, eq(tags.id, milestones.tagId))
    .where(and(eq(documents.memexId, fx.memexId), eq(documents.title, SMOKE_ARCHIVE_MILESTONE_TITLE)));
  const [t] = await db
    .select({ archivedAt: tags.archivedAt })
    .from(tags)
    .where(and(eq(tags.memexId, fx.memexId), eq(tags.value, SMOKE_ARCHIVE_TAG)));
  return { milestoneArchived: m.archivedAt !== null, milestoneTagArchived: m.tagArchivedAt !== null, tagArchived: t.archivedAt !== null };
}

const LIVE = { milestoneArchived: false, milestoneTagArchived: false, tagArchived: false };

const liveList = () => mcpText("list", { of: "milestones", memex: memexArg });

async function fixtureRef(): Promise<string> {
  const ref = findMilestoneRef(await liveList(), SMOKE_ARCHIVE_MILESTONE_TITLE);
  expect(ref).toMatch(new RegExp(`^${memexArg}/milestones/ms-\\d+$`));
  return ref!;
}

/** The smoke's milestone round trip, call for call. */
async function runMilestoneSteps(ref: string): Promise<void> {
  expect(archiveReplyProblems(await mcpText("milestone", { verb: "archive", ref, reason: SMOKE_ARCHIVE_REASON }), ref)).toEqual([]);
  expect(await fixtureState()).toMatchObject({ milestoneArchived: true, milestoneTagArchived: true });
  expect(findMilestoneRef(await liveList(), SMOKE_ARCHIVE_MILESTONE_TITLE)).toBeNull();
  const archived = await mcpText("list", { of: "milestones", memex: memexArg, archived: true });
  expect(archivedListProblems(archived, ref, SMOKE_ARCHIVE_MILESTONE_TITLE, SMOKE_ARCHIVE_REASON)).toEqual([]);
  expect(archivedReadProblems(await mcpText("get", { ref }), ref, SMOKE_ARCHIVE_REASON)).toEqual([]);
  const refused = await call("milestone", { verb: "update", ref, title: SMOKE_ARCHIVE_MILESTONE_TITLE });
  expect(refused.refused).toBe(true);
  expect(archivedRefusalProblems(refused.text, ref)).toEqual([]);
  const restored = await mcpText("milestone", { verb: "restore", ref, reason: SMOKE_RESTORE_REASON });
  expect(restoreReplyProblems(restored, ref, "Plan")).toEqual([]);
  expect(findMilestoneRef(await liveList(), SMOKE_ARCHIVE_MILESTONE_TITLE)).toBe(ref);
}

/** The smoke's tag round trip, call for call. */
async function runTagSteps(): Promise<void> {
  const archived = await mcpText("tag", { verb: "archive", memex: memexArg, tag: SMOKE_ARCHIVE_TAG });
  expect(tagArchiveReplyProblems(archived, SMOKE_ARCHIVE_TAG)).toEqual([]);
  expect(await fixtureState()).toMatchObject({ tagArchived: true });
  const restored = await mcpText("tag", { verb: "restore", memex: memexArg, tag: SMOKE_ARCHIVE_TAG });
  expect(tagRestoreReplyProblems(restored, SMOKE_ARCHIVE_TAG)).toEqual([]);
}

beforeAll(async () => {
  fx = await seedMilestoneMemex("mssmoke599");
  const slugs = await memexSlugsById(fx.memexId);
  memexArg = `${slugs!.namespace}/${slugs!.memex}`;
  await seedSmokeMilestones(fx.memexId, fx.actor.id);
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-599 archive smoke steps, against the real MCP rendering", () => {
  it("the milestone and the tag round trips, twice, both fixtures left live", async () => {
    tagAc(AC(6));
    tagAc(AC(1));
    tagAc(AC(3));
    const ref = await fixtureRef();
    expect(await fixtureState()).toEqual(LIVE);
    await runMilestoneSteps(ref);
    await runTagSteps();
    await runMilestoneSteps(ref);
    await runTagSteps();
    expect(await fixtureState()).toEqual(LIVE);
  });

  it("a run cut short after both archives: the next seed restores both, and the smoke runs again", async () => {
    tagAc(AC(6));
    const ref = await fixtureRef();
    await mcpText("milestone", { verb: "archive", ref, reason: SMOKE_ARCHIVE_REASON });
    await mcpText("tag", { verb: "archive", memex: memexArg, tag: SMOKE_ARCHIVE_TAG });
    expect(await fixtureState()).toEqual({ milestoneArchived: true, milestoneTagArchived: true, tagArchived: true });

    const seeded = await seedSmokeMilestones(fx.memexId, fx.actor.id);
    expect(await fixtureState()).toEqual(LIVE);
    expect(`${memexArg}/milestones/${seeded.archive.handle}`, "the seed restored it rather than making another").toBe(ref);
    await runMilestoneSteps(ref);
    await runTagSteps();
  });

  it("a re-seed of live fixtures changes nothing", async () => {
    const first = await seedSmokeMilestones(fx.memexId, fx.actor.id);
    const again = await seedSmokeMilestones(fx.memexId, fx.actor.id);
    expect(again).toEqual(first);
    expect(await fixtureState()).toEqual(LIVE);
  });
});

// The red side: each helper names what is wrong with a reply that does not hold.
describe("spec-599 milestone smoke steps say what is wrong", () => {
  const ms = "zzz-smoke/main/milestones/ms-5";
  const title = SMOKE_ARCHIVE_MILESTONE_TITLE;
  const reason = SMOKE_ARCHIVE_REASON;

  it("the archive reply", () => {
    const ok = `ref: ${ms} archived, its tag with it. Its record, history and Specs are kept; it is read-only until restored. Find it with list({ of: 'milestones', archived: true }); bring it back with …`;
    expect(archiveReplyProblems(ok, ms)).toEqual([]);
    expect(archiveReplyProblems(ok.replace("ms-5", "ms-6"), ms)).toHaveLength(1);
    expect(archiveReplyProblems("Archiving a milestone needs a reason", ms)).toHaveLength(2);
  });

  it("the archived list: absent, or no reason", () => {
    const line = `- ref: ${ms} "${title}" · Plan · tag milestone::smoke-599-archive · 0 Specs · owner: Smoke Owner · Archived 2 Nov by Smoke Owner: "${reason}"`;
    expect(archivedListProblems(`Archived milestones (1), newest first:\n${line}`, ms, title, reason)).toEqual([]);
    expect(archivedListProblems("No archived milestones in this Memex.", ms, title, reason)).toHaveLength(1);
    expect(archivedListProblems(line.replace(`: "${reason}"`, ""), ms, title, reason)).toHaveLength(1);
  });

  it("the archived read: a live read, or no restore line", () => {
    const head = `Archived 2 Nov by Smoke Owner: "${reason}"`;
    const how = `Read-only while archived: every write on it is refused. Restore it with milestone(verb: 'restore', ref: "${ms}", reason: "…"); it comes back …`;
    expect(archivedReadProblems(`${head}\n${how}\nref: ${ms}`, ms, reason)).toEqual([]);
    expect(archivedReadProblems(`ref: ${ms}\nMilestone ms-5 …`, ms, reason)).toHaveLength(2);
    expect(archivedReadProblems(`${head}\nref: ${ms}`, ms, reason)).toHaveLength(1);
  });

  it("the refusal and the restore reply", () => {
    expect(archivedRefusalProblems("ms-5 is archived. Restore it to change it.", ms)).toEqual([]);
    expect(archivedRefusalProblems("Ref not found", ms)).toHaveLength(1);
    expect(restoreReplyProblems(`ref: ${ms} restored in Plan, at #4, the bottom of the ranking, with its tag.`, ms, "Plan")).toEqual([]);
    expect(restoreReplyProblems(`ref: ${ms} restored in Done, with the Done milestones, with its tag.`, ms, "Plan")).toHaveLength(1);
  });

  it("the tag replies", () => {
    const tag = SMOKE_ARCHIVE_TAG;
    expect(tagArchiveReplyProblems(`Archived tag ${tag}. The Specs that carry it keep it; it is no longer offered …`, tag)).toEqual([]);
    expect(tagArchiveReplyProblems(`Tag ${tag} is already archived. Restore it with …`, tag)).toEqual([]);
    expect(tagArchiveReplyProblems(`Tag "${tag}" not found in this Memex`, tag)).toHaveLength(1);
    expect(tagRestoreReplyProblems(`Restored tag ${tag}. It is offered in pickers and board filters again.`, tag)).toEqual([]);
    expect(tagRestoreReplyProblems(`Tag ${tag} is not archived; nothing changed.`, tag)).toHaveLength(1);
  });
});
