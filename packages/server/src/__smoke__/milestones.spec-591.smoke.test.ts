// Post-deploy smoke — AUTHED milestone sign-off reads and covers (spec-591 t-15, std-17).
//
// Two checks over the LIVE `/mcp` endpoint, in the throwaway smoke Memex only:
//   1. `list({ of: 'milestones', stage: 'done' })` — the Done list (dec-10, ac-25) reads on
//      the deployed image: its heading, the seeded Done milestone by title, and no
//      milestone that is not Done.
//   2. `milestone ac` with `covers` (dec-7, ac-16) on the seeded smoke milestone's first
//      AC, naming its first member Spec: the reply echoes the resulting set.
// Both are read or idempotent. `covers` REPLACES the AC's set, but it re-sends the same
// one-Spec set every run, so after the first run the write changes nothing and replies
// "unchanged" (the steady state). Nothing else is written here.
//
// THE FIXTURE is provisioned by seed-smoke.ts (db/seed-smoke-milestones.ts), idempotent
// by title. beforeAll probes for it once. Absent (Milestones off in the smoke Memex, or no
// smoke milestone), both checks skip and the companion test below runs instead, its title
// saying why, in the shape of warning-header.smoke: a credentialled tier may skip
// (std-26), it must not pass by accident. Present, every wrong reply is red.
//
// The parsing and reply shapes live in milestone-smoke-steps.ts; these exact calls are
// replayed offline against the real MCP rendering by
// mcp/milestone-smoke-steps.spec-591.integration.test.ts. The tier skips cleanly when
// SMOKE_MCP_TOKEN is absent, like every authed smoke.

import { describe, it, expect, beforeAll } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { SMOKE_BASE_URL, SMOKE_MCP_TOKEN, SMOKE_NAMESPACE, callMcpTool, mcpTextPayload } from "./smoke-env.js";
import {
  SMOKE_DONE_MILESTONE_TITLE,
  SMOKE_MILESTONE_SKIP,
  SMOKE_MILESTONE_TITLE,
  coversReplyProblems,
  doneListProblems,
  findMilestoneRef,
  firstAcRef,
  firstMemberSpecRef,
  fixturePresent,
} from "./milestone-smoke-steps.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;

/** One MCP call that must succeed; its text payload. */
async function mcpText(tool: string, args: Record<string, unknown>): Promise<string> {
  const res = await callMcpTool(tool, args);
  expect(res.status).toBe(200);
  const text = mcpTextPayload(res.body);
  expect(res.body.result?.isError, text).toBeFalsy();
  return text;
}

describe.skipIf(!SMOKE_MCP_TOKEN)(`authed milestone sign-off smoke @ ${SMOKE_BASE_URL} (ns=${SMOKE_NAMESPACE})`, () => {
  /** The default list when the fixture is present; null when it is absent. */
  let list: string | null = null;

  beforeAll(async () => {
    // Guard rail (std-17 cl-39): never write outside an obvious throwaway namespace.
    if (!/smoke/i.test(SMOKE_NAMESPACE)) {
      throw new Error(
        `Refusing to run authed smoke writes against namespace "${SMOKE_NAMESPACE}" — ` +
          `it must be an obvious throwaway (contain "smoke"). Set SMOKE_NAMESPACE.`,
      );
    }
    const res = await callMcpTool("list", { of: "milestones", memex: SMOKE_NAMESPACE });
    const text = mcpTextPayload(res.body);
    if (res.status === 200 && fixturePresent(Boolean(res.body.result?.isError), text)) list = text;
  });

  // Runs only when the fixture is absent, so the skip is visible in the run by name.
  it(`fixture absent — ${SMOKE_MILESTONE_SKIP}`, (ctx) => {
    if (list !== null) ctx.skip();
    expect(list).toBeNull();
  });

  it("list({ of: 'milestones', stage: 'done' }) lists Done milestones only (spec-591)", async (ctx) => {
    if (list === null) ctx.skip();
    tagAc(AC(25));
    const text = await mcpText("list", { of: "milestones", memex: SMOKE_NAMESPACE, stage: "done" });
    expect(doneListProblems(text)).toEqual([]);
    expect(text).toContain(`"${SMOKE_DONE_MILESTONE_TITLE}"`);
  });

  it("milestone ac with covers sets the seeded smoke milestone AC's covering Spec (spec-591)", async (ctx) => {
    if (list === null) ctx.skip();
    tagAc(AC(16));
    const msRef = findMilestoneRef(list!, SMOKE_MILESTONE_TITLE);
    const detail = await mcpText("get", { ref: msRef });
    const acRef = firstAcRef(detail, msRef!);
    const specRef = firstMemberSpecRef(detail);
    expect(acRef, `${msRef} has no milestone AC`).not.toBeNull();
    expect(specRef, `${msRef} has no member Spec`).not.toBeNull();

    const reply = await mcpText("milestone", { verb: "ac", ref: acRef, covers: [specRef] });
    expect(coversReplyProblems(reply, acRef!, specRef!)).toEqual([]);
  });
});
