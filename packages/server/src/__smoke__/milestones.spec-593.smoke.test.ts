// Post-deploy smoke — AUTHED: a change after Start needs a reason, and giving one over MCP
// clears it (spec-593 t-7, std-17, ac-26).
//
// Over the LIVE `/mcp` endpoint, in the throwaway smoke Memex only, on its seeded STARTED
// milestone (the one milestones.spec-592.smoke.test.ts pauses):
//   1. `spec update` removeTags takes the member Spec out → `get` shows "Needs a reason (1)"
//      listing it as "left the milestone";
//   2. `milestone(verb: 'reason', ref, spec, reason)` answers it → the reply ends "Nothing
//      else on ms-N needs a reason." and `get` shows none;
//   3. `spec update` tags puts it back. After a reasoned leave that rejoin is a NEW change
//      (pending-reasons.ts, dec-4), so it is listed as "joined the milestone" and answered
//      the same way → zero again.
// One test, so the Spec always goes back in the same run: the fixture is left as found
// (the Spec a member, nothing pending), and every run is the same. Each run adds four
// scope rows, each with its reason: the cost of proving the write path on the deployed
// image. A run cut short in between is put right by the next seed (it tags the Spec again
// and answers what is left with a fixed reset reason).
//
// THE FIXTURE is provisioned by seed-smoke.ts (db/seed-smoke-milestones.ts), idempotent by
// title. Absent, the check skips and the companion test runs instead, its title saying why
// (std-26: a credentialled tier may skip, it must not pass by accident). Present, every
// wrong reply is red — including a fixture left with something pending, which the seed
// clears.
//
// The parsing and reply shapes live in milestone-smoke-steps.ts; these exact calls are
// replayed offline against the real MCP rendering by
// mcp/milestone-smoke-steps.spec-593.integration.test.ts. The tier skips cleanly when
// SMOKE_MCP_TOKEN is absent, like every authed smoke.

import { describe, it, expect, beforeAll } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { SMOKE_BASE_URL, SMOKE_MCP_TOKEN, SMOKE_NAMESPACE, callMcpTool, mcpTextPayload } from "./smoke-env.js";
import {
  SMOKE_LEAVE_REASON,
  SMOKE_REJOIN_REASON,
  SMOKE_STARTED_MILESTONE_TITLE,
  SMOKE_STARTED_SKIP,
  findMilestoneRef,
  firstMemberSpecRef,
  milestoneTagOf,
  needsReasonProblems,
  pendingCountOf,
  reasonReplyProblems,
} from "./milestone-smoke-steps.js";

const AC26 = "mindset-prod/memex-building-itself/specs/spec-593/acs/ac-26";

/** One MCP call that must succeed; its text payload. */
async function mcpText(tool: string, args: Record<string, unknown>): Promise<string> {
  const res = await callMcpTool(tool, args);
  expect(res.status).toBe(200);
  const text = mcpTextPayload(res.body);
  expect(res.body.result?.isError, text).toBeFalsy();
  return text;
}

/** One change and its reason: listed under "Needs a reason (1)", then answered back to zero. */
async function answer(msRef: string, specRef: string, what: string, reason: string): Promise<void> {
  expect(needsReasonProblems(await mcpText("get", { ref: msRef }), specRef, what)).toEqual([]);
  const reply = await mcpText("milestone", { verb: "reason", ref: msRef, spec: specRef.split("/").at(-1), reason });
  expect(reasonReplyProblems(reply, msRef, specRef, what, reason)).toEqual([]);
  expect(pendingCountOf(await mcpText("get", { ref: msRef }))).toBe(0);
}

describe.skipIf(!SMOKE_MCP_TOKEN)(`authed milestone reason smoke @ ${SMOKE_BASE_URL} (ns=${SMOKE_NAMESPACE})`, () => {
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

  it("a Spec taken out after Start needs a reason; milestone(verb: 'reason') clears it, out and back (spec-593)", async (ctx) => {
    if (msRef === null) ctx.skip();
    tagAc(AC26);
    const ref = msRef!;
    const detail = await mcpText("get", { ref });
    expect(pendingCountOf(detail), "the fixture starts with something pending: rerun seed-smoke.ts").toBe(0);
    const tag = milestoneTagOf(detail);
    const specRef = firstMemberSpecRef(detail);
    expect(tag, `${ref} names no tag`).not.toBeNull();
    expect(specRef, `${ref} has no member Spec: rerun seed-smoke.ts`).not.toBeNull();

    await mcpText("spec", { verb: "update", ref: specRef, removeTags: [tag] });
    await answer(ref, specRef!, "left the milestone", SMOKE_LEAVE_REASON);

    await mcpText("spec", { verb: "update", ref: specRef, tags: [tag] });
    await answer(ref, specRef!, "joined the milestone", SMOKE_REJOIN_REASON);
    expect(firstMemberSpecRef(await mcpText("get", { ref }))).toBe(specRef);
  });
});
