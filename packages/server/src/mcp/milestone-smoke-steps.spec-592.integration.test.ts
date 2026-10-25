// spec-592 t-12 — the milestone pause and burn-up smoke's fixture and steps, run in-process
// against a local database (std-17's live run is the deploy tail's, after merge + deploy;
// this is the offline proof that the seed provisions what the smoke needs and that its
// steps and shapes match what the deployed code renders).
//
// The started fixture is provisioned by the seed itself (db/seed-smoke-milestones.ts), run
// twice, so idempotency is checked too. Then the smoke's calls
// (__smoke__/milestones.spec-592.smoke.test.ts) are replayed call for call through
// createMcpServer's registered handlers: the probe, `milestone pause` (a reason, no
// `specs`) → the read leads with the pause, `milestone unpause` → the read starts with
// `ref:` again, then get({ view: 'burnup' }) → its header. Twice, because the smoke runs on
// every deploy and must leave the fixture as it found it: unpaused, its Spec untouched. A
// run cut short while paused is put right by the next seed. The pure helpers
// (milestone-smoke-steps.ts) are also checked to say what is wrong with a bad reply.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documentTags, documents, milestones } from "../db/schema.js";
import { seedSmokeMilestones } from "../db/seed-smoke-milestones.js";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";
import {
  SMOKE_PAUSE_REASON,
  SMOKE_STARTED_MILESTONE_TITLE,
  burnupHeaderProblems,
  findMilestoneRef,
  pauseReplyProblems,
  pausedReadProblems,
  unpauseReplyProblems,
  unpausedReadProblems,
} from "../__smoke__/milestone-smoke-steps.js";

const AC28 = "mindset-prod/memex-building-itself/specs/spec-592/acs/ac-28";
const MEMBER_TITLE = "Smoke started milestone member (spec-592)";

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

/** The started fixture's milestone row and its one member Spec, as the database holds them. */
async function startedFixture() {
  const [m] = await db
    .select({ id: documents.id, pausedAt: documents.pausedAt, stage: milestones.stage, tagId: milestones.tagId })
    .from(documents)
    .innerJoin(milestones, eq(milestones.documentId, documents.id))
    .where(and(eq(documents.memexId, fx.memexId), eq(documents.title, SMOKE_STARTED_MILESTONE_TITLE)));
  const [spec] = await db
    .select({ id: documents.id, status: documents.status, pausedAt: documents.pausedAt, version: documents.version })
    .from(documents)
    .where(and(eq(documents.memexId, fx.memexId), eq(documents.title, MEMBER_TITLE)));
  const [tagged] = await db
    .select({ docId: documentTags.docId })
    .from(documentTags)
    .where(and(eq(documentTags.docId, spec.id), eq(documentTags.tagId, m.tagId)));
  return { milestone: m, spec, member: Boolean(tagged) };
}

/** The started milestone's ref, from the default list, as the smoke's probe finds it. */
async function startedRef(): Promise<string> {
  const list = await mcpText("list", { of: "milestones", memex: memexArg });
  const ref = findMilestoneRef(list, SMOKE_STARTED_MILESTONE_TITLE);
  expect(ref).toMatch(new RegExp(`^${memexArg}/milestones/ms-\\d+$`));
  return ref!;
}

/** The smoke's pause → read → unpause → read → burn-up sequence, call for call. */
async function runSmokeSteps(msRef: string): Promise<void> {
  const paused = await mcpText("milestone", { verb: "pause", ref: msRef, reason: SMOKE_PAUSE_REASON });
  expect(pauseReplyProblems(paused, msRef)).toEqual([]);
  expect(pausedReadProblems(await mcpText("get", { ref: msRef }), msRef, SMOKE_PAUSE_REASON)).toEqual([]);

  const unpaused = await mcpText("milestone", { verb: "unpause", ref: msRef, reason: SMOKE_PAUSE_REASON });
  expect(unpauseReplyProblems(unpaused, msRef)).toEqual([]);
  expect(unpausedReadProblems(await mcpText("get", { ref: msRef }), msRef)).toEqual([]);

  const burnup = await mcpText("get", { ref: msRef, view: "burnup" });
  expect(burnupHeaderProblems(burnup, msRef)).toEqual([]);
}

