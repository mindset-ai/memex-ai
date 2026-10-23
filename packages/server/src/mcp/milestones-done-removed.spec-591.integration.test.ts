// spec-591 t-17 — MCP renders the Done record's `removed` bucket (dec-15), driven through
// createMcpServer's registered handlers: a planned Spec whose tag is removed after Start by
// a plain removal (the real tag service) shows in Sign off's Out of scope, in the Done
// record's sub-line and Descoped row of `get ms-N`, and in the `stage: 'done'` list's
// counts. No response carries a UUID (std-10).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import { updateDocStatus } from "../services/documents.js";
import { removeTagFromDoc } from "../services/tags.js";
import type { RequestCtx } from "../services/mutate.js";
import {
  addMilestoneAc,
  changeMilestoneStage,
  createMilestone,
  setMilestoneAcAcceptance,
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

const AC_35 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-35";
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

const call = (userId: string, tool: string, args: Record<string, unknown>): Promise<ToolResult> =>
  (createMcpServer(userId) as unknown as { _registeredTools: Registry })._registeredTools[tool].handler(args, {});

function expectOk(r: ToolResult): string {
  const t = r.content.map((c) => c.text).join("\n");
  expect(r.isError, t).toBeFalsy();
  expect(t).not.toMatch(UUID_RE);
  return t;
}

let fx: MilestoneFixtureMemex;
let ownerCtx: RequestCtx;
let memberCtx: RequestCtx;
let memexArg: string;

beforeAll(async () => {
  fx = await seedMilestoneMemex("s591t17");
  ownerCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  memberCtx = { actorUserId: fx.member.id, channel: "rest_ui" };
  const slugs = (await memexSlugsById(fx.memexId))!;
  memexArg = `${slugs.namespace}/${slugs.memex}`;
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

async function finish(spec: FixtureSpec) {
  await updateDocStatus(fx.memexId, spec.id, "verify", { ctx: ownerCtx });
  await updateDocStatus(fx.memexId, spec.id, "done", { ctx: ownerCtx });
}

describe("MCP renders a removed planned Spec (dec-15)", () => {
  it("in Sign off's Out of scope, then in the Done record and the Done list's counts", async () => {
    tagAc(AC_35);
    const kept = await seedSpec(fx.memexId, { status: "build" });
    const removed = await seedSpec(fx.memexId, { status: "build" });
    const ms = await createMilestone(ownerCtx, fx.memexId, {
      title: "Removed over MCP",
      ownerUserId: fx.actor.id,
      targetDate: "2031-03-01",
      tag: { kind: "new", value: "t17-mcp" },
    });
    await linkTag(fx.memexId, ms.tag.id, [kept.id, removed.id]);
    await addMilestoneAc(ownerCtx, fx.memexId, ms.handle, "Orders ship the same day");
    await startMilestone(ownerCtx, fx.memexId, ms.handle);
    await finish(kept);
    await changeMilestoneStage(ownerCtx, fx.memexId, ms.handle, "sign_off");
    await removeTagFromDoc(memberCtx, fx.memexId, removed.id, ms.tag.id, { reason: "Not this release" });
    const msRef = `${memexArg}/milestones/${ms.handle}`;

    const signOff = expectOk(await call(fx.actor.id, "get", { ref: msRef })).split("\n");
    const at = signOff.indexOf("Out of scope (1):");
    expect(at).toBeGreaterThan(-1);
    expect(signOff[at + 1]).toBe(`- ${removed.handle} · Removed: Not this release`);

    await setMilestoneAcAcceptance(ownerCtx, fx.memexId, ms.handle, 1, { kind: "accept" });
    await changeMilestoneStage(ownerCtx, fx.memexId, ms.handle, "done");

    const done = expectOk(await call(fx.actor.id, "get", { ref: msRef })).split("\n");
    expect(done).toContain("Original plan 2 · added 0 · delivered 1 · 0 won't do · 0 moved · 1 removed");
    const descoped = done.indexOf("Descoped:");
    expect(descoped).toBeGreaterThan(-1);
    expect(done[descoped + 1]).toBe(`- ${removed.handle} · Removed: Not this release`);

    const list = expectOk(await call(fx.actor.id, "list", { of: "milestones", memex: memexArg, stage: "done" }));
    const row = list.split("\n").find((l) => l.includes(`/milestones/${ms.handle} `))!;
    expect(row).toContain("· Planned 2 · delivered 1 · 0 won't do · 0 moved · 1 removed · owner: ");
  });
});
