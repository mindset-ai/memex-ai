// spec-598 t-5 (dec-5, dec-9; ac-10, ac-3, ac-25) — milestone reads and writes end with
// the stage's next step, driven through createMcpServer's registered handlers so the
// choke point (runToolWithSpecTraffic), the seat (composeGuidanceEnvelope) and the
// cadence store are the production ones:
//   - `get` on ms-N in Plan, In progress, Sign off and Done, and each of the eight write
//     verbs that leave a live milestone, carry the status line and that stage's block
//     after the footer delimiter; the block is repeated in full on a second call;
//   - `about-milestone` in full on a session's first milestone response, the pointer
//     after (spec-510's cadence), and in full on every response with no session;
//   - no milestone footer after `archive`, a refusal, `list(of: 'milestones')`, or a get
//     of another view (history, burnup, export, prompt: pages and prompts of their own);
//   - create_doc's footer is unchanged by the recordTargetDoc rename (dec-9);
//   - a forced failure in the milestone footer leaves the write's reply intact (std-53).
// The people's moves (Start, Sign off, Mark done, accepting an AC) are seeded through the
// service on the page's channel, as spec-591's suites do.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  ABOUT_MILESTONE_BLOCK,
  MILESTONE_NEXT_BLOCKS,
  milestoneCadencePointer,
  milestoneStageLabel,
  milestoneStatusLine,
  type MilestoneStage,
} from "@memex/shared";
import { db } from "../db/connection.js";
import { agentSessionClaims, mcpSessions } from "../db/schema.js";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import { FOOTER_DELIMITER } from "./footer-delimiter.js";
import { ENVELOPE_SEAT_ALLOWANCE_CHARS } from "./response-budget.js";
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

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-598/acs/ac-${n}`;
const SPEC_593_AC_6 = "mindset-prod/memex-building-itself/specs/spec-593/acs/ac-6";

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

async function call(userId: string, tool: string, args: Record<string, unknown>, sessionId?: string): Promise<ToolResult> {
  const registry = (createMcpServer(userId, undefined, sessionId) as unknown as { _registeredTools: Registry })
    ._registeredTools;
  return registry[tool].handler(args, {} as unknown);
}

const text = (r: ToolResult) => r.content.map((c) => c.text).join("\n");
/** What follows the footer delimiter; "" when the response carries no footer. */
const footerOf = (r: ToolResult) => text(r).split(FOOTER_DELIMITER)[1] ?? "";

function okFooter(r: ToolResult): string {
  expect(r.isError, text(r)).toBeFalsy();
  return footerOf(r);
}

/** The footer ends with this milestone's status line and its stage's block, and no other stage's. */
function expectStageFooter(footer: string, handle: string, stage: MilestoneStage): void {
  expect(footer).toContain(milestoneStatusLine(handle, milestoneStageLabel(stage)));
  expect(footer).toContain(MILESTONE_NEXT_BLOCKS[stage].text);
  for (const other of Object.keys(MILESTONE_NEXT_BLOCKS) as MilestoneStage[]) {
    if (other !== stage) expect(footer).not.toContain(MILESTONE_NEXT_BLOCKS[other].text);
  }
  expect(footer.length).toBeLessThanOrEqual(ENVELOPE_SEAT_ALLOWANCE_CHARS);
}

/** No milestone guidance at all after the delimiter. */
function expectNoMilestoneFooter(r: ToolResult): void {
  const footer = footerOf(r);
  expect(footer).not.toContain(ABOUT_MILESTONE_BLOCK.text);
  expect(footer).not.toContain(milestoneCadencePointer());
  for (const block of Object.values(MILESTONE_NEXT_BLOCKS)) expect(footer).not.toContain(block.text);
  expect(footer).not.toMatch(/ms-\d+ · /);
}

let fx: MilestoneFixtureMemex;
let memex: string;
let ownerEmail: string;
let pageCtx: RequestCtx;
const sessions: string[] = [];
let valueSeq = 0;

/** A real MCP session (mcp_tool_calls rows FK to mcp_sessions), worker-unique (std-37). */
async function newSession(): Promise<string> {
  const id = `s598g-${process.env.VITEST_POOL_ID ?? "0"}-${Date.now().toString(36)}-${sessions.length}`;
  await db.insert(mcpSessions).values({ sessionId: id, userId: fx.actor.id });
  sessions.push(id);
  return id;
}

const msRefOf = (handle: string) => `${memex}/milestones/${handle}`;
const specRefOf = (s: FixtureSpec) => `${memex}/specs/${s.handle}`;

interface Seeded {
  handle: string;
  ref: string;
  tagId: string;
  specs: FixtureSpec[];
}

/** A milestone in `stage`, with two member Specs and one AC, moved there as a person would. */
async function milestoneIn(stage: MilestoneStage): Promise<Seeded> {
  valueSeq += 1;
  const specs = [await seedSpec(fx.memexId), await seedSpec(fx.memexId)];
  const ms = await createMilestone(pageCtx, fx.memexId, {
    title: `Guidance ${stage} ${valueSeq}`,
    ownerUserId: fx.actor.id,
    targetDate: "2027-03-01",
    tag: { kind: "new", value: `s598g-${stage}-${valueSeq}` },
  });
  await linkTag(fx.memexId, ms.tag.id, specs.map((s) => s.id));
  await addMilestoneAc(pageCtx, fx.memexId, ms.handle, "Orders ship the same day");
  if (stage !== "plan") await startMilestone(pageCtx, fx.memexId, ms.handle);
  if (stage === "sign_off" || stage === "done") {
    for (const s of specs) {
      await updateDocStatus(fx.memexId, s.id, "verify", { ctx: pageCtx });
      await updateDocStatus(fx.memexId, s.id, "done", { ctx: pageCtx });
    }
    await changeMilestoneStage(pageCtx, fx.memexId, ms.handle, "sign_off");
  }
  if (stage === "done") {
    await setMilestoneAcAcceptance(pageCtx, fx.memexId, ms.handle, 1, { kind: "accept" });
    await changeMilestoneStage(pageCtx, fx.memexId, ms.handle, "done");
  }
  return { handle: ms.handle, ref: msRefOf(ms.handle), tagId: ms.tag.id, specs };
}

beforeAll(async () => {
  fx = await seedMilestoneMemex("s598g");
  const slugs = (await memexSlugsById(fx.memexId))!;
  memex = `${slugs.namespace}/${slugs.memex}`;
  const owner = await db.query.users.findFirst({ where: (u, { eq }) => eq(u.id, fx.actor.id) });
  ownerEmail = owner!.email!;
  pageCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
});

afterAll(async () => {
  // std-37: only the claim rows this file made.
  if (sessions.length > 0) await db.delete(agentSessionClaims).where(inArray(agentSessionClaims.sessionId, sessions));
  await cleanupMilestoneFixtures();
});

describe("get on ms-N ends with the stage's next step (ac-10, ac-3)", () => {
  it.each(["plan", "in_progress", "sign_off", "done"] as const)("in %s", async (stage) => {
    tagAc(AC(10));
    tagAc(AC(3));
    const ms = await milestoneIn(stage);
    const r = await call(fx.actor.id, "get", { ref: ms.ref });
    const footer = okFooter(r);
    expectStageFooter(footer, ms.handle, stage);
    // No session, so no cadence: the definition rides in full, before the status line.
    expect(footer.indexOf(ABOUT_MILESTONE_BLOCK.text)).toBeGreaterThanOrEqual(0);
    expect(footer.indexOf(ABOUT_MILESTONE_BLOCK.text)).toBeLessThan(footer.indexOf(`${ms.handle} · `));
    if (stage === "in_progress") {
      // spec-593 ac-6: the In progress step points to the verb that gives a reason.
      tagAc(SPEC_593_AC_6);
      expect(footer).toContain("milestone(verb: 'reason')");
    }
  });
});

describe("every write that leaves a live milestone ends with its stage's next step (ac-10, ac-3, ac-25)", () => {
  it("Plan: create, update, ac, order, rank, pause and unpause", async () => {
    tagAc(AC(10));
    tagAc(AC(3));
    tagAc(AC(25));
    const created = await call(fx.actor.id, "milestone", {
      verb: "create",
      memex,
      title: "Written over MCP",
      owner: ownerEmail,
      tag: { kind: "new", value: `s598g-mcp-${Date.now().toString(36)}` },
    });
    const handle = /milestones\/(ms-\d+)/.exec(text(created))![1]!;
    const ref = msRefOf(handle);
    expectStageFooter(okFooter(created), handle, "plan");

    const { findMilestone } = await import("../services/milestones/index.js");
    const tagId = (await findMilestone(fx.memexId, handle)).tag.id;
    const specs = [await seedSpec(fx.memexId), await seedSpec(fx.memexId)];
    await linkTag(fx.memexId, tagId, specs.map((s) => s.id));

    const writes: Array<Record<string, unknown>> = [
      { verb: "update", ref, title: "Written over MCP, renamed" },
      { verb: "ac", ref, statement: "A customer can check out without help" },
      { verb: "order", ref, specs: [...specs].reverse().map(specRefOf) },
      { verb: "rank", ref, top: true },
      { verb: "pause", ref, reason: "Waiting on the launch date" },
      { verb: "unpause", ref, reason: "Launch date set" },
    ];
    for (const args of writes) {
      expectStageFooter(okFooter(await call(fx.actor.id, "milestone", args)), handle, "plan");
    }
  });

  it("In progress: update and reason", async () => {
    tagAc(AC(10));
    tagAc(AC(3));
    const ms = await milestoneIn("in_progress");
    expectStageFooter(
      okFooter(await call(fx.actor.id, "milestone", { verb: "update", ref: ms.ref, title: "Renamed in flight" })),
      ms.handle,
      "in_progress",
    );
    // A Spec leaving after Start, with no reason given: the one change `reason` answers.
    await removeTagFromDoc(pageCtx, fx.memexId, ms.specs[0]!.id, ms.tagId);
    const r = await call(fx.actor.id, "milestone", {
      verb: "reason",
      ref: ms.ref,
      spec: ms.specs[0]!.handle,
      reason: "Moved to next quarter",
    });
    expect(text(r)).toContain("reason given");
    expectStageFooter(okFooter(r), ms.handle, "in_progress");
  });

  it("Sign off: ac with evidence on a milestone AC ref", async () => {
    tagAc(AC(10));
    tagAc(AC(3));
    const ms = await milestoneIn("sign_off");
    const r = await call(fx.actor.id, "milestone", {
      verb: "ac",
      ref: `${ms.ref}/acs/ac-1`,
      evidence: "Checked on the staging build: https://example.com/run/1",
    });
    expect(text(r)).toContain("evidence note added");
    expectStageFooter(okFooter(r), ms.handle, "sign_off");
  });

  it("Done: unpause (never refused) ends with Done's step; a refused write carries none", async () => {
    tagAc(AC(10));
    tagAc(AC(3));
    const ms = await milestoneIn("done");
    expectStageFooter(
      okFooter(await call(fx.actor.id, "milestone", { verb: "unpause", ref: ms.ref, reason: "Not paused" })),
      ms.handle,
      "done",
    );
    const refused = await call(fx.actor.id, "milestone", { verb: "ac", ref: ms.ref, statement: "Too late" });
    expect(refused.isError, text(refused)).toBe(true);
    expectNoMilestoneFooter(refused);
  });
});

describe("about-milestone is cadenced; the stage block never is (ac-10)", () => {
  it("in full on a session's first milestone response, the pointer after; the stage block in full both times", async () => {
    tagAc(AC(10));
    const ms = await milestoneIn("plan");
    const session = await newSession();
    const first = okFooter(await call(fx.actor.id, "get", { ref: ms.ref }, session));
    expect(first).toContain(ABOUT_MILESTONE_BLOCK.text);
    expect(first).not.toContain(milestoneCadencePointer());
    expectStageFooter(first, ms.handle, "plan");

    const second = okFooter(
      await call(fx.actor.id, "milestone", { verb: "update", ref: ms.ref, title: "Second call" }, session),
    );
    expect(second).not.toContain(ABOUT_MILESTONE_BLOCK.text);
    expect(second).toContain(milestoneCadencePointer());
    expectStageFooter(second, ms.handle, "plan");

    // A new session is shown the definition again.
    const other = okFooter(await call(fx.actor.id, "get", { ref: ms.ref }, await newSession()));
    expect(other).toContain(ABOUT_MILESTONE_BLOCK.text);
  });
});

describe("no milestone footer where none belongs (ac-10, ac-3)", () => {
  it("after archive, a refusal, list(of: 'milestones') and the non-content views", async () => {
    tagAc(AC(10));
    tagAc(AC(3));
    const ms = await milestoneIn("plan");
    const refused = await call(fx.actor.id, "milestone", { verb: "update", ref: ms.ref, stage: "done" });
    expect(refused.isError, text(refused)).toBe(true);
    expectNoMilestoneFooter(refused);

    const listed = await call(fx.actor.id, "list", { of: "milestones", memex });
    expect(listed.isError, text(listed)).toBeFalsy();
    expect(text(listed)).toContain(ms.handle);
    expectNoMilestoneFooter(listed);

    // The other views are pages or prompts of their own, not the milestone's read.
    const started = await milestoneIn("in_progress");
    for (const view of ["history", "burnup", "export"]) {
      const r = await call(fx.actor.id, "get", { ref: started.ref, view });
      expect(r.isError, `${view}: ${text(r)}`).toBeFalsy();
      expectNoMilestoneFooter(r);
    }
    const prompt = await call(fx.actor.id, "get", { ref: ms.ref, view: "prompt" });
    expect(prompt.isError, text(prompt)).toBeFalsy();
    expectNoMilestoneFooter(prompt);

    const archived = await call(fx.actor.id, "milestone", { verb: "archive", ref: ms.ref, reason: "Folded into another" });
    expect(text(archived)).toContain("archived");
    expect(text(archived)).not.toContain(FOOTER_DELIMITER);
  });
});

describe("recordTargetDoc (dec-9, ac-25)", () => {
  it("create_doc's footer is unchanged: the Spec's first-step guidance, no milestone lines", async () => {
    tagAc(AC(25));
    // A Memex of its own: create_doc allocates the next real handle, which the fixtures'
    // own handle counter knows nothing about.
    const own = await seedMilestoneMemex("s598gdoc");
    const slugs = (await memexSlugsById(own.memexId))!;
    const r = await call(own.actor.id, "create_doc", {
      memex: `${slugs.namespace}/${slugs.memex}`,
      title: "A Spec made over MCP",
      purpose: "Probe.",
    });
    const footer = okFooter(r);
    expect(footer).toContain("You have just taken the first step");
    expectNoMilestoneFooter(r);
  });

  it("a failure composing the milestone footer leaves the write's success reply intact, and is logged", async () => {
    tagAc(AC(25));
    const ms = await milestoneIn("plan");
    const blocks = MILESTONE_NEXT_BLOCKS as Record<MilestoneStage, unknown>;
    const original = Object.getOwnPropertyDescriptor(blocks, "plan")!;
    const forced = new Error("forced: the milestone footer cannot be composed");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    Object.defineProperty(blocks, "plan", {
      configurable: true,
      get() {
        throw forced;
      },
    });
    let r: ToolResult;
    let logged: unknown[][] = [];
    try {
      r = await call(fx.actor.id, "milestone", { verb: "update", ref: ms.ref, title: "Renamed despite the footer" });
    } finally {
      // std-37 cl-5: restore what the test replaced.
      Object.defineProperty(blocks, "plan", original);
      logged = [...errors.mock.calls];
      errors.mockRestore();
    }
    expect(r.isError, text(r)).toBeFalsy();
    expect(text(r)).toContain(`ref: ${ms.ref} updated: title.`);
    expectNoMilestoneFooter(r);
    // The original error OBJECT is logged, naming the step [per std-53, std-14].
    expect(logged.some((c) => String(c[0]).includes("milestone footer") && c.includes(forced))).toBe(true);
  });
});
