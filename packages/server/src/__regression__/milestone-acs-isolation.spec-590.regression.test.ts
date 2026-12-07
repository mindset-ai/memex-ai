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
// spec-591 (ac-17, t-3) widens it to sign-off: accepting, accepting with an exception,
// withdrawing, linking covering Specs and adding or removing evidence leave the same
// snapshot unchanged, and the source scan also refuses `milestone_ac_specs` and
// `milestone_ac_evidence` (the two dec-7 tables). The positive controls stay, and one
// more shows the scan's pattern does match a module that names the new tables.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents, milestoneAcEvidence, milestoneAcSpecs, milestoneAcs } from "../db/schema.js";
import { createMcpServer } from "../mcp/tools.js";
import { memexSlugsById } from "../mcp/refs.js";
import { createAc } from "../services/acs.js";
import { createDecision, resolveDecision } from "../services/decisions.js";
import { acVerification, acsOverTime } from "../services/analytics.js";
import { assessPhaseTransition } from "../services/phase-assessment.js";
import { listDoneGateBlockers } from "../services/done-gate.js";
import { listDriftInbox } from "../services/drift-inbox.js";
import {
  addMilestoneAc,
  createMilestone,
  editMilestoneAc,
  startMilestone,
  updateMilestone,
} from "../services/milestones/index.js";
import { setMilestoneAcAcceptance } from "../services/milestones/acceptance.js";
import { editMilestoneAcEvidence } from "../services/milestones/evidence.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

