// spec-589 t-6 (dec-5, dec-1, ac-18, ac-6) — assess_spec(mode: phase) reports a pause.
//
// assess_spec is the call an agent makes BEFORE a forward move. A move into
// build, verify or done is work a pause holds back (dec-1's workable gate), so
// the assessment must say the Spec is paused — who, when, why — and nudge the
// agent to ask the user to unpause or proceed. A move into specify is not held
// back, so it gets the fact but no nudge.
//
// A person who chose to proceed past THIS pause is not asked again (dec-1, in
// step with the header line): their assessment keeps the fact and swaps the ask
// for a short "you chose to carry on" note. Someone else is still asked, and a
// fresh pause asks the person again.
//
// An unpaused Spec's assessment carries neither, pinned by a literal fact sheet.
//
// Asserted at the service (the fact and the nudges), at the formatter (what the
// agent reads), and through the real tool dispatch (executeServerTool — the seam
// MCP and the in-app agent share), which is where the caller's identity comes in.
//
// std-37: a fresh Memex per file, per-call unique Specs. TAGGED with tagAc.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { buildDocRef, memexSlugsById } from "../mcp/refs.js";
import { executeServerTool } from "../agent/tools.js";
import { pauseSpec, proceedPausedSpec, unpauseSpec, type PauseCtx } from "./spec-pause.js";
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
const PROCEEDING = "you chose to carry on with the pause in place";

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

const askNudges = (a: PhaseAssessment) => a.nudges.filter((n) => n.includes(UNPAUSE_CALL));
const proceedingNudges = (a: PhaseAssessment) => a.nudges.filter((n) => n.includes(PROCEEDING));

/** The `## Nudges` section of a rendered assessment, up to the rubric. */
function nudgesSection(out: string): string {
  const start = out.indexOf("## Nudges");
  if (start < 0) return "";
  const end = out.indexOf("\n---", start);
  return out.slice(start, end < 0 ? undefined : end);
}

async function refOf(handle: string): Promise<string> {
  const slugs = await memexSlugsById(fx.memexId);
  if (!slugs) throw new Error("fixture Memex has no slugs");
  return buildDocRef(slugs, { docType: "spec", handle });
}

describe("assess_spec facts — the pause as a fact", () => {
  it("reports who, when and the latest reason on a paused Spec", async () => {
    tagAc(AC(18));
    const a = await assessPhaseTransition(fx.memexId, paused.id, "verify");
    expect(a.facts.paused).not.toBeNull();
    expect(a.facts.paused?.byName).toBe(fx.actor.name);
    expect(a.facts.paused?.reason).toBe(REASON);
    expect(a.facts.paused?.at).toBeInstanceOf(Date);
    expect(a.facts.paused?.callerProceeded).toBe(false);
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
      const nudges = askNudges(a);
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
    expect(askNudges(a)).toEqual([]);
    expect(proceedingNudges(a)).toEqual([]);
  });

  it.each<PhaseTarget>(["specify", "build", "verify", "done"])(
    "adds no nudge for an unpaused Spec (target %s)",
    async (target) => {
      tagAc(AC(18));
      const a = await assessPhaseTransition(fx.memexId, running.id, target);
      expect(askNudges(a)).toEqual([]);
      expect(a.nudges.join("\n")).not.toMatch(/paused/i);
    },
  );
});

