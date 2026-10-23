// spec-591 t-15 — the milestone sign-off smoke's steps, run in-process against a local
// database (std-17's live run is the deploy tail's; this is the offline proof that its
// steps and shapes match what the deployed code renders).
//
// It replays milestones.spec-591.smoke.test.ts call for call through createMcpServer's
// registered handlers (the production resolver, tool seam and rendering): the Done list,
// then the default list → get → `milestone ac` with covers on a smoke milestone seeded the
// way the operator seeds it. It runs the covers step twice, because the second run is the
// smoke's steady state ("unchanged"). The pure helpers it feeds (milestone-smoke-steps.ts)
// are also checked to say what is wrong with a bad reply, so the smoke can go red.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import { updateDocStatus } from "../services/documents.js";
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
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";
import {
  SMOKE_MILESTONE_TITLE,
  coversReplyProblems,
  doneListProblems,
  findMilestoneRef,
  firstAcRef,
  firstMemberSpecRef,
} from "../__smoke__/milestone-smoke-steps.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;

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
  const t = r.content.map((c) => c.text).join("\n");
  expect(r.isError, t).toBeFalsy();
  return t;
}

beforeAll(async () => {
  fx = await seedMilestoneMemex("mssmoke591");
  const slugs = await memexSlugsById(fx.memexId);
  memexArg = `${slugs!.namespace}/${slugs!.memex}`;
  const ctx: RequestCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };

  // The operator's one-time seed: a milestone with one AC and one member Spec, left in Plan.
  const spec = await seedSpec(fx.memexId, { status: "build" });
  const seeded = await createMilestone(ctx, fx.memexId, {
    title: SMOKE_MILESTONE_TITLE,
    ownerUserId: fx.actor.id,
    tag: { kind: "new", value: "smoke-591" },
  });
  await linkTag(fx.memexId, seeded.tag.id, [spec.id]);
  await addMilestoneAc(ctx, fx.memexId, seeded.handle, "The smoke can set a covering Spec");

  // A Done milestone beside it, so the Done list has a line to check and the default list
  // has one to leave out.
  const doneSpec = await seedSpec(fx.memexId, { status: "build" });
  const done = await createMilestone(ctx, fx.memexId, {
    title: "Finished alongside the smoke",
    ownerUserId: fx.actor.id,
    targetDate: "2031-03-01",
    tag: { kind: "new", value: "smoke-591-done" },
  });
  await linkTag(fx.memexId, done.tag.id, [doneSpec.id]);
  await addMilestoneAc(ctx, fx.memexId, done.handle, "It shipped");
  await startMilestone(ctx, fx.memexId, done.handle);
  await updateDocStatus(fx.memexId, doneSpec.id, "verify", { ctx });
  await updateDocStatus(fx.memexId, doneSpec.id, "done", { ctx });
  await changeMilestoneStage(ctx, fx.memexId, done.handle, "sign_off");
  await setMilestoneAcAcceptance(ctx, fx.memexId, done.handle, 1, { kind: "accept" });
  await changeMilestoneStage(ctx, fx.memexId, done.handle, "done");
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-591 milestone smoke steps, against the real MCP rendering", () => {
  it("the Done list read: heading, Done milestones only", async () => {
    tagAc(AC(25));
    const text = await mcpText("list", { of: "milestones", memex: memexArg, stage: "done" });
    expect(text).toContain('"Finished alongside the smoke"');
    expect(doneListProblems(text)).toEqual([]);
  });

  it("covers on the seeded smoke milestone: set on the first run, unchanged on the next", async () => {
    tagAc(AC(16));
    const list = await mcpText("list", { of: "milestones", memex: memexArg });
    const msRef = findMilestoneRef(list, SMOKE_MILESTONE_TITLE);
    expect(msRef).toMatch(new RegExp(`^${memexArg}/milestones/ms-\\d+$`));
    // The Done milestone is not in the default list, so the smoke can never pick it.
    expect(findMilestoneRef(list, "Finished alongside the smoke")).toBeNull();

    const detail = await mcpText("get", { ref: msRef });
    const acRef = firstAcRef(detail, msRef!);
    const specRef = firstMemberSpecRef(detail);
    expect(acRef).toBe(`${msRef}/acs/ac-1`);
    expect(specRef).toMatch(new RegExp(`^${memexArg}/specs/spec-\\d+$`));

    const first = await mcpText("milestone", { verb: "ac", ref: acRef, covers: [specRef] });
    expect(first.split("\n")[0]).toContain("covering Specs set (1)");
    expect(coversReplyProblems(first, acRef!, specRef!)).toEqual([]);

    const again = await mcpText("milestone", { verb: "ac", ref: acRef, covers: [specRef] });
    expect(again.split("\n")[0]).toContain("covering Specs unchanged (1)");
    expect(coversReplyProblems(again, acRef!, specRef!)).toEqual([]);
  });
});

// The red side: each helper names what is wrong with a reply that does not hold.
describe("spec-591 milestone smoke steps say what is wrong", () => {
  const ms = "zzz-smoke/main/milestones/ms-3";
  const ac = `${ms}/acs/ac-1`;
  const spec = "zzz-smoke/main/specs/spec-9";

  it("the Done list: a wrong heading, or a milestone that is not Done", () => {
    expect(doneListProblems("Milestones (1), in priority order:")).toHaveLength(1);
    const leaked = [
      "Done milestones (1), newest first:",
      `1. ref: ${ms} "Checkout" · In progress · Specs 1/2 done · Target 1 Mar · On track · owner: Smoke Owner`,
    ].join("\n");
    expect(doneListProblems(leaked)).toEqual([expect.stringContaining("not Done")]);
    expect(doneListProblems("No Done milestones in this Memex.")).toEqual([]);
  });

  it("finding the smoke milestone: by exact title only", () => {
    const list = `Milestones (1), in priority order:\n1. ref: ${ms} "${SMOKE_MILESTONE_TITLE} copy" · Plan · Specs 0/1 done`;
    expect(findMilestoneRef(list, SMOKE_MILESTONE_TITLE)).toBeNull();
  });

  it("get: no AC or no member Spec reads as null", () => {
    const empty = [`ref: ${ms}`, "Specs in order of work (0):", "Milestone ACs (0); accepting or withdrawing one: …"].join("\n");
    expect(firstAcRef(empty, ms)).toBeNull();
    expect(firstMemberSpecRef(empty)).toBeNull();
  });

  it("the covers reply: a refusal-shaped line, or a set without the Spec", () => {
    expect(coversReplyProblems(`ref: ${ac} covering Specs set (2): +spec-9, +spec-4`, ac, spec)).toHaveLength(2);
    expect(coversReplyProblems(`ref: ${ac} covering Specs set (1): +spec-4\n- ref: zzz-smoke/main/specs/spec-4 "x"`, ac, spec)).toEqual([
      `the resulting set does not list ${spec}`,
    ]);
  });
});
