// spec-608 t-4 (dec-4; ac-11, ac-17) — the need-edit hook under the RESTRICTED `memex_app`
// role.
//
// Runs ONLY under vitest.rls.config.ts, where the Drizzle singleton connects as the
// RLS-subject role production uses (std-36: ENABLE, never FORCE, so the owner suite
// bypasses RLS). It proves:
//   - an agent's section edit over MCP (no tenant context in force, as here) locks the
//     milestone, records its need_edited row, and the pending read and the reason write see
//     it, all under the Memex's own tenant context;
//   - the history row stays in the milestone's own Memex: another Memex's milestone, and
//     its pending count, are untouched;
//   - the Done refusal reads the milestones row under RLS too (an unreadable row would make
//     the refusal a not-found, or let the write through).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { MILESTONE_DONE_CODE, type DoneRecord } from "@memex/shared";
import { db, memexContext, runWithMemexId } from "../../db/connection.js";
import { docSections, milestoneEvents, milestones } from "../../db/schema.js";
import { createMcpServer } from "../../mcp/tools.js";
import { memexSlugsById } from "../../mcp/refs.js";
import type { RequestCtx } from "../mutate.js";
import { updateSection } from "../sections.js";
import { addMilestoneSection, addScopeChangeReason, createMilestone, startMilestone } from "./index.js";
import { readPendingReasons } from "./pending-reasons.js";
import { cleanupMilestoneFixtures, linkTag, seedMilestoneMemex, seedSpec, type MilestoneFixtureMemex } from "./__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-608/acs/ac-${n}`;

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;

/** A started milestone of `fx` with one need section, and the section's MCP ref. */
async function startedWithSection(fx: MilestoneFixtureMemex, label: string) {
  const ctx: RequestCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  const ms = await createMilestone(ctx, fx.memexId, {
    title: label,
    ownerUserId: fx.actor.id,
    targetDate: "2027-03-01",
    tag: { kind: "new", value: `${label}-${Date.now().toString(36)}` },
  });
  await linkTag(fx.memexId, ms.tag.id, [(await seedSpec(fx.memexId)).id]);
  await startMilestone(ctx, fx.memexId, ms.handle);
  const section = await runWithMemexId(fx.memexId, async () =>
    addMilestoneSection(ctx, fx.memexId, ms.handle, { sectionType: "custom", title: "Who", content: "First." }),
  );
  const slugs = (await memexSlugsById(fx.memexId))!;
  return { ms, ctx, section, ref: `${slugs.namespace}/${slugs.memex}/milestones/${ms.handle}/sections/s-${section.seq}` };
}

const needRows = (fx: MilestoneFixtureMemex, milestoneId: string) =>
  runWithMemexId(fx.memexId, async () =>
    db
      .select()
      .from(milestoneEvents)
      .where(and(eq(milestoneEvents.milestoneId, milestoneId), eq(milestoneEvents.kind, "need_edited"))),
  );

beforeAll(async () => {
  a = await seedMilestoneMemex("s608needrlsa");
  b = await seedMilestoneMemex("s608needrlsb");
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-608 t-4 under memex_app", () => {
  it("an MCP section edit records need_edited in its own Memex, pending and reason read it, and another Memex is untouched", async () => {
    tagAc(AC(17));
    tagAc(AC(11));
    const own = await startedWithSection(a, "rls-need");
    const other = await startedWithSection(b, "rls-need");
    const otherBefore = (await needRows(b, other.ms.id)).length;

    // No tenant context in force: the MCP handler and the services set their own.
    expect(memexContext.getStore()?.memexId).toBeUndefined();
    const registry = (createMcpServer(a.actor.id) as unknown as { _registeredTools: Registry })._registeredTools;
    const r = await registry.section.handler({ verb: "update", ref: own.ref, content: "Second." }, {} as unknown);
    expect(r.isError, r.content.map((c) => c.text).join("\n")).toBeFalsy();

    const rows = await needRows(a, own.ms.id);
    const edit = rows.find((row) => row.channel === "mcp")!;
    expect(edit).toMatchObject({ memexId: a.memexId, actorUserId: a.actor.id, reason: null });
    expect(edit.toValue).toEqual({ sectionId: own.section.id, title: "Who", action: "edited" });

    const pending = (await readPendingReasons(a.memexId, [own.ms.id])).get(own.ms.id) ?? [];
    expect(pending.map((p) => p.eventId)).toEqual([edit.id]);

    await addScopeChangeReason(own.ctx, a.memexId, own.ms.handle, edit.id, "Narrowed the audience");
    expect((await readPendingReasons(a.memexId, [own.ms.id])).get(own.ms.id)).toEqual([]);

    // Another Memex's milestone: no row added, and its own pending set is its own.
    expect(await needRows(b, other.ms.id)).toHaveLength(otherBefore);
    expect(((await readPendingReasons(b.memexId, [other.ms.id])).get(other.ms.id) ?? []).every((p) => p.milestoneId === other.ms.id)).toBe(true);
    // A's milestone id asked of B's Memex is absent, not leaked.
    expect((await readPendingReasons(b.memexId, [own.ms.id])).has(own.ms.id)).toBe(false);
  });

  it("refuses an edit on a Done milestone under RLS, writing nothing", async () => {
    tagAc(AC(11));
    const own = await startedWithSection(a, "rls-done");
    // Fixture write: Mark done's conditions are spec-591's; only the stage matters here.
    const record = {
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
      owner: a.actor.name,
      assignees: [],
      targetDate: "2027-03-01",
      time: { elapsedDays: 1, activeDays: 1, reopenCount: 0 },
    } satisfies DoneRecord;
    await runWithMemexId(a.memexId, async () =>
      db.update(milestones).set({ stage: "done", doneAt: new Date(), doneRecord: record }).where(eq(milestones.documentId, own.ms.id)),
    );
    const before = (await needRows(a, own.ms.id)).length;
    await expect(
      runWithMemexId(a.memexId, async () => updateSection(a.memexId, own.section.id, "Late.", {}, own.ctx)),
    ).rejects.toMatchObject({ code: MILESTONE_DONE_CODE });
    const [row] = await runWithMemexId(a.memexId, async () => db.select().from(docSections).where(eq(docSections.id, own.section.id)));
    expect(row.content).toBe("First.");
    expect(await needRows(a, own.ms.id)).toHaveLength(before);
  });
});
