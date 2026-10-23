// Post-deploy smoke — AUTHED milestone sign-off reads and covers (spec-591 t-15, std-17).
//
// Two checks over the LIVE `/mcp` endpoint, in the throwaway smoke Memex only:
//   1. `list({ of: 'milestones', stage: 'done' })` — the Done list (dec-10, ac-25) reads on
//      the deployed image: its heading (or "none"), and no milestone that is not Done.
//   2. `milestone ac` with `covers` (dec-7, ac-16) on the seeded smoke milestone's first
//      AC, naming its first member Spec: the reply echoes the resulting set.
// Both are read or append-only. `covers` REPLACES the AC's set, but it re-sends the same
// one-Spec set every run, so after the first run the write changes nothing and replies
// "unchanged" (the steady state); no row accrues per run beyond mutate()'s activity row.
// Nothing else is written: no milestone, AC, tag or evidence note is created here.
//
// ONE-TIME SETUP (an operator, in the smoke Memex, once per environment; std-17 cl-39):
//   - switch Milestones on in the Memex's settings (an org admin, on the web);
//   - `milestone create` titled SMOKE_MILESTONE_TITLE ("Smoke milestone (spec-591)"), with
//     a new tag; `milestone ac` with one statement on it; and `spec update` to give one
//     smoke Spec that tag. Leave it in Plan or In progress: covers is refused once Done.
// Without that setup the check FAILS, naming it (SMOKE_MILESTONE_SETUP), rather than
// skipping: a skipped smoke reads as a green one in the deploy log.
//
// The parsing and reply shapes live in milestone-smoke-steps.ts; these exact calls are
// replayed offline against the real MCP rendering by
// mcp/milestone-smoke-steps.spec-591.integration.test.ts. The tier skips cleanly when
// SMOKE_MCP_TOKEN is absent, like every authed smoke.

import { describe, it, expect, beforeAll } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { SMOKE_BASE_URL, SMOKE_MCP_TOKEN, SMOKE_NAMESPACE, callMcpTool, mcpTextPayload } from "./smoke-env.js";
import {
  SMOKE_MILESTONE_SETUP,
  SMOKE_MILESTONE_TITLE,
  coversReplyProblems,
  doneListProblems,
  findMilestoneRef,
  firstAcRef,
  firstMemberSpecRef,
} from "./milestone-smoke-steps.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;

/** One MCP call that must succeed; its text payload, or a failure naming the setup. */
async function mcpText(tool: string, args: Record<string, unknown>): Promise<string> {
  const res = await callMcpTool(tool, args);
  expect(res.status).toBe(200);
  const text = mcpTextPayload(res.body);
  if (res.body.result?.isError) throw new Error(`${tool} was refused: ${text}\n${SMOKE_MILESTONE_SETUP}`);
  return text;
}

describe.skipIf(!SMOKE_MCP_TOKEN)(`authed milestone sign-off smoke @ ${SMOKE_BASE_URL} (ns=${SMOKE_NAMESPACE})`, () => {
  beforeAll(() => {
    // Guard rail (std-17 cl-39): never write outside an obvious throwaway namespace.
    if (!/smoke/i.test(SMOKE_NAMESPACE)) {
      throw new Error(
        `Refusing to run authed smoke writes against namespace "${SMOKE_NAMESPACE}" — ` +
          `it must be an obvious throwaway (contain "smoke"). Set SMOKE_NAMESPACE.`,
      );
    }
  });

  it("list({ of: 'milestones', stage: 'done' }) lists Done milestones only (spec-591)", async () => {
    tagAc(AC(25));
    const text = await mcpText("list", { of: "milestones", memex: SMOKE_NAMESPACE, stage: "done" });
    expect(doneListProblems(text)).toEqual([]);
  });

  it("milestone ac with covers sets the seeded smoke milestone AC's covering Spec (spec-591)", async () => {
    tagAc(AC(16));
    const list = await mcpText("list", { of: "milestones", memex: SMOKE_NAMESPACE });
    const msRef = findMilestoneRef(list, SMOKE_MILESTONE_TITLE);
    if (!msRef) throw new Error(`No milestone titled "${SMOKE_MILESTONE_TITLE}" that is not Done.\n${SMOKE_MILESTONE_SETUP}`);

    const detail = await mcpText("get", { ref: msRef });
    const acRef = firstAcRef(detail, msRef);
    const specRef = firstMemberSpecRef(detail);
    if (!acRef || !specRef) {
      const missing = [acRef ? null : "no milestone AC", specRef ? null : "no member Spec"].filter(Boolean).join(" and ");
      throw new Error(`${msRef} has ${missing}.\n${SMOKE_MILESTONE_SETUP}`);
    }

    const reply = await mcpText("milestone", { verb: "ac", ref: acRef, covers: [specRef] });
    expect(coversReplyProblems(reply, acRef, specRef)).toEqual([]);
  });
});
