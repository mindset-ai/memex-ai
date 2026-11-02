// spec-608 t-4 (dec-4; ac-6, ac-11, ac-17) — every section write on a milestone's need
// goes through one milestone hook in the generic section service (need-edits.ts).
//
// Driven two ways, as the AC demands:
//   - the MCP `section` tool, through createMcpServer's registered handler (channel mcp):
//     add, update, edit (find/replace), retitle, delete, restore;
//   - the paths the milestone page takes: addMilestoneSection (the chips) and the generic
//     section service with a rest_ui ctx (the page's per-section Edit), plus split.
// It proves: nothing recorded in Plan; one need_edited row per write In progress and at
// Sign off, naming the section and carrying who / how / when and NO section text; Done and
// archived refused on every route with nothing written; a Spec's sections untouched by any
// of it; the pending-reasons rule (spec-593) reporting the latest unexplained edit per
// section on every read; and the reason write accepting a reason on a need edit.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type postgres from "postgres";
import { and, eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { MILESTONE_ARCHIVED_CODE, MILESTONE_DONE_CODE, SCOPE_REASON_EXISTS_CODE, type DoneRecord } from "@memex/shared";
import { db, runWithMemexId, sqlClient } from "../../db/connection.js";
import { docSections, milestoneEvents, milestones } from "../../db/schema.js";
import { createMcpServer } from "../../mcp/tools.js";
import { memexSlugsById } from "../../mcp/refs.js";
import { bus, type ChangeEvent } from "../bus.js";
import type { RequestCtx } from "../mutate.js";
import { addSection, deleteSection, restoreSection, retitleSection, splitSection, updateSection } from "../sections.js";
import { addAnchoredComment } from "../comments.js";
import { applyCommentAction, undoCommentAction } from "../comment-actions.js";
import {
  addMilestoneSection,
  addScopeChangeReason,
  archiveMilestone,
  createMilestone,
  getMilestone,
  getMilestoneList,
  listMilestoneHistory,
  startMilestone,
} from "./index.js";
import { readPendingReasons } from "./pending-reasons.js";
import { cleanupMilestoneFixtures, linkTag, seedMilestoneMemex, seedSpec, type MilestoneFixtureMemex } from "./__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-608/acs/ac-${n}`;
/** spec-599's own AC for the archived refusal, which spec-608's hook carries (spec-599 s-2). */
const SPEC_599_AC_17 = "mindset-prod/memex-building-itself/specs/spec-599/acs/ac-17";
const TARGET = "2027-03-01";
// Bodies with a heading, so a split reaches the hook rather than stopping at "no headings".
const FROZEN = "Frozen.\n\n## More\nText.";
const ARCHIVED_TEXT = "Archived text.\n\n## Part\nMore.";

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

let fx: MilestoneFixtureMemex;
let slugs: { namespace: string; memex: string };
let person: RequestCtx;
let captured: ChangeEvent[] = [];
let unsubscribe: () => void = () => {};
let n = 0;

/**
 * Runs `fn` and captures every statement that reaches Postgres while it runs, and how many
 * transactions it opens (the spy pending-reasons-index.spec-593 uses). Called with no tenant
 * context in force, so the RLS seam opens no micro-transaction of its own.
 */
async function capture<T>(fn: () => Promise<T>): Promise<{ statements: string[]; begins: number }> {
  const statements: string[] = [];
  let begins = 0;
  type Unsafe = (...args: unknown[]) => unknown;
  type Tx = postgres.TransactionSql;
  const originalBegin = sqlClient.begin.bind(sqlClient) as unknown as (cb: (tx: Tx) => unknown) => Promise<unknown>;
  const originalUnsafe = sqlClient.unsafe.bind(sqlClient) as Unsafe;
  const begin = vi.spyOn(sqlClient, "begin").mockImplementation(((cb: (tx: Tx) => unknown) => {
    begins += 1;
    return originalBegin(cb);
  }) as never);
  const unsafe = vi.spyOn(sqlClient, "unsafe").mockImplementation(((...args: unknown[]) => {
    statements.push(String(args[0]));
    return originalUnsafe(...args);
  }) as never);
  try {
    await fn();
    return { statements: [...statements], begins };
  } finally {
    // std-37 cl-5: restore what the test replaced.
    begin.mockRestore();
    unsafe.mockRestore();
  }
}

const text = (r: ToolResult) => r.content.map((c) => c.text).join("\n");

async function mcp(args: Record<string, unknown>, tool = "section"): Promise<ToolResult> {
  const registry = (createMcpServer(fx.actor.id) as unknown as { _registeredTools: Registry })._registeredTools;
  return registry[tool].handler(args, {} as unknown);
}

async function mcpOk(args: Record<string, unknown>): Promise<string> {
  const r = await mcp(args);
  expect(r.isError, text(r)).toBeFalsy();
  return text(r);
}

interface Ms {
  id: string;
  handle: string;
  ref: string;
}

/** A milestone with one member Spec, in `stage` (Plan unless started). */
async function milestone(stage: "plan" | "in_progress" | "sign_off" = "in_progress"): Promise<Ms> {
  n += 1;
  const ms = await createMilestone(person, fx.memexId, {
    title: `Need edits ${n}`,
    ownerUserId: fx.actor.id,
    targetDate: TARGET,
    tag: { kind: "new", value: `need-${n}-${Date.now().toString(36)}` },
  });
  await linkTag(fx.memexId, ms.tag.id, [(await seedSpec(fx.memexId)).id]);
  if (stage !== "plan") await startMilestone(person, fx.memexId, ms.handle);
  // Sign off's own entry conditions are spec-591's; only the stage matters here (fixture write).
  if (stage === "sign_off") await db.update(milestones).set({ stage: "sign_off" }).where(eq(milestones.documentId, ms.id));
  return { id: ms.id, handle: ms.handle, ref: `${slugs.namespace}/${slugs.memex}/milestones/${ms.handle}` };
}

/** A need section on `ms`, added in Plan-free fixture fashion through the real add (before Start, or as setup). */
async function section(ms: Ms, title: string, content: string) {
  return runWithMemexId(fx.memexId, async () =>
    addMilestoneSection(person, fx.memexId, ms.handle, { sectionType: "custom", title, content }),
  );
}

const sectionRef = (ms: Ms, seq: number) => `${ms.ref}/sections/s-${seq}`;

async function needRows(ms: Ms) {
  return runWithMemexId(fx.memexId, async () =>
    db
      .select()
      .from(milestoneEvents)
      .where(and(eq(milestoneEvents.milestoneId, ms.id), eq(milestoneEvents.kind, "need_edited")))
      .orderBy(milestoneEvents.createdAt, milestoneEvents.id),
  );
}

const sectionRow = async (id: string) =>
  (await runWithMemexId(fx.memexId, async () => db.select().from(docSections).where(eq(docSections.id, id))))[0];

/** Puts `ms` in Done (fixture write: Mark done's conditions are spec-591's). */
async function markDone(ms: Ms) {
  const record: DoneRecord = {
    doneAt: new Date().toISOString(),
    originalPlan: { targetDate: TARGET, specs: [], acs: [] },
    delivered: [],
    doneBeforeStart: [],
    wontDo: [],
    moved: [],
    removed: [],
    archivedElsewhere: [],
    issues: { settled: [], open: [] },
    acs: [],
    owner: fx.actor.name,
    assignees: [],
    targetDate: TARGET,
    time: { elapsedDays: 1, activeDays: 1, reopenCount: 0 },
  };
  await db.update(milestones).set({ stage: "done", doneAt: new Date(), doneRecord: record }).where(eq(milestones.documentId, ms.id));
}

/** The pending changes of `ms`, read three ways that must agree (list, detail, batch). */
async function pending(ms: Ms) {
  const list = await getMilestoneList(fx.memexId, {});
  const item = list.items.find((i) => i.id === ms.id);
  const detail = (await getMilestone(fx.memexId, ms.id))!;
  const batch = (await readPendingReasons(fx.memexId, [ms.id])).get(ms.id) ?? [];
  expect(detail.pendingReasons).toEqual(batch);
  expect(detail.pendingReasonCount).toBe(batch.length);
  expect(item?.pendingReasonCount).toBe(batch.length);
  return batch;
}

beforeAll(async () => {
  fx = await seedMilestoneMemex("s608need");
  slugs = (await memexSlugsById(fx.memexId))!;
  person = { actorUserId: fx.actor.id, channel: "rest_ui" };
  unsubscribe = bus.subscribe({ memexId: fx.memexId }, (e) => captured.push(e));
});

afterEach(() => {
  captured = [];
});

afterAll(async () => {
  unsubscribe();
  await cleanupMilestoneFixtures();
});

// ── ac-17: one hook, every write, through the MCP section verb ─────────────────

describe("spec-608 ac-17: every MCP section verb on a started milestone's need records need_edited", () => {
  it("add, update, edit, retitle, delete and restore each record one row naming the section, by mcp, with no text", async () => {
    tagAc(AC(17));
    tagAc(AC(11));
    tagAc(AC(6));
    const ms = await milestone("in_progress");
    const s = await section(ms, "Who it's for", "SECRET-SETUP");
    const ref = sectionRef(ms, s.seq);

    await mcpOk({ verb: "add", ref: ms.ref, sectionType: "custom", title: "Agent section", content: "SECRET-ADDED" });
    await mcpOk({ verb: "update", ref, content: "SECRET-UPDATED body" });
    await mcpOk({ verb: "edit", ref, oldText: "SECRET-UPDATED", newText: "SECRET-EDITED" });
    await mcpOk({ verb: "retitle", ref, title: "Who it is for" });
    await mcpOk({ verb: "delete", ref });
    await mcpOk({ verb: "restore", ref });

    // The writes landed.
    const row = await sectionRow(s.id);
    expect(row.content).toBe("SECRET-EDITED body");
    expect(row.title).toBe("Who it is for");
    expect(row.status).not.toBe("deleted");

    const rows = await needRows(ms);
    // The setup add came from the page (rest_ui) after Start: it records too.
    expect(rows.map((r) => [r.channel, (r.toValue as { action: string }).action])).toEqual([
      ["rest_ui", "added"],
      ["mcp", "added"],
      ["mcp", "edited"],
      ["mcp", "edited"],
      ["mcp", "retitled"],
      ["mcp", "deleted"],
      ["mcp", "restored"],
    ]);
    const mine = rows.filter((r) => (r.toValue as { sectionId: string }).sectionId === s.id);
    expect(mine.map((r) => (r.toValue as { title: string }).title)).toEqual([
      "Who it's for",
      "Who it's for",
      "Who it's for",
      "Who it is for",
      "Who it is for",
      "Who it is for",
    ]);
    for (const r of rows) {
      expect(r).toMatchObject({
        milestoneHandle: ms.handle,
        specId: null,
        specHandle: null,
        fromValue: null,
        reason: null,
        actorUserId: fx.actor.id,
        actorName: fx.actor.name,
      });
      expect(Object.keys(r.toValue as object).sort()).toEqual(["action", "sectionId", "title"]);
      // History keeps who, when, how and which section: never the text before or after.
      expect(JSON.stringify(r)).not.toContain("SECRET");
    }
  });

  it("emits milestone/updated on the milestone's document with each write, so an open page refreshes", async () => {
    tagAc(AC(17));
    const ms = await milestone("in_progress");
    const s = await section(ms, "Goals", "One.");
    captured = [];
    await mcpOk({ verb: "update", ref: sectionRef(ms, s.seq), content: "Two." });
    expect(captured.filter((e) => e.entity === "milestone" && e.action === "updated" && e.docId === ms.id)).toHaveLength(1);
    expect(captured.some((e) => e.entity === "section" && e.action === "updated" && e.docId === ms.id)).toBe(true);
  });

  it("in Plan records nothing, on MCP or the page, and asks for no reason", async () => {
    tagAc(AC(17));
    tagAc(AC(11));
    const ms = await milestone("plan");
    const s = await section(ms, "Problem", "Before.");
    const ref = sectionRef(ms, s.seq);
    await mcpOk({ verb: "update", ref, content: "After." });
    await mcpOk({ verb: "retitle", ref, title: "Problem space" });
    await updateSection(fx.memexId, s.id, "From the page.", {}, person);
    expect((await sectionRow(s.id)).content).toBe("From the page.");
    expect(await needRows(ms)).toEqual([]);
    expect(await pending(ms)).toEqual([]);
  });
});

// ── the page's paths, Sign off and split ─────────────────────────────────────

describe("spec-608 ac-11: the page's edit after Start is on the record, in In progress and at Sign off", () => {
  it("at Sign off, the chips' add and the per-section edit record rest_ui rows; split records each part", async () => {
    tagAc(AC(11));
    tagAc(AC(17));
    tagAc(AC(6));
    const ms = await milestone("sign_off");
    const s = await section(ms, "Use cases", "Intro\n\n## First\nOne\n\n## Second\nTwo");
    await updateSection(fx.memexId, s.id, "Intro\n\n## First\nOne edited\n\n## Second\nTwo", {}, person);
    const parts = await splitSection(fx.memexId, s.id, person);
    expect(parts).toHaveLength(3);
    const rows = await needRows(ms);
    expect(rows.map((r) => [r.channel, (r.toValue as { action: string }).action])).toEqual([
      ["rest_ui", "added"],
      ["rest_ui", "edited"],
      ["rest_ui", "split"],
      ["rest_ui", "split"],
      ["rest_ui", "split"],
    ]);
    expect(new Set(rows.slice(2).map((r) => (r.toValue as { sectionId: string }).sectionId))).toEqual(
      new Set(parts.map((p) => p.id)),
    );
  });

  it("a comment's Address action and its undo, with the caller's ctx, each record a need edit", async () => {
    tagAc(AC(17));
    tagAc(AC(11));
    const ms = await milestone("in_progress");
    const s = await section(ms, "Who", "Thin section. Tail stays.");
    const comment = await runWithMemexId(fx.memexId, async () =>
      addAnchoredComment(fx.memexId, s.id, "Memex", "Say more.", "Thin section.".length, {
        source: "agent",
        type: "issue",
        actions: [{ label: "Address", kind: "agent", prompt: "Expand it." }],
      }),
    );
    const before = (await needRows(ms)).length;
    const agent: RequestCtx = { actorUserId: fx.actor.id, channel: "in_app_agent" };
    await runWithMemexId(fx.memexId, async () =>
      applyCommentAction(fx.memexId, comment.id, "Address", {
        runEdit: async () => "Thin section, now expanded. Tail stays.",
        ctx: agent,
      }),
    );
    await runWithMemexId(fx.memexId, async () => undoCommentAction(fx.memexId, comment.id, person));
    const added = (await needRows(ms)).slice(before);
    expect(added.map((r) => [r.channel, (r.toValue as { sectionId: string }).sectionId, (r.toValue as { action: string }).action])).toEqual([
      ["in_app_agent", s.id, "edited"],
      ["rest_ui", s.id, "edited"],
    ]);
  });

  it("a write that threads no channel is refused inside its transaction and changes nothing (std-32)", async () => {
    tagAc(AC(17));
    const ms = await milestone("in_progress");
    const s = await section(ms, "Open questions", "Kept.");
    const before = (await needRows(ms)).length;
    await expect(updateSection(fx.memexId, s.id, "Lost.", {}, {})).rejects.toThrow(/channel/);
    expect((await sectionRow(s.id)).content).toBe("Kept.");
    expect(await needRows(ms)).toHaveLength(before);
  });
});

// ── refusals: Done and archived, on every route ──────────────────────────────

describe("spec-608 ac-11: a Done milestone's need is read-only on every route", () => {
  it("refuses MCP and page writes with MILESTONE_DONE_CODE, writing nothing", async () => {
    tagAc(AC(11));
    tagAc(AC(17));
    const ms = await milestone("in_progress");
    const s = await section(ms, "Out of scope", FROZEN);
    const ref = sectionRef(ms, s.seq);
    await markDone(ms);
    const before = (await needRows(ms)).length;
    const doneWords = `${ms.handle} is Done, so its need can't change. Reopen the milestone to change this.`;

    for (const args of [
      { verb: "update", ref, content: "Changed." },
      { verb: "edit", ref, oldText: "Frozen", newText: "Thawed" },
      { verb: "retitle", ref, title: "Renamed" },
      { verb: "delete", ref },
      { verb: "add", ref: ms.ref, sectionType: "custom", title: "Late", content: "Late." },
    ]) {
      const r = await mcp(args);
      expect(r.isError, `${args.verb}: ${text(r)}`).toBe(true);
      // MCP keeps the service's words and hands the reopen to a person (std-34).
      expect(text(r)).toContain(`${ms.handle} is Done, so its need can't change.`);
    }
    const refusal = await updateSection(fx.memexId, s.id, "Changed.", {}, person).catch((e: unknown) => e);
    expect(refusal).toMatchObject({ message: doneWords, code: MILESTONE_DONE_CODE });
    await expect(
      addMilestoneSection(person, fx.memexId, ms.handle, { sectionType: "custom", title: "Late", content: "Late." }),
    ).rejects.toMatchObject({ code: MILESTONE_DONE_CODE });
    await expect(splitSection(fx.memexId, s.id, person)).rejects.toMatchObject({ code: MILESTONE_DONE_CODE });

    const row = await sectionRow(s.id);
    expect([row.content, row.title, row.status]).toEqual([FROZEN, "Out of scope", "active"]);
    expect(await needRows(ms)).toHaveLength(before);
  });

  it("refuses a deleted section's restore on a Done milestone too", async () => {
    tagAc(AC(11));
    const ms = await milestone("in_progress");
    const s = await section(ms, "Goals", "Gone.");
    await deleteSection(fx.memexId, s.id, person);
    await markDone(ms);
    await expect(restoreSection(fx.memexId, s.id, person)).rejects.toMatchObject({ code: MILESTONE_DONE_CODE });
    expect((await sectionRow(s.id)).status).toBe("deleted");
  });
});

describe("spec-599 ac-17 (through spec-608's hook): an archived milestone's need is refused", () => {
  it("refuses every section write with MILESTONE_ARCHIVED_CODE and the restore wording, writing nothing", async () => {
    tagAc(SPEC_599_AC_17);
    const ms = await milestone("in_progress");
    const s = await section(ms, "Problem", ARCHIVED_TEXT);
    await archiveMilestone(person, fx.memexId, ms.handle, "No longer needed");
    const before = (await needRows(ms)).length;
    const words = `${ms.handle} is archived. Restore it to change it.`;
    for (const write of [
      () => updateSection(fx.memexId, s.id, "Changed.", {}, person),
      () => retitleSection(fx.memexId, s.id, "Renamed", undefined, person),
      () => deleteSection(fx.memexId, s.id, person),
      () => splitSection(fx.memexId, s.id, person),
      () => addSection(fx.memexId, ms.id, "custom-9", "x", "Late", undefined, person),
    ]) {
      await expect(write()).rejects.toMatchObject({ message: words, code: MILESTONE_ARCHIVED_CODE });
    }
    // Over MCP the archived milestone is refused too (by the ref resolver or the hook).
    const r = await mcp({ verb: "update", ref: sectionRef(ms, s.seq), content: "Changed." });
    expect(r.isError, text(r)).toBe(true);
    expect((await sectionRow(s.id)).content).toBe(ARCHIVED_TEXT);
    expect(await needRows(ms)).toHaveLength(before);
  });
});

describe("spec-608 ac-17: a document that is not a milestone is untouched by the hook", () => {
  it("a Spec's section writes record no milestone history and emit no milestone key", async () => {
    tagAc(AC(17));
    const ms = await milestone("in_progress");
    const spec = await seedSpec(fx.memexId);
    const s = await runWithMemexId(fx.memexId, async () => addSection(fx.memexId, spec.id, "notes", "Spec text.", "Notes", undefined, person));
    captured = [];
    await updateSection(fx.memexId, s.id, "Edited.", {}, {});
    await retitleSection(fx.memexId, s.id, "Notes 2", undefined, person);
    await deleteSection(fx.memexId, s.id, person);
    await restoreSection(fx.memexId, s.id, person);
    expect((await sectionRow(s.id)).content).toBe("Edited.");
    expect(captured.some((e) => e.entity === "milestone")).toBe(false);
    // Every need_edited row in this Memex belongs to a milestone and names one of its
    // sections; none names the Spec's section.
    const rows = await runWithMemexId(fx.memexId, async () =>
      db
        .select({ milestoneId: milestoneEvents.milestoneId, toValue: milestoneEvents.toValue })
        .from(milestoneEvents)
        .where(and(eq(milestoneEvents.memexId, fx.memexId), eq(milestoneEvents.kind, "need_edited"))),
    );
    expect(rows.filter((r) => (r.toValue as { sectionId: string }).sectionId === s.id)).toEqual([]);
    expect(rows.filter((r) => r.milestoneId === spec.id)).toEqual([]);
    expect(await needRows(ms)).toEqual([]);
  });

  it("a Spec's section edit runs the same statements as before: no transaction, no milestone query", async () => {
    tagAc(AC(17));
    const spec = await seedSpec(fx.memexId);
    const s = await runWithMemexId(fx.memexId, async () => addSection(fx.memexId, spec.id, "notes", "Spec text.", "Notes", undefined, person));
    const { statements, begins } = await capture(() => updateSection(fx.memexId, s.id, "Edited.", {}, person));
    expect(begins).toBe(0);
    expect(statements.some((q) => /milestone/i.test(q))).toBe(false);
    // Up to the write, exactly what updateSection always ran: the section read, the parent
    // read (which already says the docType), resolveActorColumns' user read, the UPDATE.
    // Anything after it is the fire-and-forget embed (best-effort, not the hook's).
    const write = statements.findIndex((q) => /^update "doc_sections"/.test(q));
    const tableOf = (q: string) => /^update "(\w+)"/.exec(q)?.[1] ?? /\bfrom "(\w+)"/.exec(q)?.[1];
    expect(statements.slice(0, write + 1).map(tableOf)).toEqual([
      "doc_sections",
      "documents",
      "users",
      "doc_sections",
    ]);
  });
});

// ── pending reasons (spec-593's rule, extended) ─────────────────────────────

describe("spec-608 ac-11 / ac-17: need edits in pending reasons and Scope changes", () => {
  it("reports the latest unexplained edit per section, on the list, the detail and the batch", async () => {
    tagAc(AC(11));
    tagAc(AC(17));
    tagAc(AC(6));
    const ms = await milestone("in_progress");
    const a = await section(ms, "Who", "A1");
    const b = await section(ms, "Goals", "B1");
    await mcpOk({ verb: "update", ref: sectionRef(ms, a.seq), content: "A2" });
    await updateSection(fx.memexId, a.id, "A3", {}, person);
    await mcpOk({ verb: "update", ref: sectionRef(ms, b.seq), content: "B2" });

    const rows = await needRows(ms);
    const latestA = rows.filter((r) => (r.toValue as { sectionId: string }).sectionId === a.id).at(-1)!;
    const latestB = rows.filter((r) => (r.toValue as { sectionId: string }).sectionId === b.id).at(-1)!;
    const p = await pending(ms);
    expect(p.map((c) => [c.kind, c.eventId, c.section])).toEqual([
      ["need_edited", latestB.id, { id: b.id, title: "Goals" }],
      ["need_edited", latestA.id, { id: a.id, title: "Who" }],
    ]);
    expect(p[0]).toMatchObject({ specId: null, actorName: fx.actor.name, channel: "mcp" });
    expect(p[1].channel).toBe("rest_ui");

    // Scope changes (the history read) returns the rows with the section's title, and
    // flags only each section's latest as pending.
    const history = await listMilestoneHistory(fx.memexId, ms.id);
    const needEvents = history.events.filter((e) => e.kind === "need_edited");
    expect(needEvents).toHaveLength(rows.length);
    expect(needEvents.filter((e) => e.pending).map((e) => e.id).sort()).toEqual([latestA.id, latestB.id].sort());
    expect(needEvents.find((e) => e.id === latestA.id)!.toValue).toEqual({ sectionId: a.id, title: "Who", action: "edited" });
    const onlyPending = await listMilestoneHistory(fx.memexId, ms.id, { needsReason: true });
    expect(onlyPending.events.map((e) => e.id).sort()).toEqual([latestA.id, latestB.id].sort());

    // An agent's get on the milestone names each pending edit by its section, never an id.
    const got = await mcp({ ref: ms.ref }, "get");
    expect(got.isError, text(got)).toBeFalsy();
    expect(text(got)).toContain("Needs a reason (2):");
    expect(text(got)).toContain('- need section "Goals" was edited · by');
    expect(text(got)).toContain('- need section "Who" was edited · by');
    expect(text(got)).not.toContain(a.id);
    expect(text(got)).not.toContain(latestA.id);
  });

  it("a reason on the latest edit clears that section; a later edit asks again; a reasoned row never asks", async () => {
    tagAc(AC(11));
    tagAc(AC(17));
    tagAc(AC(6));
    const ms = await milestone("in_progress");
    const a = await section(ms, "Who", "A1");
    await mcpOk({ verb: "update", ref: sectionRef(ms, a.seq), content: "A2" });
    const [pendingEdit] = await pending(ms);
    expect(pendingEdit.kind).toBe("need_edited");

    const added = await addScopeChangeReason(
      { actorUserId: fx.member.id, channel: "rest_ui" },
      fx.memexId,
      ms.handle,
      pendingEdit.eventId,
      "Clarified who it serves",
    );
    expect(added.event).toMatchObject({ kind: "need_edited", reason: "Clarified who it serves", reasonAddedByName: fx.member.name, reasonAddedChannel: "rest_ui" });
    expect(added.paired).toBeNull();
    expect(await pending(ms)).toEqual([]);
    // The edit's own who and how stay as recorded.
    const stored = (await needRows(ms)).find((r) => r.id === pendingEdit.eventId)!;
    expect([stored.actorName, stored.channel]).toEqual([fx.actor.name, "mcp"]);

    // A second reason on the same edit is the existing 409.
    await expect(
      addScopeChangeReason(person, fx.memexId, ms.handle, pendingEdit.eventId, "Again"),
    ).rejects.toMatchObject({ code: SCOPE_REASON_EXISTS_CODE });

    await updateSection(fx.memexId, a.id, "A3", {}, person);
    const again = await pending(ms);
    expect(again).toHaveLength(1);
    expect(again[0].eventId).not.toBe(pendingEdit.eventId);
  });

  it("at Done nothing is pending, and in Plan nothing ever was", async () => {
    tagAc(AC(11));
    const ms = await milestone("in_progress");
    const a = await section(ms, "Who", "A1");
    await updateSection(fx.memexId, a.id, "A2", {}, person);
    expect(await pending(ms)).toHaveLength(1);
    await markDone(ms);
    const detail = (await getMilestone(fx.memexId, ms.id))!;
    expect(detail.pendingReasonCount).toBe(0);
  });
});
