// spec-603 t-1 (spec-590 issue-12, std-55 cl-12): the in-app agent has no `milestone`
// tool, so the spec-598 milestone footer — whose next-step blocks name milestone(...)
// verbs — must not reach it. A `get` of a milestone through the in-app path
// (executeServerTool, channel in_app_agent) carries the content and no milestone
// next-step guidance; the same read over MCP keeps it (pinned in
// mcp/milestone-guidance.spec-598.integration.test.ts).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { ABOUT_MILESTONE_BLOCK, MILESTONE_NEXT_BLOCKS, milestoneCadencePointer } from "@memex/shared";
import { executeServerTool } from "./tools.js";
import { memexSlugsById } from "../mcp/refs.js";
import { createMilestone } from "../services/milestones/index.js";
import type { RequestCtx } from "../services/mutate.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

const AC_1 = "mindset-prod/memex-building-itself/specs/spec-603/acs/ac-1";

let fx: MilestoneFixtureMemex;
let msRef: string;
let msTitle: string;

beforeAll(async () => {
  fx = await seedMilestoneMemex("s603foot");
  const ctx: RequestCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  msTitle = "In-app footer";
  const ms = await createMilestone(ctx, fx.memexId, {
    title: msTitle,
    ownerUserId: fx.actor.id,
    tag: { kind: "new", value: "in-app-footer-603" },
  });
  const slugs = await memexSlugsById(fx.memexId);
  msRef = `${slugs!.namespace}/${slugs!.memex}/milestones/${ms.handle}`;
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("no milestone next-step guidance on the in-app agent (spec-603 t-1)", () => {
  it("a get of a milestone returns its content without the milestone footer", async () => {
    tagAc(AC_1);
    const out = String(await executeServerTool(fx.memexId, "get", { ref: msRef }, fx.actor.id));
    expect(out).toContain(msTitle);
    expect(out).not.toContain(ABOUT_MILESTONE_BLOCK.text);
    expect(out).not.toContain(milestoneCadencePointer());
    for (const block of Object.values(MILESTONE_NEXT_BLOCKS)) expect(out).not.toContain(block.text);
  });
});
