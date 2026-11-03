// spec-608 t-10 — the "remove an AC in Plan" and "a need edit after Start needs a reason"
// smoke's steps, run in-process against a local database (std-17's live run is the deploy
// tail's, after merge + deploy; this is the offline proof that the steps and shapes match
// what the deployed code renders).
//
// On the seeded fixture (db/seed-smoke-milestones.ts), the smoke's calls
// (__smoke__/milestones.spec-608.smoke.test.ts) are replayed call for call through
// createMcpServer's registered handlers:
//   - Plan fixture: `milestone ac` adds the smoke's AC, `milestone remove-ac` removes it,
//     `get` lists it as removed. Twice, as the smoke runs on every deploy: each run adds
//     one removed AC, and the spec-591 smoke's `firstAcRef` still names the fixture's own.
//   - Started fixture: `section update` swaps the need section's text → `get` shows
//     "Needs a reason (1)" naming the section → `milestone reason` by `s-N` → zero. Twice,
//     the fixture left as found. A run cut short after the edit, and an older fixture with
//     no need section yet, are both put right by the next seed.
// The pure helpers (milestone-smoke-steps.ts) are also checked to say what is wrong with a
// bad reply.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, ne } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { docSections, documents, milestoneAcs, milestones } from "../db/schema.js";
import { seedSmokeMilestones } from "../db/seed-smoke-milestones.js";
import { readPendingReasons } from "../services/milestones/index.js";
import { deleteSection } from "../services/sections.js";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";
import {
  SMOKE_MILESTONE_TITLE,
  SMOKE_NEED_REASON,
  SMOKE_NEED_TEXTS,
  SMOKE_NEED_TITLE,
  SMOKE_REMOVABLE_AC_STATEMENT,
  SMOKE_STARTED_MILESTONE_TITLE,
  addedAcRef,
  findMilestoneRef,
  firstAcRef,
  needEditPendingProblems,
  needReasonReplyProblems,
  needSectionOf,
  nextNeedText,
  pendingCountOf,
  removeAcReplyProblems,
  removedAcCountOf,
  removedAcProblems,
} from "../__smoke__/milestone-smoke-steps.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-608/acs/ac-${n}`;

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

async function fixtureRef(title: string): Promise<string> {
  const list = await mcpText("list", { of: "milestones", memex: memexArg });
  const ref = findMilestoneRef(list, title);
  expect(ref).toMatch(new RegExp(`^${memexArg}/milestones/ms-\\d+$`));
  return ref!;
}

async function fixtureId(title: string): Promise<string> {
  const [m] = await db
    .select({ id: documents.id })
    .from(documents)
    .innerJoin(milestones, eq(milestones.documentId, documents.id))
    .where(and(eq(documents.memexId, fx.memexId), eq(documents.title, title)));
  return m.id;
}

/** The started fixture as the database holds it: its live need sections and what is pending. */
async function startedState() {
  const id = await fixtureId(SMOKE_STARTED_MILESTONE_TITLE);
  const sections = await db
    .select({ title: docSections.title })
    .from(docSections)
    .where(and(eq(docSections.docId, id), ne(docSections.status, "deleted")));
  const pending = (await readPendingReasons(fx.memexId, [id])).get(id) ?? [];
  return { sections: sections.map((s) => s.title), pending: pending.length };
}

/** The Plan fixture's milestone ACs by status. */
async function planAcs() {
  const id = await fixtureId(SMOKE_MILESTONE_TITLE);
  const rows = await db
    .select({ seq: milestoneAcs.seq, status: milestoneAcs.status, statement: milestoneAcs.statement })
    .from(milestoneAcs)
    .where(eq(milestoneAcs.milestoneId, id));
  return {
    active: rows.filter((r) => r.status === "active").map((r) => r.statement),
    removed: rows.filter((r) => r.status === "removed").map((r) => r.statement),
  };
}

/** The smoke's add → remove-ac → get, call for call. */
async function runRemoveSteps(ref: string): Promise<string> {
  const added = await mcpText("milestone", { verb: "ac", ref, statement: SMOKE_REMOVABLE_AC_STATEMENT });
  const acRef = addedAcRef(added, ref, SMOKE_REMOVABLE_AC_STATEMENT);
  expect(acRef, added).not.toBeNull();
  const before = await mcpText("get", { ref });
  const removed = await mcpText("milestone", { verb: "remove-ac", ref: acRef });
  expect(removeAcReplyProblems(removed, acRef!, SMOKE_REMOVABLE_AC_STATEMENT)).toEqual([]);
  expect(removedAcProblems(before, await mcpText("get", { ref }), acRef!)).toEqual([]);
  return acRef!;
}