describe("assess_spec after proceed — the person who chose to carry on is not asked again", () => {
  it("drops the ask for the person who proceeded, keeps it for anyone else, and asks again after a re-pause", async () => {
    tagAc(AC(18));
    const spec = await seedSpec(fx.memexId, { status: "build" });
    await pauseSpec(fx.memexId, spec.id, REASON, ctx);
    await proceedPausedSpec(fx.memexId, spec.id, "the fix cannot wait", ctx);

    const mine = await assessPhaseTransition(fx.memexId, spec.id, "verify", undefined, { userId: fx.actor.id });
    expect(mine.facts.paused?.reason).toBe(REASON);
    expect(mine.facts.paused?.callerProceeded).toBe(true);
    expect(askNudges(mine)).toEqual([]);
    expect(proceedingNudges(mine)).toHaveLength(1);
    expect(mine.nudges[0]).toBe(proceedingNudges(mine)[0]);

    const theirs = await assessPhaseTransition(fx.memexId, spec.id, "verify", undefined, { userId: fx.member.id });
    expect(theirs.facts.paused?.callerProceeded).toBe(false);
    expect(askNudges(theirs)).toHaveLength(1);
    expect(proceedingNudges(theirs)).toEqual([]);

    // No caller named: nobody has proceeded, so the ask stands.
    expect(askNudges(await assessPhaseTransition(fx.memexId, spec.id, "verify"))).toHaveLength(1);

    await pauseSpec(fx.memexId, spec.id, "paused again for the audit", ctx);
    const again = await assessPhaseTransition(fx.memexId, spec.id, "verify", undefined, { userId: fx.actor.id });
    expect(again.facts.paused?.callerProceeded).toBe(false);
    expect(askNudges(again)).toHaveLength(1);
    expect(proceedingNudges(again)).toEqual([]);
  });

  it("reaches the caller through the assess_spec tool: the proceeding note, not the ask", async () => {
    tagAc(AC(18));
    tagAc(AC(6));
    const spec = await seedSpec(fx.memexId, { status: "build" });
    await pauseSpec(fx.memexId, spec.id, REASON, ctx);
    await proceedPausedSpec(fx.memexId, spec.id, "the fix cannot wait", ctx);
    const ref = await refOf(spec.handle);

    const mine = await executeServerTool(fx.memexId, "assess_spec", { ref, mode: "phase", target: "verify" }, fx.actor.id);
    expect(mine).toContain(`Paused by ${fx.actor.name} on `);
    expect(nudgesSection(mine)).toContain(PROCEEDING);
    expect(nudgesSection(mine)).not.toContain(UNPAUSE_CALL);

    const theirs = await executeServerTool(fx.memexId, "assess_spec", { ref, mode: "phase", target: "verify" }, fx.member.id);
    expect(nudgesSection(theirs)).toContain(UNPAUSE_CALL);
    expect(nudgesSection(theirs)).not.toContain(PROCEEDING);
  });
});

describe("formatPhaseAssessment — what the agent reads", () => {
  it("states the pause under Spec facts and the ask under Nudges", async () => {
    tagAc(AC(18));
    const out = formatPhaseAssessment(await assessPhaseTransition(fx.memexId, paused.id, "done"));
    const facts = out.slice(out.indexOf("## Spec facts"), out.indexOf("\n\n", out.indexOf("## Spec facts")));
    expect(facts).toContain(`- Paused by ${fx.actor.name} on `);
    expect(facts).toContain(`: ${REASON}.`);
    expect(nudgesSection(out)).toContain(UNPAUSE_CALL);
  });

  it("renders an unpaused Spec's fact sheet exactly as before: no pause line", async () => {
    tagAc(AC(18));
    const fresh = await seedSpec(fx.memexId, { status: "build" });
    const out = formatPhaseAssessment(await assessPhaseTransition(fx.memexId, fresh.id, "verify"));
    const start = out.indexOf("## Spec facts");
    const facts = out.slice(start, out.indexOf("\n\n", start));
    expect(facts).toBe(
      [
        "## Spec facts",
        "- Open decisions: 0",
        "- Incomplete tasks: 0 (0 ready, 0 blocked)",
        "- Unresolved drift comments: 0",
        "- Unresolved plan_revision comments: 0",
        "- Open comments: 0",
        "- Open/converted Issues: 0",
        "- AC verification: 0 active — 0 verified, 0 failing, 0 stale, 0 untested",
        "- Sections: 0",
      ].join("\n"),
    );
    expect(out).not.toMatch(/paused/i);
  });
});

describe("assess_spec through the agent tool seam", () => {
  it("shows an agent the pause, and why, on assess_spec(mode: phase)", async () => {
    tagAc(AC(6));
    tagAc(AC(18));
    const out = await executeServerTool(
      fx.memexId,
      "assess_spec",
      { ref: await refOf(paused.handle), mode: "phase", target: "verify" },
      fx.actor.id,
    );
    expect(out).toContain(`Paused by ${fx.actor.name} on `);
    expect(out).toContain(REASON);
    expect(nudgesSection(out)).toContain(PROCEED_CALL);
  });
});
