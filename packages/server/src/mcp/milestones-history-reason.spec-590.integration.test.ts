// spec-590 t-25 — a reason added later reads over MCP without ever showing an id.
//
// The REST history read returns each event's id (the page addresses an event by it) and
// who added a reason later, and when. The MCP get on a milestone and get(view:'history')
// render events as lines: they show the reason and who added it, and still carry no
// UUID (std-10). There is no MCP verb for adding a reason (t-25: reasons are added on
// the page), so the tool list is untouched.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { milestoneEvents } from "../db/schema.js";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import { setTagOnDoc } from "../services/tags.js";
import { addScopeChangeReason, createMilestone, findMilestone } from "../services/milestones/index.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  seedSpec,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

const AC_48 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-48";
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

async function call(userId: string, tool: string, args: Record<string, unknown>): Promise<ToolResult> {
  const tools = (createMcpServer(userId) as unknown as { _registeredTools: Registry })._registeredTools;
  return tools[tool].handler(args, {} as unknown);
}

const text = (r: ToolResult) => r.content.map((c) => c.text).join("\n");

let fx: MilestoneFixtureMemex;
let msRef: string;

beforeAll(async () => {
  fx = await seedMilestoneMemex("s590t25mcp");
  const slugs = (await memexSlugsById(fx.memexId))!;
  const tagger = { actorUserId: fx.actor.id, channel: "mcp" as const };
  const ms = await createMilestone(tagger, fx.memexId, {
    title: "Reasons over MCP",
    ownerUserId: fx.actor.id,
    tag: { kind: "new", value: "reasons-mcp" },
  });
  msRef = `${slugs.namespace}/${slugs.memex}/milestones/${ms.handle}`;
  const spec = await seedSpec(fx.memexId);
  const head = await findMilestone(fx.memexId, ms.handle);
  await setTagOnDoc(tagger, fx.memexId, spec.id, head.tag, fx.actor.id);
  const [joined] = await db
    .select()
    .from(milestoneEvents)
    .where(eq(milestoneEvents.milestoneId, ms.id))
    .orderBy(asc(milestoneEvents.createdAt))
    .then((rows) => rows.filter((r) => r.kind === "spec_joined"));
  await addScopeChangeReason({ actorUserId: fx.member.id, channel: "rest_ui" }, fx.memexId, ms.handle, joined.id, "Explained later");
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-590 t-25: a reason added later, over MCP", () => {
  it("get and get(view:'history') show the reason and who added it later, and no UUID (std-10)", async () => {
    tagAc(AC_48);
    for (const args of [{ ref: msRef }, { ref: msRef, view: "history" }]) {
      const r = await call(fx.actor.id, "get", args);
      const t = text(r);
      expect(r.isError, t).toBeFalsy();
      expect(t).not.toMatch(UUID_RE);
      const line = t.split("\n").find((l) => l.includes("Spec joined"));
      expect(line, t).toContain(`by ${fx.actor.name} (mcp)`);
      expect(line).toContain(`reason: "Explained later" (added later by ${fx.member.name})`);
    }
  });

  it("a reason with line breaks stays on its one history line, whether given at the move or added later", async () => {
    tagAc(AC_48);
    const tagger = { actorUserId: fx.actor.id, channel: "mcp" as const };
    const ms = await createMilestone(tagger, fx.memexId, {
      title: "Multi-line reasons",
      ownerUserId: fx.actor.id,
      tag: { kind: "new", value: "reasons-multiline" },
    });
    const ref = msRef.replace(/ms-\d+$/, ms.handle);
    const head = await findMilestone(fx.memexId, ms.handle);
    const given = await seedSpec(fx.memexId);
    await setTagOnDoc(tagger, fx.memexId, given.id, head.tag, fx.actor.id, { reason: "line one\nline two" });
    const later = await seedSpec(fx.memexId);
    await setTagOnDoc(tagger, fx.memexId, later.id, head.tag, fx.actor.id);
    const [reasonless] = await db
      .select()
      .from(milestoneEvents)
      .where(eq(milestoneEvents.milestoneId, ms.id))
      .then((rows) => rows.filter((r) => r.kind === "spec_joined" && r.reason === null));
    const multiLine = "first\r\n\r\nsecond\rthird";
    await addScopeChangeReason(
      { actorUserId: fx.member.id, channel: "rest_ui" },
      fx.memexId,
      ms.handle,
      reasonless.id,
      multiLine,
    );
    // What is stored does not change: the line breaks stay on the row.
    const [stored] = await db.select().from(milestoneEvents).where(eq(milestoneEvents.id, reasonless.id));
    expect(stored.reason).toBe(multiLine);

    for (const args of [{ ref }, { ref, view: "history" }]) {
      const t = text(await call(fx.actor.id, "get", args));
      const lines = t.split("\n");
      expect(lines.filter((l) => l.includes("Spec joined")), t).toHaveLength(2);
      expect(t).toContain(`reason: "line one line two"`);
      expect(t).toContain(`reason: "first second third" (added later by ${fx.member.name})`);
      expect(t).not.toContain("\r");
      expect(lines.some((l) => /^(line two|second|third)/.test(l)), t).toBe(false);
    }
  });
});
