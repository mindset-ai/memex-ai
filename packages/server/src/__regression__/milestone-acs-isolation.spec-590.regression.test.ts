// spec-590 dec-10 (ac-26) — milestone ACs never reach AC tooling.
//
// A milestone AC is business acceptance: people accept it (spec-591), no test proves it.
// dec-10 therefore stores it in `milestone_acs`, never in `acs`, so the surfaces built on
// `acs` cannot count one as an untested criterion: `list({ of: 'acs' })`, the Insights AC
// charts (acVerification, acsOverTime), and spec-583's revised-elsewhere, done-gate and
// Drift Inbox joins. This guard holds that line from both sides:
//   - behaviour: with milestone ACs present (added and edited), every one of those
//     surfaces returns exactly what it returned before they existed, and a positive
//     control shows the same snapshot DOES move when a Spec AC is added;
//   - structure: none of the AC-tooling modules names `milestone_acs`, so a later join
//     that pulled milestone ACs into one of them fails here first;
//   - the AC-tooling verbs refuse a milestone AC ref cleanly and touch nothing.
// `ac(verb: "create" | "update")` refusing a milestone ref is already pinned (ac-26) in
// mcp/milestones-tools.spec-590.integration.test.ts and is not repeated here.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents, milestoneAcs } from "../db/schema.js";
import { createMcpServer } from "../mcp/tools.js";
import { memexSlugsById } from "../mcp/refs.js";
import { createAc } from "../services/acs.js";
import { createDecision, resolveDecision } from "../services/decisions.js";
import { acVerification, acsOverTime } from "../services/analytics.js";
import { assessPhaseTransition } from "../services/phase-assessment.js";
import { listDoneGateBlockers } from "../services/done-gate.js";
import { listDriftInbox } from "../services/drift-inbox.js";
import { addMilestoneAc, createMilestone, editMilestoneAc } from "../services/milestones/index.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

const AC_26 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-26";
const SERVER_SRC = join(__dirname, "..");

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

let fx: MilestoneFixtureMemex;
let spec: FixtureSpec;
let specRef: string;
let msRef: string;
let msHandle: string;

function expectOk(r: ToolResult): string {
  expect(r.isError, text(r)).toBeFalsy();
  return text(r);
}

async function planRevisionCount(): Promise<number> {
  const [{ n }] = (await db.execute(
    sql`SELECT count(*)::int AS n FROM doc_comments WHERE memex_id = ${fx.memexId} AND comment_type = 'plan_revision'`,
  )) as unknown as Array<{ n: number }>;
  return n;
}

/** Every AC-tooling surface, as the caller sees it, for this Memex and Spec. */
async function snapshot() {
  const listed = await call(fx.actor.id, "list", { of: "acs", ref: specRef });
  const done = await assessPhaseTransition(fx.memexId, spec.id, "done");
  // The series runs to CURRENT_DATE, so a run straddling midnight gains a day; only its
  // cumulative end values are compared (t-21 review).
  const series = await acsOverTime(fx.memexId);
  return {
    acVerification: await acVerification(fx.memexId),
    acsOverTime: { created: series.at(-1)?.created ?? 0, verified: series.at(-1)?.verified ?? 0 },
    listAcs: { isError: listed.isError ?? false, text: text(listed) },
    readinessAcVerification: done.facts.acVerification,
    revisedElsewhereUnproven: done.facts.revisedElsewhereUnproven,
    doneGateBlockers: await listDoneGateBlockers(fx.memexId, spec.id),
    driftInbox: await listDriftInbox(fx.memexId),
  };
}

