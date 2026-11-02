// spec-608 t-5 (dec-1, dec-4; ac-14, ac-6) — the MCP surface t-5 adds, under the
// RESTRICTED `memex_app` role.
//
// Runs ONLY under vitest.rls.config.ts, where the Drizzle singleton connects as the
// RLS-subject role production uses (std-36: ENABLE, never FORCE, so the owner suite
// bypasses RLS). An MCP call holds no tenant context of its own, so it proves:
//   - milestone(verb: 'remove-ac') in Plan writes the removal under the Memex's own
//     context, and another Memex's milestone with the same handle is untouched;
//   - get on a milestone whose pending need edit is on a DELETED section reads that
//     section's seq (the one extra read the block makes) under RLS, so the line carries its
//     ref; and milestone(verb: 'reason', section) resolves that ref and clears the item.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, runWithMemexId } from "../db/connection.js";
import { milestoneAcs } from "../db/schema.js";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import type { RequestCtx } from "../services/mutate.js";
import { deleteSection, updateSection } from "../services/sections.js";
import {
  addMilestoneAc,
  addMilestoneSection,
  createMilestone,
  getMilestone,
  startMilestone,
} from "../services/milestones/index.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-608/acs/ac-${n}`;

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

const text = (r: ToolResult) => r.content.map((c) => c.text).join("\n");

async function mcpOk(userId: string, tool: string, args: Record<string, unknown>): Promise<string> {
  const registry = (createMcpServer(userId) as unknown as { _registeredTools: Registry })._registeredTools;
  const r = await registry[tool].handler(args, {} as unknown);
  expect(r.isError, text(r)).toBeFalsy();
  return text(r);
}

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;

/** A milestone of `fx` with one member Spec and one AC, in Plan unless started. */
async function milestoneOf(fx: MilestoneFixtureMemex, label: string, start: boolean) {
  const ctx: RequestCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  const ms = await createMilestone(ctx, fx.memexId, {
    title: label,
    ownerUserId: fx.actor.id,
    targetDate: "2027-03-01",
    tag: { kind: "new", value: `${label}-${Date.now().toString(36)}` },
  });
  await linkTag(fx.memexId, ms.tag.id, [(await seedSpec(fx.memexId)).id]);
  const ac = await addMilestoneAc(ctx, fx.memexId, ms.handle, "Customers can pay by card");
  if (start) await startMilestone(ctx, fx.memexId, ms.handle);
  const slugs = (await memexSlugsById(fx.memexId))!;
  return { ms, ctx, ac, ref: `${slugs.namespace}/${slugs.memex}/milestones/${ms.handle}` };
}

const acStatus = async (fx: MilestoneFixtureMemex, milestoneId: string) =>
  (
    await runWithMemexId(fx.memexId, async () =>
      db
        .select({ status: milestoneAcs.status })
        .from(milestoneAcs)
        .where(and(eq(milestoneAcs.milestoneId, milestoneId), eq(milestoneAcs.seq, 1))),
    )
  )[0]?.status;

beforeAll(async () => {
  a = await seedMilestoneMemex("s608t5rlsa");
  b = await seedMilestoneMemex("s608t5rlsb");
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-608 t-5 under memex_app", () => {
  it("remove-ac in Plan removes the AC in its own Memex; another Memex's milestone is untouched", async () => {
    tagAc(AC(14));
    const own = await milestoneOf(a, "rls-remove", false);
    const other = await milestoneOf(b, "rls-remove", false);
    const t = await mcpOk(a.actor.id, "milestone", { verb: "remove-ac", ref: `${own.ref}/acs/ac-${own.ac.seq}` });
    expect(t).toContain("removed");
    expect(await acStatus(a, own.ms.id)).toBe("removed");
    expect(await acStatus(b, other.ms.id)).toBe("active");
  });

  it("a deleted section's pending edit shows its ref on get, and reason by that ref clears it", async () => {
    tagAc(AC(6));
    const own = await milestoneOf(a, "rls-need-reason", true);
    const section = await runWithMemexId(a.memexId, async () =>
      addMilestoneSection(own.ctx, a.memexId, own.ms.handle, { sectionType: "custom", title: "Who", content: "First." }),
    );
    // The page's per-section writes run inside the Memex's tenant context, as the routes do.
    await runWithMemexId(a.memexId, () => updateSection(a.memexId, section.id, "Second.", {}, own.ctx));
    await runWithMemexId(a.memexId, () => deleteSection(a.memexId, section.id, own.ctx));
    const sectionRef = `${own.ref}/sections/s-${section.seq}`;
    const got = await mcpOk(a.actor.id, "get", { ref: own.ref });
    expect(got).toContain(`ref: ${sectionRef}`);
    await mcpOk(a.member.id, "milestone", { verb: "reason", ref: own.ref, section: sectionRef, reason: "Dropped on purpose" });
    const detail = await runWithMemexId(a.memexId, () => getMilestone(a.memexId, own.ms.id));
    expect(detail!.pendingReasons).toEqual([]);
  });
});
