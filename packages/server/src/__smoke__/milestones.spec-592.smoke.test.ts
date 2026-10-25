// Post-deploy smoke — AUTHED milestone pause / unpause and the burn-up read (spec-592 t-12,
// std-17, ac-28).
//
// Over the LIVE `/mcp` endpoint, in the throwaway smoke Memex only, on its seeded STARTED
// milestone (a burn-up exists only once a milestone has started):
//   1. `milestone pause` with a reason and no `specs` (dec-5: nothing is paused by default)
//      → `get` LEADS with the pause line;
//   2. `milestone unpause` with a reason → `get` starts with `ref:` again;
//   3. `get({ ref, view: 'burnup' })` → its ref and the "Burn-up of ms-N" header.
// One test, so the unpause always follows the pause in the same run: the fixture is left
// as found (unpaused, its Spec untouched) and every run is the same. A run cut short while
// paused still passes next time (a re-pause keeps the pause's start), and the next seed
// ends that pause. Each run adds a paused and an unpaused row to the milestone's history:
// two small rows a deploy, the cost of proving the write path on the deployed image.
//
// THE FIXTURE is provisioned by seed-smoke.ts (db/seed-smoke-milestones.ts), idempotent by
// title. beforeAll probes for it once. Absent (Milestones off, or no started smoke
// milestone, as before the first reseed after this lands), the check skips and the
// companion test runs instead, its title saying why (std-26: a credentialled tier may
// skip, it must not pass by accident). Present, every wrong reply is red.
//
// The parsing and reply shapes live in milestone-smoke-steps.ts; these exact calls are
// replayed offline against the real MCP rendering by
// mcp/milestone-smoke-steps.spec-592.integration.test.ts. The tier skips cleanly when
// SMOKE_MCP_TOKEN is absent, like every authed smoke.

import { describe, it, expect, beforeAll } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { SMOKE_BASE_URL, SMOKE_MCP_TOKEN, SMOKE_NAMESPACE, callMcpTool, mcpTextPayload } from "./smoke-env.js";
import {
  SMOKE_PAUSE_REASON,
  SMOKE_STARTED_MILESTONE_TITLE,
  SMOKE_STARTED_SKIP,
  burnupHeaderProblems,
  findMilestoneRef,
  pauseReplyProblems,
  pausedReadProblems,
  unpauseReplyProblems,
  unpausedReadProblems,
} from "./milestone-smoke-steps.js";

const AC28 = "mindset-prod/memex-building-itself/specs/spec-592/acs/ac-28";

/** One MCP call that must succeed; its text payload. */
async function mcpText(tool: string, args: Record<string, unknown>): Promise<string> {
  const res = await callMcpTool(tool, args);
  expect(res.status).toBe(200);
  const text = mcpTextPayload(res.body);
  expect(res.body.result?.isError, text).toBeFalsy();
  return text;
}

describe.skipIf(!SMOKE_MCP_TOKEN)(`authed milestone pause + burn-up smoke @ ${SMOKE_BASE_URL} (ns=${SMOKE_NAMESPACE})`, () => {
  /** The started smoke milestone's ref when the fixture is present; null when it is absent. */
  let msRef: string | null = null;

  beforeAll(async () => {
    // Guard rail (std-17 cl-39): never write outside an obvious throwaway namespace.
    if (!/smoke/i.test(SMOKE_NAMESPACE)) {
      throw new Error(
        `Refusing to run authed smoke writes against namespace "${SMOKE_NAMESPACE}" — ` +
          `it must be an obvious throwaway (contain "smoke"). Set SMOKE_NAMESPACE.`,
      );
    }
    const res = await callMcpTool("list", { of: "milestones", memex: SMOKE_NAMESPACE });
    if (res.status !== 200 || res.body.result?.isError) return;
    msRef = findMilestoneRef(mcpTextPayload(res.body), SMOKE_STARTED_MILESTONE_TITLE);
  });

  // Runs only when the fixture is absent, so the skip is visible in the run by name.
  it(`started fixture absent — ${SMOKE_STARTED_SKIP}`, (ctx) => {
    if (msRef !== null) ctx.skip();
    expect(msRef).toBeNull();
  });

  it("milestone pause / unpause round trip and get(view: 'burnup') on the started smoke milestone (spec-592)", async (ctx) => {
    if (msRef === null) ctx.skip();
    tagAc(AC28);
    const ref = msRef!;

    const paused = await mcpText("milestone", { verb: "pause", ref, reason: SMOKE_PAUSE_REASON });
    expect(pauseReplyProblems(paused, ref)).toEqual([]);
    expect(pausedReadProblems(await mcpText("get", { ref }), ref, SMOKE_PAUSE_REASON)).toEqual([]);

    const unpaused = await mcpText("milestone", { verb: "unpause", ref, reason: SMOKE_PAUSE_REASON });
    expect(unpauseReplyProblems(unpaused, ref)).toEqual([]);
    expect(unpausedReadProblems(await mcpText("get", { ref }), ref)).toEqual([]);

    const burnup = await mcpText("get", { ref, view: "burnup" });
    expect(burnupHeaderProblems(burnup, ref)).toEqual([]);
  });
});
