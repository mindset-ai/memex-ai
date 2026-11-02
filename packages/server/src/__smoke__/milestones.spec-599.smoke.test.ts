// Post-deploy smoke — AUTHED: a milestone is archived with its tag and restored, and a tag
// no milestone holds is archived and restored on its own (spec-599 t-6, std-17).
//
// Over the LIVE `/mcp` endpoint, in the throwaway smoke Memex only:
//   1. On the archive fixture (SMOKE_ARCHIVE_MILESTONE_TITLE, Plan, no Specs):
//      `milestone archive` with a reason → it leaves list({ of: 'milestones' }) and
//      list({ of: 'milestones', archived: true }) names it with its archive line → `get`
//      opens with that line → a write on it (`milestone update` title) is refused "ms-N is
//      archived. Restore it to change it." → `milestone restore` with a reason brings it back
//      in Plan at the bottom of the ranking → it is in the live list again.
//   2. On the tag fixture (SMOKE_ARCHIVE_TAG): `tag archive` → `tag restore`.
// Each check leaves its fixture as found (live), so every run is the same. Each run adds
// history to the milestone fixture (archived, restored, a rank change): the cost of proving
// the path on the deployed image, as spec-593's scope rows are. A run cut short in between
// is put right by the next seed, which restores whichever fixture it left archived; until
// then this file restores a fixture it finds archived before it starts.
//
// THE FIXTURE is provisioned by seed-smoke.ts (db/seed-smoke-milestones.ts), idempotent by
// title. Absent, the checks skip and the companion test runs instead, its title saying why
// (std-26: a credentialled tier may skip, it must not pass by accident). Present, every wrong
// reply is red.
//
// The parsing and reply shapes live in milestone-smoke-steps.ts; these exact calls are
// replayed offline against the real MCP rendering by
// mcp/milestone-smoke-steps.spec-599.integration.test.ts. The tier skips cleanly when
// SMOKE_MCP_TOKEN is absent, like every authed smoke.

import { describe, it, expect, beforeAll } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { SMOKE_BASE_URL, SMOKE_MCP_TOKEN, SMOKE_NAMESPACE, callMcpTool, mcpTextPayload } from "./smoke-env.js";
import {
  SMOKE_ARCHIVE_MILESTONE_TITLE,
  SMOKE_ARCHIVE_REASON,
  SMOKE_ARCHIVE_SKIP,
  SMOKE_ARCHIVE_TAG,
  SMOKE_RESTORE_REASON,
  archiveReplyProblems,
  archivedListProblems,
  archivedReadProblems,
  archivedRefusalProblems,
  findMilestoneRef,
  restoreReplyProblems,
  tagArchiveReplyProblems,
  tagRestoreReplyProblems,
} from "./milestone-smoke-steps.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-599/acs/ac-${n}`;

/** One MCP call that must succeed; its text payload. */
async function mcpText(tool: string, args: Record<string, unknown>): Promise<string> {
  const res = await callMcpTool(tool, args);
  expect(res.status).toBe(200);
  const text = mcpTextPayload(res.body);
  expect(res.body.result?.isError, text).toBeFalsy();
  return text;
}

/** One MCP call that must be refused; its text payload. */
async function mcpRefusal(tool: string, args: Record<string, unknown>): Promise<string> {
  const res = await callMcpTool(tool, args);
  expect(res.status).toBe(200);
  const text = mcpTextPayload(res.body);
  expect(res.body.result?.isError, text).toBe(true);
  return text;
}

describe.skipIf(!SMOKE_MCP_TOKEN)(`authed milestone and tag archive smoke @ ${SMOKE_BASE_URL} (ns=${SMOKE_NAMESPACE})`, () => {
  /** The archive fixture's ref, live, or null when it is not provisioned. */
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
    msRef = findMilestoneRef(mcpTextPayload(res.body), SMOKE_ARCHIVE_MILESTONE_TITLE);
    if (msRef !== null) return;
    // A run cut short after its archive: restore the fixture before starting.
    const archived = await callMcpTool("list", { of: "milestones", memex: SMOKE_NAMESPACE, archived: true });
    if (archived.status !== 200 || archived.body.result?.isError) return;
    const left = mcpTextPayload(archived.body)
      .split("\n")
      .find((l) => l.includes(` "${SMOKE_ARCHIVE_MILESTONE_TITLE}" · `));
    const ref = left ? /^- ref: (\S+) /.exec(left)?.[1] : undefined;
    if (!ref) return;
    const restored = await callMcpTool("milestone", { verb: "restore", ref, reason: SMOKE_RESTORE_REASON });
    if (restored.status === 200 && !restored.body.result?.isError) msRef = ref;
  });

  // Runs only when the fixture is absent, so the skip is visible in the run by name.
  it(`archive fixture absent — ${SMOKE_ARCHIVE_SKIP}`, (ctx) => {
    if (msRef !== null) ctx.skip();
    expect(msRef).toBeNull();
  });

  it("a milestone archived with a reason is found only with archived: true, read-only, and restored with its tag (spec-599)", async (ctx) => {
    if (msRef === null) ctx.skip();
    tagAc(AC(6));
    tagAc(AC(1));
    tagAc(AC(4));
    const ref = msRef!;
    const handle = ref.split("/").at(-1);

    expect(archiveReplyProblems(await mcpText("milestone", { verb: "archive", ref, reason: SMOKE_ARCHIVE_REASON }), ref)).toEqual([]);
    expect(findMilestoneRef(await mcpText("list", { of: "milestones", memex: SMOKE_NAMESPACE }), SMOKE_ARCHIVE_MILESTONE_TITLE)).toBeNull();
    const archivedList = await mcpText("list", { of: "milestones", memex: SMOKE_NAMESPACE, archived: true });
    expect(archivedListProblems(archivedList, ref, SMOKE_ARCHIVE_MILESTONE_TITLE, SMOKE_ARCHIVE_REASON)).toEqual([]);
    expect(archivedReadProblems(await mcpText("get", { ref }), ref, SMOKE_ARCHIVE_REASON)).toEqual([]);
    const refused = await mcpRefusal("milestone", { verb: "update", ref, title: SMOKE_ARCHIVE_MILESTONE_TITLE });
    expect(archivedRefusalProblems(refused, ref), `${handle} refused`).toEqual([]);

    expect(restoreReplyProblems(await mcpText("milestone", { verb: "restore", ref, reason: SMOKE_RESTORE_REASON }), ref, "Plan")).toEqual([]);
    expect(findMilestoneRef(await mcpText("list", { of: "milestones", memex: SMOKE_NAMESPACE }), SMOKE_ARCHIVE_MILESTONE_TITLE)).toBe(ref);
  });

  it("a tag no milestone holds is archived and restored on its own (spec-599)", async (ctx) => {
    if (msRef === null) ctx.skip();
    tagAc(AC(6));
    tagAc(AC(3));
    const archived = await mcpText("tag", { verb: "archive", memex: SMOKE_NAMESPACE, tag: SMOKE_ARCHIVE_TAG });
    expect(tagArchiveReplyProblems(archived, SMOKE_ARCHIVE_TAG)).toEqual([]);
    const restored = await mcpText("tag", { verb: "restore", memex: SMOKE_NAMESPACE, tag: SMOKE_ARCHIVE_TAG });
    expect(tagRestoreReplyProblems(restored, SMOKE_ARCHIVE_TAG)).toEqual([]);
  });
});