/** The smoke's need edit → Needs a reason (1) → reason by section → zero, call for call. */
async function runNeedSteps(ref: string): Promise<string> {
  const before = await mcpText("get", { ref });
  expect(pendingCountOf(before)).toBe(0);
  const section = needSectionOf(before, SMOKE_NEED_TITLE);
  expect(section, before).not.toBeNull();
  const text = nextNeedText(section!.content);
  await mcpText("section", { verb: "update", ref: section!.ref, content: text });
  expect(needEditPendingProblems(await mcpText("get", { ref }), section!.ref, SMOKE_NEED_TITLE)).toEqual([]);
  const reply = await mcpText("milestone", {
    verb: "reason",
    ref,
    section: section!.ref.split("/").at(-1),
    reason: SMOKE_NEED_REASON,
  });
  expect(needReasonReplyProblems(reply, ref, section!.ref, SMOKE_NEED_TITLE, SMOKE_NEED_REASON)).toEqual([]);
  const after = await mcpText("get", { ref });
  expect(pendingCountOf(after)).toBe(0);
  expect(needSectionOf(after, SMOKE_NEED_TITLE)?.content).toBe(text);
  return text;
}

beforeAll(async () => {
  fx = await seedMilestoneMemex("mssmoke608");
  const slugs = await memexSlugsById(fx.memexId);
  memexArg = `${slugs!.namespace}/${slugs!.memex}`;
  await seedSmokeMilestones(fx.memexId, fx.actor.id);
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-608 remove-ac smoke steps, against the real MCP rendering", () => {
  it("add, remove-ac, get: removed and listed apart, twice, the fixture's own AC still first", async () => {
    tagAc(AC(5));
    tagAc(AC(1));
    const ref = await fixtureRef(SMOKE_MILESTONE_TITLE);
    const own = firstAcRef(await mcpText("get", { ref }), ref);
    expect(own).toMatch(/\/acs\/ac-1$/);

    const first = await runRemoveSteps(ref);
    const second = await runRemoveSteps(ref);
    expect(second, "a removed number is never reused").not.toBe(first);

    expect(firstAcRef(await mcpText("get", { ref }), ref), "the spec-591 smoke still finds the fixture's AC").toBe(own);
    const acs = await planAcs();
    expect(acs.active).toEqual(["The post-deploy smoke can set this AC's covering Spec"]);
    expect(acs.removed).toEqual([SMOKE_REMOVABLE_AC_STATEMENT, SMOKE_REMOVABLE_AC_STATEMENT]);
  });
});

describe("spec-608 need-edit smoke steps, against the real MCP rendering", () => {
  it("edit, Needs a reason (1), reason by section, zero: twice, the text swapped back, the fixture left as found", async () => {
    tagAc(AC(6));
    const ref = await fixtureRef(SMOKE_STARTED_MILESTONE_TITLE);
    const before = await startedState();
    expect(before).toEqual({ sections: [SMOKE_NEED_TITLE], pending: 0 });

    expect(await runNeedSteps(ref)).toBe(SMOKE_NEED_TEXTS[1]);
    expect(await runNeedSteps(ref)).toBe(SMOKE_NEED_TEXTS[0]);
    expect(await startedState()).toEqual(before);
  });

  it("a run cut short after the edit: the next seed answers it and the smoke runs again", async () => {
    tagAc(AC(6));
    const ref = await fixtureRef(SMOKE_STARTED_MILESTONE_TITLE);
    const section = needSectionOf(await mcpText("get", { ref }), SMOKE_NEED_TITLE)!;
    await mcpText("section", { verb: "update", ref: section.ref, content: nextNeedText(section.content) });
    expect(await startedState()).toMatchObject({ pending: 1 });

    await seedSmokeMilestones(fx.memexId, fx.actor.id);
    expect(await startedState()).toEqual({ sections: [SMOKE_NEED_TITLE], pending: 0 });
    await runNeedSteps(ref);
  });

  it("an older started fixture with no need section: the seed adds one, answers the add, and the smoke runs", async () => {
    tagAc(AC(6));
    const ref = await fixtureRef(SMOKE_STARTED_MILESTONE_TITLE);
    const id = await fixtureId(SMOKE_STARTED_MILESTONE_TITLE);
    const [s] = await db
      .select({ id: docSections.id })
      .from(docSections)
      .where(and(eq(docSections.docId, id), eq(docSections.title, SMOKE_NEED_TITLE), ne(docSections.status, "deleted")));
    await deleteSection(fx.memexId, s.id, { actorUserId: fx.actor.id, channel: "rest_ui" });
    expect(await startedState()).toEqual({ sections: [], pending: 1 });

    await seedSmokeMilestones(fx.memexId, fx.actor.id);
    expect(await startedState()).toEqual({ sections: [SMOKE_NEED_TITLE], pending: 0 });
    await runNeedSteps(ref);
  });
});

