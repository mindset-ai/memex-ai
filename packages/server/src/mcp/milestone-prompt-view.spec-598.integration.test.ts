// spec-598 t-7 (dec-4) — get(view: 'prompt') on a milestone ref, driven through
// createMcpServer's registered handlers so the production resolver (and its switched-off
// not-found), the Org-additions getter and the MCP error rendering are the ones in play:
//   - in Plan it returns the milestone page's "Copy prompt: find and draft the Specs" prompt: the
//     `plan-milestone-specs` node through toButtonPrompt with the page's context
//     (AgentHandoffBox: { milestoneRef, tag, memex }) and the Org's additions for that
//     button, byte for byte (std-23) — ac-15, ac-4;
//   - in In progress, Sign off and Done, where the page offers no prompt, the Scaffold's
//     line naming the stage and its next step, returned and never thrown — ac-15, ac-4;
//   - in a switched-off Memex, the identical not-found an absent ref gets — ac-15.
// The tool-count and manifest summary-length guards are in packages/shared
// (tool-ceiling.spec-511, tool-manifest.spec-589). Each test seeds its own milestone (std-37).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  BASE_SCAFFOLD,
  MILESTONE_NEXT_STEP_PROSE,
  MILESTONE_PROMPT_PROSE,
  milestoneStageLabel,
  toButtonPrompt,
  type MilestoneStage,
} from "@memex/shared";
import { db } from "../db/connection.js";
import { memexes } from "../db/schema.js";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import { splitToolResult } from "./footer-delimiter.js";
import { updateDocStatus } from "../services/documents.js";
import { createOrgScaffoldAddition, deleteOrgScaffoldAddition } from "../services/scaffold-additions.js";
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

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-598/acs/ac-${n}`;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const BUTTON_ID = "plan-milestone-specs";
const ORG_TEXT = "Org addition: name the squad that owns each drafted Spec.";

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

const call = (userId: string, tool: string, args: Record<string, unknown>): Promise<ToolResult> =>
  (createMcpServer(userId) as unknown as { _registeredTools: Registry })._registeredTools[tool].handler(args, {});

const text = (r: ToolResult) => r.content.map((c) => c.text).join("\n");

/** The tool's own output: what precedes the platform footer, if one is attached. */
function body(r: ToolResult): string {
  const t = text(r);
  expect(r.isError, t).toBeFalsy();
  expect(t).not.toMatch(UUID_RE);
  return splitToolResult(t).body.replace(/\s+$/, "");
}

let fx: MilestoneFixtureMemex;
let off: MilestoneFixtureMemex;
let slugs: { namespace: string; memex: string };
let offSlugs: { namespace: string; memex: string };
let orgAddition: Awaited<ReturnType<typeof createOrgScaffoldAddition>>;
const memexOf = (s: { namespace: string; memex: string }) => `${s.namespace}/${s.memex}`;

let valueSeq = 0;

/** A milestone made through the service (a person, on the page), one Spec tagged, one AC. */
async function newMilestone(label: string, f = fx) {
  valueSeq += 1;
  const tagValue = `t7-prompt-${label}-${valueSeq}`;
  const c: RequestCtx = { actorUserId: f.actor.id, channel: "rest_ui" };
  const spec = await seedSpec(f.memexId, { status: "build" });
  const made = await createMilestone(c, f.memexId, {
    title: `Prompt view ${label} ${valueSeq}`,
    ownerUserId: f.actor.id,
    targetDate: "2031-03-01",
    tag: { kind: "new", value: tagValue },
  });
  await linkTag(f.memexId, made.tag.id, [spec.id]);
  await addMilestoneAc(c, f.memexId, made.handle, "Orders ship the same day");
  return { handle: made.handle, tag: `milestone::${tagValue}`, spec, c };
}

/** A milestone moved by a person to `stage`, the way spec-591's suites seed it. */
async function milestoneIn(stage: Exclude<MilestoneStage, "plan">) {
  const ms = await newMilestone(stage);
  await startMilestone(ms.c, fx.memexId, ms.handle);
  if (stage === "in_progress") return ms;
  await updateDocStatus(fx.memexId, ms.spec.id, "verify", { ctx: ms.c });
  await updateDocStatus(fx.memexId, ms.spec.id, "done", { ctx: ms.c });
  await changeMilestoneStage(ms.c, fx.memexId, ms.handle, "sign_off");
  if (stage === "sign_off") return ms;
  await setMilestoneAcAcceptance(ms.c, fx.memexId, ms.handle, 1, { kind: "accept" });
  await changeMilestoneStage(ms.c, fx.memexId, ms.handle, "done");
  return ms;
}

beforeAll(async () => {
  fx = await seedMilestoneMemex("s598t7");
  off = await seedMilestoneMemex("s598t7off");
  slugs = (await memexSlugsById(fx.memexId))!;
  offSlugs = (await memexSlugsById(off.memexId))!;
  // An Org addition on the page's button: the page appends it to the copied prompt
  // (AgentHandoffBox threads useOrgScaffoldBlocks), so the view must too.
  orgAddition = await createOrgScaffoldAddition({
    orgId: fx.orgId,
    authorId: fx.actor.id,
    target: { button: BUTTON_ID },
    text: ORG_TEXT,
    rationale: "spec-598 t-7 test: an Org's own step for planning milestone Specs.",
  });
});

afterAll(async () => {
  if (orgAddition) await deleteOrgScaffoldAddition(orgAddition.id).catch(() => {});
  await cleanupMilestoneFixtures();
});

describe("get(view: 'prompt') on a milestone in Plan (ac-15, ac-4)", () => {
  it("returns the page's planning prompt with its context and the Org addition, byte for byte", async () => {
    tagAc(AC(15));
    tagAc(AC(4));
    const ms = await newMilestone("plan");
    const msRef = `${memexOf(slugs)}/milestones/${ms.handle}`;
    const out = body(await call(fx.actor.id, "get", { ref: msRef, view: "prompt" }));

    // The page's context, in AgentHandoffBox's formats: milestoneCanonicalRef,
    // milestoneTagText (`scope::value`) and memexRef.
    const context = { milestoneRef: msRef, tag: ms.tag, memex: memexOf(slugs) };
    const expected = toButtonPrompt({ dataset: BASE_SCAFFOLD, buttonId: BUTTON_ID, context, orgBlocks: [orgAddition] });
    expect(expected).not.toBeNull();
    expect(out).toBe(expected);
    expect(out).toContain(ORG_TEXT);
    expect(out).toContain(`Milestone: ${msRef}`);
    expect(out).toContain(`Its tag: ${ms.tag}`);
    expect(out).not.toMatch(/\{(milestoneRef|tag|memex)\}/);
  });
});

describe("get(view: 'prompt') on a milestone outside Plan (ac-15, ac-4)", () => {
  it.each(["in_progress", "sign_off", "done"] as const)(
    "in %s it returns the stage and its next step, never an error",
    async (stage) => {
      tagAc(AC(15));
      tagAc(AC(4));
      const ms = await milestoneIn(stage);
      const msRef = `${memexOf(slugs)}/milestones/${ms.handle}`;
      const out = body(await call(fx.actor.id, "get", { ref: msRef, view: "prompt" }));
      expect(out).toBe(
        MILESTONE_PROMPT_PROSE.notInPlan(ms.handle, milestoneStageLabel(stage), MILESTONE_NEXT_STEP_PROSE[stage]),
      );
      expect(out).not.toContain(ORG_TEXT);
    },
  );
});

describe("get(view: 'prompt') on a milestone in a switched-off Memex (ac-15)", () => {
  it("returns the identical not-found an absent ref gets", async () => {
    tagAc(AC(15));
    const ms = await newMilestone("off", off);
    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, off.memexId));
    const hiddenRef = `${memexOf(offSlugs)}/milestones/${ms.handle}`;
    const absentRef = `${memexOf(offSlugs)}/milestones/ms-9999`;
    const hidden = await call(off.actor.id, "get", { ref: hiddenRef, view: "prompt" });
    const absent = await call(off.actor.id, "get", { ref: absentRef, view: "prompt" });
    expect(hidden.isError).toBe(true);
    expect(absent.isError).toBe(true);
    expect(text(hidden).replaceAll(ms.handle, "ms-X")).toBe(text(absent).replaceAll("ms-9999", "ms-X"));
    expect(text(hidden)).not.toContain("Plan the Specs");
  });
});
