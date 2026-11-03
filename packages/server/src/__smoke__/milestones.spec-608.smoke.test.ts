// Post-deploy smoke — AUTHED: an agent removes a milestone AC in Plan, and a need edit after
// Start needs a reason that the agent gives by the section (spec-608 t-10, std-17).
//
// Over the LIVE `/mcp` endpoint, in the throwaway smoke Memex only:
//   1. On the Plan fixture (SMOKE_MILESTONE_TITLE): `milestone(verb: 'ac')` adds
//      SMOKE_REMOVABLE_AC_STATEMENT, `milestone(verb: 'remove-ac')` removes it (an agent may in
//      Plan, dec-1), and `get` lists it under "Removed milestone ACs", no longer active. A
//      removal is final and its number never reused, so each run leaves one removed AC on
//      the fixture: the cost of proving the write path on the deployed image, as spec-593's
//      scope rows are. The removed ones list after the active ACs, so the spec-591 smoke's
//      `firstAcRef` still names the fixture's own AC.
//   2. On the started fixture (SMOKE_STARTED_MILESTONE_TITLE): `section update` swaps the
//      text of its need section SMOKE_NEED_TITLE between two fixed texts (a real edit every
//      run; the section never grows) → `get` shows "Needs a reason (1)" naming the section
//      by its ref → `milestone(verb: 'reason', section: 's-N')` answers it → nothing pending.
//      The fixture is left as found: one section, nothing pending (the spec-593 smoke after
//      this file starts from zero). A run cut short in between is put right by the next seed.
//
// THE FIXTURE is provisioned by seed-smoke.ts (db/seed-smoke-milestones.ts), idempotent by
// title. Absent, each check skips and its companion test runs instead, its title saying why
// (std-26: a credentialled tier may skip, it must not pass by accident). Present, every
// wrong reply is red.
//
// The parsing and reply shapes live in milestone-smoke-steps.ts; these exact calls are
// replayed offline against the real MCP rendering by
// mcp/milestone-smoke-steps.spec-608.integration.test.ts. The tier skips cleanly when
// SMOKE_MCP_TOKEN is absent, like every authed smoke.

import { describe, it, expect, beforeAll } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { SMOKE_BASE_URL, SMOKE_MCP_TOKEN, SMOKE_NAMESPACE, callMcpTool, mcpTextPayload } from "./smoke-env.js";
import {
  SMOKE_MILESTONE_SKIP,
  SMOKE_MILESTONE_TITLE,
  SMOKE_NEED_REASON,
  SMOKE_NEED_SKIP,
  SMOKE_NEED_TITLE,
  SMOKE_REMOVABLE_AC_STATEMENT,
  SMOKE_STARTED_MILESTONE_TITLE,
  addedAcRef,
  findMilestoneRef,
  needEditPendingProblems,
  needReasonReplyProblems,
  needSectionOf,
  nextNeedText,
  pendingCountOf,
  removeAcReplyProblems,
  removedAcProblems,
} from "./milestone-smoke-steps.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-608/acs/ac-${n}`;

/** One MCP call that must succeed; its text payload. */
async function mcpText(tool: string, args: Record<string, unknown>): Promise<string> {
  const res = await callMcpTool(tool, args);
  expect(res.status).toBe(200);
  const text = mcpTextPayload(res.body);
  expect(res.body.result?.isError, text).toBeFalsy();
  return text;
}

describe.skipIf(!SMOKE_MCP_TOKEN)(`authed milestone remove-ac and need smoke @ ${SMOKE_BASE_URL} (ns=${SMOKE_NAMESPACE})`, () => {
  /** The Plan fixture's ref, or null when it is absent. */
  let planRef: string | null = null;
  /** The started fixture's ref, or null when it (or its need section) is absent. */
  let startedRef: string | null = null;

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
    const list = mcpTextPayload(res.body);
    planRef = findMilestoneRef(list, SMOKE_MILESTONE_TITLE);
    const started = findMilestoneRef(list, SMOKE_STARTED_MILESTONE_TITLE);
    if (started === null) return;
    const detail = await callMcpTool("get", { ref: started });
    if (detail.status === 200 && needSectionOf(mcpTextPayload(detail.body), SMOKE_NEED_TITLE) !== null) {
      startedRef = started;
    }
  });

  // Each runs only when its fixture is absent, so the skip is visible in the run by name.
  it(`Plan fixture absent — ${SMOKE_MILESTONE_SKIP}`, (ctx) => {
    if (planRef !== null) ctx.skip();
    expect(planRef).toBeNull();
  });

  it(`started fixture's need section absent — ${SMOKE_NEED_SKIP}`, (ctx) => {
    if (startedRef !== null) ctx.skip();
    expect(startedRef).toBeNull();
  });

  it("an agent adds a milestone AC in Plan and removes it with remove-ac; get lists it as removed (spec-608)", async (ctx) => {
    if (planRef === null) ctx.skip();
    tagAc(AC(5));
    tagAc(AC(1));
    const ref = planRef!;
    const added = await mcpText("milestone", { verb: "ac", ref, statement: SMOKE_REMOVABLE_AC_STATEMENT });
    const acRef = addedAcRef(added, ref, SMOKE_REMOVABLE_AC_STATEMENT);
    expect(acRef, added).not.toBeNull();

    const before = await mcpText("get", { ref });
    const removed = await mcpText("milestone", { verb: "remove-ac", ref: acRef });
    expect(removeAcReplyProblems(removed, acRef!, SMOKE_REMOVABLE_AC_STATEMENT)).toEqual([]);
    expect(removedAcProblems(before, await mcpText("get", { ref }), acRef!)).toEqual([]);
  });

  it("a need section edited after Start needs a reason; milestone(verb: 'reason', section) clears it (spec-608)", async (ctx) => {
    if (startedRef === null) ctx.skip();
    tagAc(AC(6));
    const ref = startedRef!;
    const before = await mcpText("get", { ref });
    expect(pendingCountOf(before), "the fixture starts with something pending: rerun seed-smoke.ts").toBe(0);
    const section = needSectionOf(before, SMOKE_NEED_TITLE)!;
    const text = nextNeedText(section.content);

    await mcpText("section", { verb: "update", ref: section.ref, content: text });
    expect(needEditPendingProblems(await mcpText("get", { ref }), section.ref, SMOKE_NEED_TITLE)).toEqual([]);

    const reply = await mcpText("milestone", {
      verb: "reason",
      ref,
      section: section.ref.split("/").at(-1),
      reason: SMOKE_NEED_REASON,
    });
    expect(needReasonReplyProblems(reply, ref, section.ref, SMOKE_NEED_TITLE, SMOKE_NEED_REASON)).toEqual([]);
    const after = await mcpText("get", { ref });
    expect(pendingCountOf(after)).toBe(0);
    expect(needSectionOf(after, SMOKE_NEED_TITLE)?.content).toBe(text);
  });
});
