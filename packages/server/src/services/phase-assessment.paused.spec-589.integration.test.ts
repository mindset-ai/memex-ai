// spec-589 t-6 (dec-5, ac-18, ac-6) — assess_spec(mode: phase) reports a pause.
//
// assess_spec is the call an agent makes BEFORE a forward move. A move into
// build, verify or done is work a pause holds back (dec-1's workable gate), so
// the assessment must say the Spec is paused — who, when, why — and nudge the
// agent to ask the user to unpause or proceed. A move into specify is not held
// back, so it gets the fact but no nudge. An unpaused Spec's assessment carries
// neither, and renders exactly as it would without this feature.
//
// Asserted at the service (the fact and the nudges), at the formatter (what the
// agent reads), and once through the real tool dispatch (executeServerTool —
// the seam MCP and the in-app agent share).
//
// std-37: a fresh Memex per file, per-call unique Specs. TAGGED with tagAc.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { buildDocRef, memexSlugsById } from "../mcp/refs.js";
import { executeServerTool } from "../agent/tools.js";
import { pauseSpec, unpauseSpec, type PauseCtx } from "./spec-pause.js";
import {
  assessPhaseTransition,
  formatPhaseAssessment,
  _clearRecentAssessments,
  type PhaseAssessment,
  type PhaseTarget,
} from "./phase-assessment.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  seedSpec,
  type MilestoneFixtureMemex,
} from "./milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-589/acs/ac-${n}`;

const FIRST_REASON = "parked for the launch freeze";
const REASON = "waiting on the pricing review";
const UNPAUSE_CALL = 'spec({ verb: "unpause", ref, reason })';
const PROCEED_CALL = 'spec({ verb: "proceed", ref, reason })';

let fx: MilestoneFixtureMemex;
let ctx: PauseCtx;
let paused: { id: string; handle: string };
let running: { id: string; handle: string };

beforeAll(async () => {
  fx = await seedMilestoneMemex("as589");
  ctx = { actorUserId: fx.actor.id, channel: "mcp" };
  paused = await seedSpec(fx.memexId, { status: "build" });
  running = await seedSpec(fx.memexId, { status: "build" });
  // A re-pause: the fact must carry the LATEST reason, not the first.
  await pauseSpec(fx.memexId, paused.id, FIRST_REASON, ctx);
  await pauseSpec(fx.memexId, paused.id, REASON, ctx);
});

beforeEach(() => {
  _clearRecentAssessments();
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

const pausedNudges = (a: PhaseAssessment) => a.nudges.filter((n) => n.includes(UNPAUSE_CALL));

describe("assess_spec facts — the pause as a fact", () => {
  it("reports who, when and the latest reason on a paused Spec", async () => {
    tagAc(AC(18));
    const a = await assessPhaseTransition(fx.memexId, paused.id, "verify");
    expect(a.facts.paused).not.toBeNull();
    expect(a.facts.paused?.byName).toBe(fx.actor.name);
    expect(a.facts.paused?.reason).toBe(REASON);
    expect(a.facts.paused?.at).toBeInstanceOf(Date);
  });

  it("is null on a Spec that is not paused, and on one that was paused and then unpaused", async () => {
    tagAc(AC(18));
    expect((await assessPhaseTransition(fx.memexId, running.id, "verify")).facts.paused).toBeNull();
    const was = await seedSpec(fx.memexId, { status: "build" });
    await pauseSpec(fx.memexId, was.id, "parked for a day", ctx);
    await unpauseSpec(fx.memexId, was.id, "back on", ctx);
    expect((await assessPhaseTransition(fx.memexId, was.id, "verify")).facts.paused).toBeNull();
  });
});

describe("assess_spec nudge — ask before a move the pause holds back", () => {
  it.each<PhaseTarget>(["build", "verify", "done"])(
    "nudges toward unpause or proceed for target %s",
    async (target) => {
      tagAc(AC(18));
      const a = await assessPhaseTransition(fx.memexId, paused.id, target);
      const nudges = pausedNudges(a);
      expect(nudges).toHaveLength(1);
      expect(nudges[0]).toContain(PROCEED_CALL);
      expect(nudges[0]).toContain(target);
      // The pause leads: it is the first thing that stands in the way of the move.
      expect(a.nudges[0]).toBe(nudges[0]);
    },
  );

  it("does not nudge for target specify, a move a pause does not hold back", async () => {
    tagAc(AC(18));
    const a = await assessPhaseTransition(fx.memexId, paused.id, "specify");
    expect(a.facts.paused).not.toBeNull();
    expect(pausedNudges(a)).toEqual([]);
  });

  it.each<PhaseTarget>(["specify", "build", "verify", "done"])(
    "adds no nudge for an unpaused Spec (target %s)",
    async (target) => {
      tagAc(AC(18));
      const a = await assessPhaseTransition(fx.memexId, running.id, target);
      expect(pausedNudges(a)).toEqual([]);
      expect(a.nudges.join("\n")).not.toMatch(/paused/i);
    },
  );
});

describe("formatPhaseAssessment — what the agent reads", () => {
  it("states the pause under Spec facts and the ask under Nudges", async () => {
    tagAc(AC(18));
    const out = formatPhaseAssessment(await assessPhaseTransition(fx.memexId, paused.id, "done"));
    const facts = out.slice(out.indexOf("## Spec facts"), out.indexOf("\n\n", out.indexOf("## Spec facts")));
    expect(facts).toContain(`- Paused by ${fx.actor.name} on `);
    expect(facts).toContain(`: ${REASON}.`);
    const nudges = out.slice(out.indexOf("## Nudges"));
    expect(nudges).toContain(UNPAUSE_CALL);
  });

  it("renders an unpaused Spec exactly as it renders with no pause field at all", async () => {
    tagAc(AC(18));
    for (const target of ["specify", "build", "verify", "done"] as const) {
      const a = await assessPhaseTransition(fx.memexId, running.id, target);
      const { paused: _absent, ...factsWithoutPause } = a.facts;
      const before = formatPhaseAssessment({ ...a, facts: factsWithoutPause } as PhaseAssessment);
      const out = formatPhaseAssessment(a);
      expect(out).toBe(before);
      expect(out).not.toMatch(/paused/i);
    }
  });
});

describe("assess_spec through the agent tool seam", () => {
  it("shows an agent the pause, and why, on assess_spec(mode: phase)", async () => {
    tagAc(AC(6));
    tagAc(AC(18));
    const slugs = await memexSlugsById(fx.memexId);
    if (!slugs) throw new Error("fixture Memex has no slugs");
    const ref = buildDocRef(slugs, { docType: "spec", handle: paused.handle });
    const out = await executeServerTool(
      fx.memexId,
      "assess_spec",
      { ref, mode: "phase", target: "verify" },
      fx.actor.id,
    );
    expect(out).toContain(`Paused by ${fx.actor.name} on `);
    expect(out).toContain(REASON);
    expect(out).toContain(PROCEED_CALL);
  });
});