beforeAll(async () => {
  fx = await seedMilestoneMemex("mssmoke592");
  const slugs = await memexSlugsById(fx.memexId);
  memexArg = `${slugs!.namespace}/${slugs!.memex}`;
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-592 smoke started milestone fixture (seed-smoke)", () => {
  it("provisions the started milestone, In progress and unpaused with one member Spec, and a re-run adds nothing", async () => {
    tagAc(AC28);
    const first = await seedSmokeMilestones(fx.memexId, fx.actor.id);
    const before = await startedFixture();
    const again = await seedSmokeMilestones(fx.memexId, fx.actor.id);
    expect(again).toEqual(first);
    expect(await startedFixture()).toEqual(before);
    expect(before.milestone.stage).toBe("in_progress");
    expect(before.milestone.pausedAt).toBeNull();
    expect(before.member).toBe(true);
  });
});

describe("spec-592 milestone pause and burn-up smoke steps, against the real MCP rendering", () => {
  it("pause leads the read, unpause drops it, the burn-up has its header: the fixture left as found, twice", async () => {
    tagAc(AC28);
    const msRef = await startedRef();
    const before = await startedFixture();

    await runSmokeSteps(msRef);
    await runSmokeSteps(msRef);

    // As found: unpaused, still In progress; its Spec not paused, not moved, not rewritten.
    expect(await startedFixture()).toEqual(before);
  });

  it("a run cut short while paused: the next one still passes, and the next seed ends the pause", async () => {
    tagAc(AC28);
    const msRef = await startedRef();
    await mcpText("milestone", { verb: "pause", ref: msRef, reason: SMOKE_PAUSE_REASON });

    // A smoke run that starts on a paused milestone re-pauses (keeping its start) and goes on.
    await runSmokeSteps(msRef);
    expect((await startedFixture()).milestone.pausedAt).toBeNull();

    await mcpText("milestone", { verb: "pause", ref: msRef, reason: SMOKE_PAUSE_REASON });
    await seedSmokeMilestones(fx.memexId, fx.actor.id);
    const after = await startedFixture();
    expect(after.milestone.pausedAt).toBeNull();
    expect(after.spec.pausedAt).toBeNull();
  });
});

// The red side: each helper names what is wrong with a reply that does not hold.
describe("spec-592 milestone smoke steps say what is wrong", () => {
  const ms = "zzz-smoke/main/milestones/ms-3";

  it("the pause and unpause replies: another milestone's, or the not-paused no-op", () => {
    expect(pauseReplyProblems(`ref: ${ms} is paused. On the record.`, ms)).toEqual([]);
    expect(pauseReplyProblems(`ref: ${ms} was already paused; your reason is now on the record.`, ms)).toEqual([]);
    expect(pauseReplyProblems("ref: zzz-smoke/main/milestones/ms-4 is paused. On the record.", ms)).toHaveLength(1);
    expect(unpauseReplyProblems(`ref: ${ms} is not paused, so nothing changed.`, ms)).toHaveLength(1);
  });

  it("the paused read: not led by the pause, another reason, or no ref", () => {
    const reason = SMOKE_PAUSE_REASON;
    expect(pausedReadProblems(`Paused 25 Oct by Smoke Owner: "${reason}"\nref: ${ms}`, ms, reason)).toEqual([]);
    expect(pausedReadProblems(`ref: ${ms}\nPaused 25 Oct by Smoke Owner: "${reason}"`, ms, reason)).toHaveLength(1);
    expect(pausedReadProblems(`Paused 25 Oct by Smoke Owner: "another"\nref: ${ms}`, ms, reason)).toHaveLength(1);
    expect(pausedReadProblems(`Paused 25 Oct: "${reason}"`, ms, reason)).toEqual([`the read does not name ${ms}`]);
  });

  it("the unpaused read: a leading or lingering pause line", () => {
    expect(unpausedReadProblems(`ref: ${ms}\nMilestone ms-3 "x"`, ms)).toEqual([]);
    expect(unpausedReadProblems(`Paused 25 Oct: "x"\nref: ${ms}`, ms)).toHaveLength(2);
  });

  it("the burn-up: another milestone's header, another stage, or a refusal", () => {
    expect(burnupHeaderProblems(`ref: ${ms}\nBurn-up of ms-3 · In progress · page 1 of 1`, ms)).toEqual([]);
    expect(burnupHeaderProblems(`ref: ${ms}\nBurn-up of ms-30 · In progress · page 1 of 1`, ms)).toHaveLength(1);
    expect(burnupHeaderProblems(`ref: ${ms}\nBurn-up of ms-3 · Sign off · page 1 of 1`, ms)).toHaveLength(1);
    expect(burnupHeaderProblems("A burn-up starts at Start; ms-3 is in Plan.", ms)).toHaveLength(2);
  });
});
