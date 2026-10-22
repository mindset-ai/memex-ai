// spec-591 t-5 (dec-8; ac-19, ac-31) — a member Spec's archive and restore read over MCP.
//
// get on a milestone and get(view:'history') render each history event as one line. A
// member Spec archived by any route (won't do at sign-off is an archive marked so) and
// restored reads as words with who, how and the reason, and carries no UUID (std-10).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import { setTagOnDoc } from "../services/tags.js";
import { archiveDoc, restoreDoc } from "../services/documents.js";
import { createMilestone, findMilestone } from "../services/milestones/index.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  seedSpec,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

const AC_19 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-19";
const AC_31 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-31";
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
let archivedHandle: string;
let wontDoHandle: string;

beforeAll(async () => {
  fx = await seedMilestoneMemex("s591t5mcp");
  const slugs = (await memexSlugsById(fx.memexId))!;
  const ctx = { actorUserId: fx.actor.id, channel: "rest_ui" as const };
  const ms = await createMilestone(ctx, fx.memexId, {
    title: "Archives over MCP",
    ownerUserId: fx.actor.id,
    tag: { kind: "new", value: "archives-mcp" },
  });
  msRef = `${slugs.namespace}/${slugs.memex}/milestones/${ms.handle}`;
  const head = await findMilestone(fx.memexId, ms.handle);
  const archived = await seedSpec(fx.memexId);
  const wontDo = await seedSpec(fx.memexId);
  archivedHandle = archived.handle;
  wontDoHandle = wontDo.handle;
  await setTagOnDoc(ctx, fx.memexId, archived.id, head.tag, fx.actor.id);
  await setTagOnDoc(ctx, fx.memexId, wontDo.id, head.tag, fx.actor.id);
  await archiveDoc(fx.memexId, archived.id, ctx, "Folded into\nanother Spec");
  await restoreDoc(fx.memexId, archived.id, ctx);
  await archiveDoc(fx.memexId, wontDo.id, ctx, "Out of scope", { via: "wont_do" });
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-591 t-5: a member Spec's archive and restore, over MCP", () => {
  it("get and get(view:'history') name the archive, won't do and the restore, with who, how and why", async () => {
    tagAc(AC_19);
    tagAc(AC_31);
    for (const args of [{ ref: msRef }, { ref: msRef, view: "history" }]) {
      const r = await call(fx.actor.id, "get", args);
      const t = text(r);
      expect(r.isError, t).toBeFalsy();
      expect(t).not.toMatch(UUID_RE);
      const lines = t.split("\n");
      const archived = lines.find((l) => l.includes("Spec archived") && l.includes(archivedHandle));
      expect(archived, t).toBeDefined();
      expect(archived).not.toContain("(won't do)");
      expect(archived).toContain(`by ${fx.actor.name} (rest_ui)`);
      expect(archived).toContain('reason: "Folded into another Spec"');
      const wontDo = lines.find((l) => l.includes("Spec archived") && l.includes(wontDoHandle));
      expect(wontDo, t).toContain("(won't do)");
      expect(wontDo).toContain('reason: "Out of scope"');
      const restored = lines.find((l) => l.includes("Spec restored") && l.includes(archivedHandle));
      expect(restored, t).toContain(", a member again");
      expect(restored).toContain(`by ${fx.actor.name} (rest_ui)`);
    }
  });
});
