// spec-593 t-4 (ac-21) — the `spec update` hint's entry point under the RESTRICTED
// `memex_app` role.
//
// Runs ONLY under vitest.rls.config.ts, where the Drizzle singleton connects as the
// RLS-subject role production uses (std-36: ENABLE, never FORCE, so the owner suite
// bypasses RLS). The hint's read runs after the tag write has committed, outside its
// transaction, under its own runWithMemexId: this proves it sees its own Memex's pending
// change through the real MCP `spec` handler, and that another Memex's caller never sees
// a line about this one.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import type { RequestCtx } from "../services/mutate.js";
import { createMilestone, startMilestone } from "../services/milestones/index.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

const AC_21 = "mindset-prod/memex-building-itself/specs/spec-593/acs/ac-21";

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

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;

async function started(fx: MilestoneFixtureMemex, value: string, members: FixtureSpec[]) {
  const ctx: RequestCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  const ms = await createMilestone(ctx, fx.memexId, { title: value, ownerUserId: fx.actor.id, targetDate: "2027-03-01", tag: { kind: "new", value } });
  await linkTag(fx.memexId, ms.tag.id, members.map((s) => s.id));
  await startMilestone(ctx, fx.memexId, ms.handle);
  return ms;
}

beforeAll(async () => {
  a = await seedMilestoneMemex("s593t4hrlsa");
  b = await seedMilestoneMemex("s593t4hrlsb");
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-593 t-4 under memex_app", () => {
  it("the spec update hint reads its own Memex's pending change after the tag write commits", async () => {
    tagAc(AC_21);
    const slugsA = (await memexSlugsById(a.memexId))!;
    const leaver = await seedSpec(a.memexId);
    const ms = await started(a, `rls-hint-${Date.now().toString(36)}`, [leaver, await seedSpec(a.memexId)]);
    const r = await call(a.actor.id, "spec", {
      verb: "update",
      ref: `${slugsA.namespace}/${slugsA.memex}/specs/${leaver.handle}`,
      removeTags: [`${ms.tag.scope}::${ms.tag.value}`],
    });
    expect(r.isError, text(r)).toBeFalsy();
    expect(text(r)).toContain(`${leaver.handle} left ${ms.handle} after Start.`);
  });

  it("another Memex's untag carries no line about this one", async () => {
    tagAc(AC_21);
    const slugsB = (await memexSlugsById(b.memexId))!;
    const spec = await seedSpec(b.memexId);
    const r = await call(b.actor.id, "spec", {
      verb: "update",
      ref: `${slugsB.namespace}/${slugsB.memex}/specs/${spec.handle}`,
      tags: ["topic::rls"],
    });
    expect(r.isError, text(r)).toBeFalsy();
    expect(text(r)).not.toContain("after Start");
  });
});
