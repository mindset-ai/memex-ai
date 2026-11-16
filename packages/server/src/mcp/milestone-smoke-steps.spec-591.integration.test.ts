// spec-591 t-15 — the milestone sign-off smoke's fixture and steps, run in-process against
// a local database (std-17's live run is the deploy tail's; this is the offline proof that
// the seed provisions what the smoke needs and that its steps and shapes match what the
// deployed code renders).
//
// The fixture is provisioned by the seed itself (db/seed-smoke-milestones.ts), run twice
// from Milestones switched off, so idempotency is checked too. Then the smoke's calls
// (milestones.spec-591.smoke.test.ts) are replayed call for call through createMcpServer's
// registered handlers: the probe, the Done list, then get → `milestone ac` with covers,
// twice, because the second run is the smoke's steady state ("unchanged"). The pure
// helpers (milestone-smoke-steps.ts) are also checked to say what is wrong with a bad
// reply, so the smoke can go red.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents, memexes } from "../db/schema.js";
import { seedSmokeMilestones } from "../db/seed-smoke-milestones.js";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";
import {
  SMOKE_DONE_MILESTONE_TITLE,
  SMOKE_MILESTONE_TITLE,
  SMOKE_STARTED_MILESTONE_TITLE,
  SMOKE_ARCHIVE_MILESTONE_TITLE,
  coversReplyProblems,
  doneListProblems,
  findMilestoneRef,
  firstAcRef,
  firstMemberSpecRef,
  fixturePresent,
} from "../__smoke__/milestone-smoke-steps.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

let fx: MilestoneFixtureMemex;
let memexArg: string;

async function mcpCall(tool: string, args: Record<string, unknown>): Promise<{ refused: boolean; text: string }> {
  const server = createMcpServer(fx.actor.id) as unknown as { _registeredTools: Registry };
  const r = await server._registeredTools[tool].handler(args, {});
  return { refused: Boolean(r.isError), text: r.content.map((c) => c.text).join("\n") };
}

/** One MCP tool call as the smoke makes it; the text, after asserting it was not refused. */
async function mcpText(tool: string, args: Record<string, unknown>): Promise<string> {
  const r = await mcpCall(tool, args);
  expect(r.refused, r.text).toBe(false);
  return r.text;
}

const fixtureDocs = () =>
  db
    .select({ title: documents.title, docType: documents.docType })
    .from(documents)
    .where(and(eq(documents.memexId, fx.memexId), isNull(documents.archivedAt)));

beforeAll(async () => {
  fx = await seedMilestoneMemex("mssmoke591");
  const slugs = await memexSlugsById(fx.memexId);
  memexArg = `${slugs!.namespace}/${slugs!.memex}`;
  // As a fresh smoke Memex is: Milestones off, so the seed must switch it on.
  await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, fx.memexId));
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-591 smoke milestone fixture (seed-smoke)", () => {
  it("the probe reads an absent fixture as absent", async () => {
    const r = await mcpCall("list", { of: "milestones", memex: memexArg });
    expect(r.refused).toBe(true);
    expect(fixturePresent(r.refused, r.text)).toBe(false);
  });

  it("provisions Milestones on, the Plan milestone and the Done one, and a re-run adds nothing", async () => {
    const first = await seedSmokeMilestones(fx.memexId, fx.actor.id);
    const before = await fixtureDocs();
    const again = await seedSmokeMilestones(fx.memexId, fx.actor.id);
    expect(again).toEqual(first);
    expect(await fixtureDocs()).toHaveLength(before.length);
    const titles = before.map((d) => `${d.docType}:${d.title}`).sort();
    expect(titles).toEqual([
      `milestone:${SMOKE_DONE_MILESTONE_TITLE}`,
      // spec-599 t-6: the milestone the archive smoke archives and restores.
      `milestone:${SMOKE_ARCHIVE_MILESTONE_TITLE}`,
      `milestone:${SMOKE_MILESTONE_TITLE}`,
      // spec-592 t-12: the started milestone the pause and burn-up smoke runs on.
      `milestone:${SMOKE_STARTED_MILESTONE_TITLE}`,
      "spec:Smoke Done milestone member (spec-591)",
      "spec:Smoke milestone member (spec-591)",
      "spec:Smoke started milestone member (spec-592)",
    ]);
  });
});

describe("spec-591 milestone smoke steps, against the real MCP rendering", () => {
  it("the probe finds the provisioned fixture", async () => {
    const r = await mcpCall("list", { of: "milestones", memex: memexArg });
    expect(fixturePresent(r.refused, r.text)).toBe(true);
  });

  it("the Done list read: heading, the seeded Done milestone, Done milestones only", async () => {
    tagAc(AC(25));
    const text = await mcpText("list", { of: "milestones", memex: memexArg, stage: "done" });
    expect(text).toContain(`"${SMOKE_DONE_MILESTONE_TITLE}"`);
    expect(doneListProblems(text)).toEqual([]);
  });

  it("covers on the seeded smoke milestone: set on the first run, unchanged on the next", async () => {
    tagAc(AC(16));
    const list = await mcpText("list", { of: "milestones", memex: memexArg });
    const msRef = findMilestoneRef(list, SMOKE_MILESTONE_TITLE);
    expect(msRef).toMatch(new RegExp(`^${memexArg}/milestones/ms-\\d+$`));
    // The Done milestone is not in the default list, so the smoke can never pick it.
    expect(findMilestoneRef(list, SMOKE_DONE_MILESTONE_TITLE)).toBeNull();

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

  it("the probe and finding the smoke milestone: by exact title only", () => {
    const list = `Milestones (1), in priority order:\n1. ref: ${ms} "${SMOKE_MILESTONE_TITLE} copy" · Plan · Specs 0/1 done`;
    expect(findMilestoneRef(list, SMOKE_MILESTONE_TITLE)).toBeNull();
    expect(fixturePresent(false, list)).toBe(false);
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
