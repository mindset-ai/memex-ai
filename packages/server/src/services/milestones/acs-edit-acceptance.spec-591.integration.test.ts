// spec-591 t-19 (dec-14, ac-38) — editing the statement of an accepted milestone AC
// withdraws its acceptance, in the same transaction as the edit. Asserted through the
// real entry points: editMilestoneAc (the REST route's and MCP's one write path) and the
// MCP `milestone ac` verb, driven through createMcpServer's registered handler:
//   - a changed statement on an accepted AC clears the four acceptance columns and
//     writes ONE ac_acceptance_withdrawn row, the previous acceptance in from_value (the
//     acceptance.ts shape, dec-8) and the reason "statement edited", attributed to the
//     editor's actor and channel (std-32); the reply says so;
//   - the same statement (after the edit's own trimming, with CRLF / CR line endings
//     read as LF) keeps the acceptance and writes no row; an edit of an unaccepted AC
//     writes no row either; after a withdrawing edit the AC reads as Open.
// Each test seeds its own milestone (std-37).
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../../db/connection.js";
import { milestoneAcs, milestoneEvents } from "../../db/schema.js";
import type { RequestCtx } from "../mutate.js";
import { createMcpServer } from "../../mcp/tools.js";
import { memexSlugsById } from "../../mcp/refs.js";
import { editMilestoneAc } from "./acs.js";
import { setMilestoneAcAcceptance } from "./acceptance.js";
import { getMilestone } from "./reads.js";
import { ACCEPTANCE_WITHDRAWN_BY_EDIT_TEXT, STATEMENT_EDITED_REASON } from "./text.js";
import { cleanupMilestoneFixtures, seedMilestoneMemex, type MilestoneFixtureMemex } from "./__test__/fixtures.js";
import {
  seedAcceptanceMilestone,
  startAcceptanceMilestone,
  type AcceptanceFixture,
} from "./__test__/acceptance-fixtures.js";

const AC38 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-38";

let fx: MilestoneFixtureMemex;
let pageCtx: RequestCtx;
let memberMcpCtx: RequestCtx;