// The red side: each helper names what is wrong with a reply that does not hold.
describe("spec-608 milestone smoke steps say what is wrong", () => {
  const ms = "zzz-smoke/main/milestones/ms-3";
  const ac = `${ms}/acs/ac-7`;
  const section = `${ms}/sections/s-2`;
  const st = SMOKE_REMOVABLE_AC_STATEMENT;

  it("the added AC's ref: another milestone, other words, or an edit", () => {
    expect(addedAcRef(`ref: ${ac} added [active] "${st}"`, ms, st)).toBe(ac);
    expect(addedAcRef(`ref: zzz-smoke/main/milestones/ms-4/acs/ac-7 added [active] "${st}"`, ms, st)).toBeNull();
    expect(addedAcRef(`ref: ${ac} added [active] "Other words"`, ms, st)).toBeNull();
    expect(addedAcRef(`ref: ${ac} edited [active] "${st}"`, ms, st)).toBeNull();
  });

  it("the remove-ac reply: a refusal, or another AC", () => {
    const ok = `ref: ${ac} removed "${st}".\nIt no longer counts toward Done. Nothing is deleted: …`;
    expect(removeAcReplyProblems(ok, ac, st)).toEqual([]);
    expect(removeAcReplyProblems(ok.replace("ac-7", "ac-8"), ac, st)).toHaveLength(1);
    expect(removeAcReplyProblems("Removing a milestone AC after the milestone has started is done by a person …", ac, st)).toHaveLength(2);
  });

  it("the read after removal: the removed count up by one and the AC no longer active, never its own line", () => {
    const active = `Milestone ACs (1); …\n- ref: ${ac} [active] "${st}" · Open`;
    const head = (n: number) => `Removed milestone ACs (${n}), not counted, newest first:`;
    const after = (n: number) => `Milestone ACs (1); …\n- ref: ${ms}/acs/ac-1 [active] "x" · Open\n${head(n)}\n- ref: ${ms}/acs/ac-6 [removed] "${st}" · …`;
    // The first removal; then the 31st, whose own line is not among the 20 named.
    expect(removedAcProblems(active, after(1), ac)).toEqual([]);
    expect(removedAcProblems(after(30), after(31), ac)).toEqual([]);
    expect(removedAcCountOf(after(31))).toBe(31);
    expect(removedAcCountOf(active)).toBe(0);
    expect(removedAcProblems(after(30), after(30), ac)).toEqual(["the removed count went 30 → 30, not up by one"]);
    expect(removedAcProblems(active, active, ac)).toHaveLength(2);
  });

  it("the need section and the next text", () => {
    const get = `Need (1 sections):\n- ref: ${section} ${SMOKE_NEED_TITLE}\n${SMOKE_NEED_TEXTS[0]}`;
    expect(needSectionOf(get, SMOKE_NEED_TITLE)).toEqual({ ref: section, content: SMOKE_NEED_TEXTS[0] });
    expect(needSectionOf(get, "Problem space")).toBeNull();
    expect(nextNeedText(SMOKE_NEED_TEXTS[0])).toBe(SMOKE_NEED_TEXTS[1]);
    expect(nextNeedText(SMOKE_NEED_TEXTS[1])).toBe(SMOKE_NEED_TEXTS[0]);
    expect(nextNeedText("anything else")).toBe(SMOKE_NEED_TEXTS[0]);
  });

  it("the Needs a reason block: another count, another section, or no ref", () => {
    const line = `- need section "${SMOKE_NEED_TITLE}" was edited · by Smoke Owner (mcp) · 2 Nov 09:00 · ref: ${section}`;
    expect(needEditPendingProblems(`Needs a reason (1):\n${line}`, section, SMOKE_NEED_TITLE)).toEqual([]);
    expect(needEditPendingProblems(`Needs a reason (2):\n${line}`, section, SMOKE_NEED_TITLE)).toHaveLength(1);
    expect(needEditPendingProblems(`Needs a reason (1):\n${line}`, `${ms}/sections/s-9`, SMOKE_NEED_TITLE)).toHaveLength(1);
    expect(needEditPendingProblems(`ref: ${ms}`, section, SMOKE_NEED_TITLE)).toHaveLength(2);
  });

  it("the reason reply: a refusal, another section, or more still pending", () => {
    const head = `ref: ${ms} reason given: need section "${SMOKE_NEED_TITLE}" was edited (ref: ${section}) · reason: "${SMOKE_NEED_REASON}" (added by Smoke Owner, from a coding agent).`;
    const ok = `${head}\nNothing else on ms-3 needs a reason.`;
    expect(needReasonReplyProblems(ok, ms, section, SMOKE_NEED_TITLE, SMOKE_NEED_REASON)).toEqual([]);
    expect(needReasonReplyProblems(ok, ms, `${ms}/sections/s-9`, SMOKE_NEED_TITLE, SMOKE_NEED_REASON)).toHaveLength(1);
    expect(
      needReasonReplyProblems(`${head}\n1 more change on ms-3 still needs a reason: …`, ms, section, SMOKE_NEED_TITLE, SMOKE_NEED_REASON),
    ).toHaveLength(1);
    expect(needReasonReplyProblems("Nothing on ms-3 needs a reason for need section s-2: …", ms, section, SMOKE_NEED_TITLE, SMOKE_NEED_REASON)).toHaveLength(2);
  });
});