beforeAll(async () => {
  fx = await seedMilestoneMemex("s590acs-iso");
  spec = await seedSpec(fx.memexId, { status: "verify" });
  const slugs = (await memexSlugsById(fx.memexId))!;
  specRef = `${slugs.namespace}/${slugs.memex}/specs/${spec.handle}`;
  await createAc({ memexId: fx.memexId, briefId: spec.id, kind: "implementation", statement: "The Spec's own AC" });

  const ctx = { actorUserId: fx.actor.id, channel: "rest_ui" as const };
  const ms = await createMilestone(ctx, fx.memexId, {
    title: "Isolation milestone",
    ownerUserId: fx.actor.id,
    tag: { kind: "new", value: "isolation-milestone" },
  });
  msHandle = ms.handle;
  msRef = `${slugs.namespace}/${slugs.memex}/milestones/${ms.handle}`;
  // The Spec belongs to the milestone, so any join that wandered from a Spec to its
  // milestone's ACs would find them.
  const [{ tag_id: tagId }] = (await db.execute(
    sql`SELECT tag_id FROM milestones WHERE document_id = ${ms.id}`,
  )) as unknown as Array<{ tag_id: string }>;
  await linkTag(fx.memexId, tagId, [spec.id]);
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-590 ac-26: milestone ACs never appear on an AC-tooling surface", () => {
  it("adding and editing milestone ACs leaves every surface exactly as it was", async () => {
    tagAc(AC_26);
    const before = await snapshot();
    expect(before.listAcs.isError, before.listAcs.text).toBe(false);

    const ctx = { actorUserId: fx.actor.id, channel: "mcp" as const };
    const first = await addMilestoneAc(ctx, fx.memexId, msHandle, "Customers can buy the bundle");
    await addMilestoneAc(ctx, fx.memexId, msHandle, "Refunds land within a day");
    await addMilestoneAc(ctx, fx.memexId, msHandle, "Support can see every order");
    await editMilestoneAc(ctx, fx.memexId, msHandle, first.seq, "Customers can buy the bundle online");

    const after = await snapshot();
    expect(after).toEqual(before);
    expect(after.listAcs.text).not.toContain("Customers can buy");
    const [{ n }] = (await db.execute(
      sql`SELECT count(*)::int AS n FROM acs WHERE memex_id = ${fx.memexId} AND statement LIKE 'Customers can buy%'`,
    )) as unknown as Array<{ n: number }>;
    expect(n).toBe(0);
  });

  it("positive control: the same snapshot moves when a Spec AC is added, so the comparison can fail", async () => {
    tagAc(AC_26);
    const before = await snapshot();
    await createAc({ memexId: fx.memexId, briefId: spec.id, kind: "implementation", statement: "A second Spec AC" });
    const after = await snapshot();
    expect(after.acVerification.total).toBe(before.acVerification.total + 1);
    expect(after.acVerification.untested).toBe(before.acVerification.untested + 1);
    expect(after.acsOverTime.created).toBe(before.acsOverTime.created + 1);
    expect(after.readinessAcVerification).not.toEqual(before.readinessAcVerification);
    expect(after.listAcs.text).toContain("A second Spec AC");
  });

  it("positive control: the Drift Inbox, done-gate and revised-elsewhere joins move in this fixture too", async () => {
    tagAc(AC_26);
    const before = await snapshot();
    const decision = await createDecision(fx.memexId, spec.id, "Positive-control decision");
    await resolveDecision(fx.memexId, decision.id, "Restate the criteria it touches.");
    const decisionRef = `${specRef}/decisions/dec-${decision.seq}`;
    // An open supersession proposal on this Spec's own AC: a done-gate blocker and an
    // inbox row (the inbox lists criterion-targeting plan_revision comments).
    expectOk(
      await call(fx.actor.id, "ac_supersession", {
        verb: "propose",
        ref: `${specRef}/acs/ac-1`,
        decision_ref: decisionRef,
        proposed_statement: "The Spec's own AC, restated",
        rationale: "positive control",
      }),
    );
    // A proposal filed under this Spec's decision on ANOTHER Spec's AC, accepted and not
    // yet re-proven: what revised-elsewhere reports for this Spec.
    const other = await seedSpec(fx.memexId, { status: "build" });
    // The criterion's Spec decides a proposal filed from elsewhere: its owner accepts.
    await db.update(documents).set({ createdByUserId: fx.actor.id }).where(eq(documents.id, other.id));
    const otherAc = await createAc({ memexId: fx.memexId, briefId: other.id, kind: "implementation", statement: "Another Spec's AC" });
    const otherAcRef = specRef.replace(spec.handle, other.handle) + `/acs/ac-${otherAc.seq}`;
    const proposed = expectOk(
      await call(fx.actor.id, "ac_supersession", {
        verb: "propose",
        ref: otherAcRef,
        decision_ref: decisionRef,
        proposed_statement: "Another Spec's AC, restated",
        rationale: "positive control",
      }),
    );
    const commentRef = proposed.match(/[a-z0-9/-]+\/comments\/c-\d+/)?.[0];
    expect(commentRef, proposed).toBeDefined();
    expectOk(await call(fx.actor.id, "ac_supersession", { verb: "accept", ref: commentRef }));

    const after = await snapshot();
    expect(after.doneGateBlockers.length).toBe(before.doneGateBlockers.length + 1);
    expect(after.driftInbox.items.length).toBe(before.driftInbox.items.length + 1);
    expect(after.revisedElsewhereUnproven.length).toBe(before.revisedElsewhereUnproven.length + 1);
  });

  it("the AC-tooling verbs refuse a milestone AC ref cleanly and change nothing", async () => {
    tagAc(AC_26);
    const ctx = { actorUserId: fx.actor.id, channel: "mcp" as const };
    const ac = await addMilestoneAc(ctx, fx.memexId, msHandle, "Stays exactly as written");
    const acRef = `${msRef}/acs/${ac.handle}`;
    const decision = await createDecision(fx.memexId, spec.id, "A decision to file under");
    const decisionRef = `${specRef}/decisions/dec-${decision.seq}`;
    const rowsBefore = await db.select().from(milestoneAcs).where(eq(milestoneAcs.memexId, fx.memexId));
    const proposalsBefore = await planRevisionCount();
    const calls: Array<[string, Record<string, unknown>]> = [
      ["ac_delete", { ref: acRef }],
      ["ac_supersession", { verb: "propose", ref: acRef, decision_ref: decisionRef, proposed_statement: "x", rationale: "x" }],
      ["ac_discontinue_events", { ref: acRef, test_identifier: "x", reason: "x" }],
      ["get", { ref: acRef, view: "tests" }],
    ];
    for (const [tool, args] of calls) {
      const r = await call(fx.actor.id, tool, args);
      expect(r.isError, `${tool}: ${text(r)}`).toBe(true);
      expect(text(r), tool).not.toMatch(/Unexpected server error/);
      // Refused for being a milestone AC, not for a missing or malformed argument.
      expect(text(r), tool).not.toMatch(/is required|needs `ref`|Invalid ref/);
    }
    const rowsAfter = await db.select().from(milestoneAcs).where(eq(milestoneAcs.memexId, fx.memexId));
    expect(rowsAfter).toEqual(rowsBefore);
    expect(await planRevisionCount()).toBe(proposalsBefore);
  });

  it("no AC-tooling module names milestone_acs, so no join can reach a milestone AC", () => {
    tagAc(AC_26);
    const modules = [
      "services/acs.ts",
      "services/analytics.ts",
      "services/phase-assessment.ts",
      "services/done-gate.ts",
      "services/drift-inbox.ts",
      "services/ac-supersession.ts",
      "agent/handlers/acs.ts",
      "routes/test-events.ts",
    ];
    for (const m of modules) {
      const src = readFileSync(join(SERVER_SRC, m), "utf8");
      expect(src.length, m).toBeGreaterThan(0);
      expect(src, m).not.toMatch(/milestone_acs|milestoneAcs/);
    }
  });
});