beforeAll(async () => {
  fx = await seedMilestoneMemex("s591t19");
  pageCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  memberMcpCtx = { actorUserId: fx.member.id, channel: "mcp" };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

async function acRow(ms: AcceptanceFixture) {
  const [row] = await db.select().from(milestoneAcs).where(eq(milestoneAcs.id, ms.acId));
  return row;
}

async function withdrawals(ms: AcceptanceFixture) {
  return db
    .select()
    .from(milestoneEvents)
    .where(eq(milestoneEvents.milestoneId, ms.milestoneId))
    .orderBy(asc(milestoneEvents.createdAt), asc(milestoneEvents.id))
    .then((rows) => rows.filter((r) => r.kind === "ac_acceptance_withdrawn"));
}

/** A milestone whose one AC a person accepted on the page, with an exception and a note. */
async function acceptedMilestone(label: string): Promise<AcceptanceFixture> {
  const ms = await seedAcceptanceMilestone(fx, label);
  // spec-608 t-1: ACs are accepted once the milestone has started.
  await startAcceptanceMilestone(fx, ms);
  await setMilestoneAcAcceptance(pageCtx, fx.memexId, ms.handle, ms.seq, {
    kind: "accept",
    exception: "Amex lands next quarter",
    note: "Checked with the finance team.",
  });
  return ms;
}

describe("editMilestoneAc on an accepted AC (dec-14)", () => {
  it("a changed statement clears the acceptance and writes one withdrawal row with the reason", async () => {
    tagAc(AC38);
    const ms = await acceptedMilestone("changed");
    const before = await acRow(ms);
    expect(before.acceptedAt).not.toBeNull();

    const edited = await editMilestoneAc(memberMcpCtx, fx.memexId, ms.handle, ms.seq, "Customers can pay by card or bank");

    expect(edited.acceptanceWithdrawn).toBe(true);
    expect(edited.statement).toBe("Customers can pay by card or bank");
    const after = await acRow(ms);
    expect(after).toMatchObject({ acceptedAt: null, acceptedBy: null, exception: null, note: null });
    expect(after.statement).toBe("Customers can pay by card or bank");
    // The read surface every page and tool renders says Open.
    const detail = await getMilestone(fx.memexId, ms.milestoneId);
    const view = detail!.acs.find((a) => a.seq === ms.seq)!;
    expect(view).toMatchObject({ acceptance: "open", acceptanceLabel: "Open", acceptedAt: null });

    const rows = await withdrawals(ms);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      reason: STATEMENT_EDITED_REASON,
      actorUserId: fx.member.id,
      actorName: fx.member.name,
      channel: "mcp",
      toValue: null,
    });
    // The acceptance.ts shape: the AC, its PREVIOUS statement and all four values.
    expect(rows[0].fromValue).toEqual({
      ac: `ac-${ms.seq}`,
      seq: ms.seq,
      statement: "Customers can pay by card",
      acceptedBy: fx.actor.name,
      acceptedAt: before.acceptedAt!.toISOString(),
      exception: "Amex lands next quarter",
      note: "Checked with the finance team.",
    });
  });

  it("the same statement (after trimming) keeps the acceptance and writes no withdrawal", async () => {
    tagAc(AC38);
    const ms = await acceptedMilestone("same");
    const before = await acRow(ms);

    const edited = await editMilestoneAc(pageCtx, fx.memexId, ms.handle, ms.seq, "  Customers can pay by card \n");

    expect(edited.acceptanceWithdrawn).toBe(false);
    const after = await acRow(ms);
    expect(after).toMatchObject({
      acceptedAt: before.acceptedAt,
      acceptedBy: before.acceptedBy,
      exception: "Amex lands next quarter",
      note: "Checked with the finance team.",
    });
    expect(await withdrawals(ms)).toHaveLength(0);
  });

  it("an edit that differs only in line endings (CRLF or CR) keeps the acceptance", async () => {
    tagAc(AC38);
    const ms = await seedAcceptanceMilestone(fx, "crlf");
    // spec-608 t-1: ACs are accepted once the milestone has started.
    await startAcceptanceMilestone(fx, ms);
    await editMilestoneAc(pageCtx, fx.memexId, ms.handle, ms.seq, "Customers can pay by card\nReceipts are emailed");
    await setMilestoneAcAcceptance(pageCtx, fx.memexId, ms.handle, ms.seq, { kind: "accept" });
    const before = await acRow(ms);

    for (const statement of ["Customers can pay by card\r\nReceipts are emailed\r\n", "Customers can pay by card\rReceipts are emailed"]) {
      const edited = await editMilestoneAc(pageCtx, fx.memexId, ms.handle, ms.seq, statement);
      expect(edited.acceptanceWithdrawn, JSON.stringify(statement)).toBe(false);
      expect(edited.statement).toBe("Customers can pay by card\nReceipts are emailed");
    }
    const after = await acRow(ms);
    expect(after.acceptedAt).toEqual(before.acceptedAt);
    expect(await withdrawals(ms)).toHaveLength(0);
  });

  it("an edit of an unaccepted AC writes no withdrawal", async () => {
    tagAc(AC38);
    const ms = await seedAcceptanceMilestone(fx, "unaccepted");

    const edited = await editMilestoneAc(pageCtx, fx.memexId, ms.handle, ms.seq, "Customers can pay by bank transfer");

    expect(edited.acceptanceWithdrawn).toBe(false);
    expect((await acRow(ms)).statement).toBe("Customers can pay by bank transfer");
    expect(await withdrawals(ms)).toHaveLength(0);
  });
});

// ── MCP: milestone ac with statement on an AC ref ───────────────────────────

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

const mcpAc = (userId: string, ref: string, statement: string): Promise<ToolResult> =>
  (createMcpServer(userId) as unknown as { _registeredTools: Registry })._registeredTools.milestone.handler(
    { verb: "ac", ref, statement },
    {},
  );
const text = (r: ToolResult) => r.content.map((c) => c.text).join("\n");

describe("MCP milestone ac edit of an accepted AC (dec-14)", () => {
  it("the reply says the acceptance was withdrawn; an unchanged statement's reply does not", async () => {
    tagAc(AC38);
    const slugs = (await memexSlugsById(fx.memexId))!;
    const ms = await acceptedMilestone("mcp");
    const acRef = `${slugs.namespace}/${slugs.memex}/milestones/${ms.handle}/acs/ac-${ms.seq}`;

    const same = await mcpAc(fx.member.id, acRef, "Customers can pay by card");
    expect(same.isError, text(same)).toBeFalsy();
    expect(text(same)).not.toContain(ACCEPTANCE_WITHDRAWN_BY_EDIT_TEXT);

    const changed = await mcpAc(fx.member.id, acRef, "Customers can pay by card, online");
    expect(changed.isError, text(changed)).toBeFalsy();
    expect(text(changed)).toContain(`${acRef} edited`);
    expect(text(changed)).toContain(ACCEPTANCE_WITHDRAWN_BY_EDIT_TEXT);

    const rows = await withdrawals(ms);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ channel: "mcp", actorUserId: fx.member.id, reason: STATEMENT_EDITED_REASON });
    expect((await acRow(ms)).acceptedAt).toBeNull();
  });
});
