// spec-598 t-9 (ac-6) — a Memex with Milestones switched off carries no milestone
// guidance: a Spec's orientation reads and every milestone call (each refused, or
// answered as not-found) carry no about-milestone, no pointer, no status line, no stage
// block and no Spec line after the footer delimiter. The connect line, the topic and the
// tool descriptions are the same for every Memex: the accepted exception (s-1).
//
// The milestone, its AC and its Spec are made while the switch is on, so every answer has
// something real to hide; then the switch goes off.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { ABOUT_MILESTONE_BLOCK, MILESTONE_NEXT_BLOCKS, milestoneCadencePointer } from "@memex/shared";
import { db } from "../db/connection.js";
import { memexes } from "../db/schema.js";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import { FOOTER_DELIMITER } from "./footer-delimiter.js";
import { addMilestoneAc, createMilestone, startMilestone } from "../services/milestones/index.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

const AC6 = "mindset-prod/memex-building-itself/specs/spec-598/acs/ac-6";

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

function expectNoMilestoneGuidance(r: ToolResult, label: string): void {
  const footer = text(r).split(FOOTER_DELIMITER)[1] ?? "";
  expect(footer, label).not.toContain(ABOUT_MILESTONE_BLOCK.text);
  expect(footer, label).not.toContain(milestoneCadencePointer());
  for (const block of Object.values(MILESTONE_NEXT_BLOCKS)) expect(footer, label).not.toContain(block.text);
  expect(footer, label).not.toMatch(/ms-\d+ · /);
  expect(footer, label).not.toContain("This Spec is in milestone");
}

let off: MilestoneFixtureMemex;
let memex: string;
let msRef: string;
let spec: FixtureSpec;
let other: FixtureSpec;
let ownerEmail: string;

beforeAll(async () => {
  off = await seedMilestoneMemex("s598off");
  const slugs = (await memexSlugsById(off.memexId))!;
  memex = `${slugs.namespace}/${slugs.memex}`;
  const pageCtx = { actorUserId: off.actor.id, channel: "rest_ui" as const };
  spec = await seedSpec(off.memexId);
  other = await seedSpec(off.memexId);
  const ms = await createMilestone(pageCtx, off.memexId, {
    title: "Hidden launch",
    ownerUserId: off.actor.id,
    targetDate: "2027-03-01",
    tag: { kind: "new", value: "s598off-hidden" },
  });
  await linkTag(off.memexId, ms.tag.id, [spec.id, other.id]);
  await addMilestoneAc(pageCtx, off.memexId, ms.handle, "Hidden acceptance");
  await startMilestone(pageCtx, off.memexId, ms.handle);
  msRef = `${memex}/milestones/${ms.handle}`;
  const owner = await db.query.users.findFirst({ where: (u, { eq: e }) => e(u.id, off.actor.id) });
  ownerEmail = owner!.email!;
  await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, off.memexId));
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("Milestones off: no milestone guidance anywhere (ac-6)", () => {
  it("a tagged Spec's orientation reads carry no Spec line", async () => {
    tagAc(AC6);
    const ref = `${memex}/specs/${spec.handle}`;
    const reads: Array<[string, Record<string, unknown>]> = [
      ["get_doc", { ref }],
      ["get_doc", { ref, verbose: true }],
      ["assess_spec", { ref, mode: "phase", target: "verify" }],
      ["list", { of: "acs", ref }],
    ];
    for (const [tool, args] of reads) {
      const r = await call(off.actor.id, tool, args);
      expect(r.isError, text(r)).toBeFalsy();
      expectNoMilestoneGuidance(r, `${tool} ${JSON.stringify(args)}`);
    }
  });

  it("every milestone call is refused or not found, with no milestone footer", async () => {
    tagAc(AC6);
    const calls: Array<[string, Record<string, unknown>]> = [
      ["get", { ref: msRef }],
      ["get", { ref: msRef, view: "history" }],
      ["get", { ref: `${msRef}/acs/ac-1` }],
      ["list", { of: "milestones", memex }],
      ["milestone", { verb: "create", memex, title: "New", owner: ownerEmail, tag: { kind: "new", value: "s598off-new" } }],
      ["milestone", { verb: "update", ref: msRef, title: "Renamed" }],
      ["milestone", { verb: "ac", ref: msRef, statement: "Another" }],
      ["milestone", { verb: "order", ref: msRef, specs: [`${memex}/specs/${other.handle}`, `${memex}/specs/${spec.handle}`] }],
      ["milestone", { verb: "rank", ref: msRef, top: true }],
      ["milestone", { verb: "pause", ref: msRef, reason: "Hold" }],
      ["milestone", { verb: "unpause", ref: msRef, reason: "Go" }],
      ["milestone", { verb: "reason", ref: msRef, spec: spec.handle, reason: "Why" }],
      ["milestone", { verb: "archive", ref: msRef }],
    ];
    for (const [tool, args] of calls) {
      const r = await call(off.actor.id, tool, args);
      const label = `${tool} ${JSON.stringify(args)}`;
      expect(r.isError, `${label}: ${text(r)}`).toBe(true);
      expectNoMilestoneGuidance(r, label);
    }
  });
});