const AC_26 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-26";
const AC_17 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-17";
// What no AC-tooling module may name: spec-590's table and spec-591's two (dec-7), by
// SQL name or by Drizzle symbol.
const MILESTONE_AC_TABLES = /milestone_acs|milestoneAcs|milestone_ac_specs|milestoneAcSpecs|milestone_ac_evidence|milestoneAcEvidence/;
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
    tagAc(AC_17);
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
    tagAc(AC_17);
    const before = await snapshot();
    const decision = await createDecision(fx.memexId, spec.id, "Positive-control decision");
    await resolveDecision(fx.memexId, decision.id, "Restate the criteria it touches.");
    const decisionRef = `${specRef}/decisions/dec-${decision.seq}`;
    // An open supersession proposal on this Spec's own AC: a done-gate blocker and an
    // inbox row (the inbox lists criterion-targeting plan_revision comments).
    expectOk(
      await call(fx.actor.id, "ac_supersession", {
        verb: "propose",
        reason: "A one-line reason for the Inbox.",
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
        reason: "A one-line reason for the Inbox.",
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
      ["ac_supersession", { verb: "propose", reason: "A one-line reason for the Inbox.", ref: acRef, decision_ref: decisionRef, proposed_statement: "x", rationale: "x" }],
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

  // Named as spec-590 named it (its test identifier on ac-26); the pattern now also
  // covers the two sign-off tables (spec-591 ac-17).
  it("no AC-tooling module names milestone_acs, so no join can reach a milestone AC", () => {
    tagAc(AC_26);
    tagAc(AC_17);
    const modules = [
      "services/acs.ts",
      "services/analytics.ts",
      "services/phase-assessment.ts",
      "services/done-gate.ts",
      "services/drift-inbox.ts",
      "services/ac-supersession.ts",
      "agent/handlers/acs.ts",
      "routes/test-events.ts",
      // spec-591 t-3: the other readers of `acs` — task ↔ AC links, plan versions, the
      // narrative, AC comments, the AC routes and standard-clause coverage.
      "services/task-ac-links.ts",
      "services/versioning.ts",
      "services/narrative.ts",
      "services/comments.ts",
      "services/clause-coverage.ts",
      "routes/acs.ts",
    ];
    for (const m of modules) {
      const src = readFileSync(join(SERVER_SRC, m), "utf8");
      expect(src.length, m).toBeGreaterThan(0);
      expect(src, m).not.toMatch(MILESTONE_AC_TABLES);
    }
  });

  it("positive control: the scan's pattern matches the modules that do name each table, so it can fail", () => {
    tagAc(AC_17);
    const writers: Array<[string, RegExp]> = [
      ["services/milestones/acs.ts", /milestoneAcs/],
      ["services/milestones/evidence.ts", /milestoneAcSpecs/],
      ["services/milestones/evidence.ts", /milestoneAcEvidence/],
      ["services/milestones/acceptance.ts", /milestoneAcs/],
    ];
    for (const [m, table] of writers) {
      const src = readFileSync(join(SERVER_SRC, m), "utf8");
      expect(src, m).toMatch(table);
      expect(src, m).toMatch(MILESTONE_AC_TABLES);
    }
    for (const name of ["milestone_ac_specs", "milestone_ac_evidence", "milestoneAcSpecs", "milestoneAcEvidence"]) {
      expect(`select * from ${name}`).toMatch(MILESTONE_AC_TABLES);
    }
  });
});

describe("spec-591 ac-17: accepting milestone ACs and adding their evidence leaves AC tooling unchanged", () => {
  it("accept, accept with an exception, withdraw, covering Specs and evidence notes move no AC-tooling read", async () => {
    tagAc(AC_17);
    const ctx = { actorUserId: fx.actor.id, channel: "rest_ui" as const };
    // spec-608 t-1: ACs are accepted once the milestone has started; started before the
    // snapshot, so only the acceptance and evidence writes sit between the two reads.
    await updateMilestone(ctx, fx.memexId, msHandle, { targetDate: "2030-12-31" });
    await startMilestone(ctx, fx.memexId, msHandle);
    const before = await snapshot();
    expect(before.listAcs.isError, before.listAcs.text).toBe(false);

    const agent = { actorUserId: fx.actor.id, channel: "mcp" as const };
    const plain = await addMilestoneAc(ctx, fx.memexId, msHandle, "Orders ship the same day");
    const excepted = await addMilestoneAc(ctx, fx.memexId, msHandle, "Every order has a receipt");
    const withdrawn = await addMilestoneAc(ctx, fx.memexId, msHandle, "Invoices reach the customer");
    // The fixture's Spec covers each one: a covering link is exactly where a wandering
    // join from that Spec's ACs to a milestone AC would start.
    for (const ac of [plain, excepted, withdrawn]) {
      await editMilestoneAcEvidence(agent, fx.memexId, msHandle, ac.seq, {
        covers: [spec.handle],
        add: "Proven by the checkout suite: https://example.test/ci/1",
      });
    }
    const removable = await editMilestoneAcEvidence(ctx, fx.memexId, msHandle, plain.seq, { add: "A note to remove" });
    await editMilestoneAcEvidence(ctx, fx.memexId, msHandle, plain.seq, { remove: removable.added?.id as string });
    await setMilestoneAcAcceptance(ctx, fx.memexId, msHandle, plain.seq, { kind: "accept", note: "Looks right" });
    await setMilestoneAcAcceptance(ctx, fx.memexId, msHandle, excepted.seq, {
      kind: "accept",
      exception: "Paper receipts are a follow-up",
    });
    await setMilestoneAcAcceptance(ctx, fx.memexId, msHandle, withdrawn.seq, { kind: "accept" });
    await setMilestoneAcAcceptance(ctx, fx.memexId, msHandle, withdrawn.seq, { kind: "withdraw" });

    // The writes landed (so an unchanged snapshot is not an empty test)…
    const [{ links, notes }] = (await db.execute(
      sql`SELECT (SELECT count(*)::int FROM ${milestoneAcSpecs} WHERE memex_id = ${fx.memexId}) AS links,
                 (SELECT count(*)::int FROM ${milestoneAcEvidence} WHERE memex_id = ${fx.memexId}) AS notes`,
    )) as unknown as Array<{ links: number; notes: number }>;
    expect(links).toBe(3);
    expect(notes).toBe(4);
    // …and no AC-tooling surface moved.
    const after = await snapshot();
    expect(after).toEqual(before);
    expect(after.listAcs.text).not.toMatch(/Orders ship|Every order has|Invoices reach|Paper receipts/);
  });
});
