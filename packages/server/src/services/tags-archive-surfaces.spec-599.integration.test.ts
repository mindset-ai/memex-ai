// spec-599 t-1 (review follow-up) — an archived tag at the surfaces that reach the tag
// service from outside it:
//   - ac-12: creating a milestone that binds an EXISTING archived tag is refused, by tag id
//     (the web's New milestone dialog) and by name over MCP (`milestone` create resolves
//     the name with findTagCI, which finds archived tags). Bound to a live milestone, an
//     archived tag could be neither restored on its own nor joined.
//   - ac-8: `tag_delete` over MCP refuses a tag Specs carry, with the count and the agent's
//     next step (archive it), and deletes nothing.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { TAG_ARCHIVED_NAME_RESERVED_CODE } from "@memex/shared";
import { db, runWithMemexId } from "../db/connection.js";
import { documentTags, milestones, tags } from "../db/schema.js";
import { ValidationError } from "../types/errors.js";
import { createMcpServer } from "../mcp/tools.js";
import { memexSlugsById } from "../mcp/refs.js";
import type { RequestCtx } from "./mutate.js";
import { archiveTag } from "./tags.js";
import { createMilestone } from "./milestones/index.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  seedTag,
  type MilestoneFixtureMemex,
} from "./milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-599/acs/ac-${n}`;

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

async function call(userId: string, tool: string, args: Record<string, unknown>): Promise<ToolResult> {
  const registry = (createMcpServer(userId) as unknown as { _registeredTools: Registry })._registeredTools;
  return registry[tool].handler(args, {} as unknown);
}
const text = (r: ToolResult) => r.content.map((c) => c.text).join("\n");

let fx: MilestoneFixtureMemex;
let ctx: RequestCtx;
let memex: string;
let actorEmail: string;
let seq = 0;

beforeAll(async () => {
  fx = await seedMilestoneMemex("tagarchsurf");
  ctx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  const slugs = await memexSlugsById(fx.memexId);
  if (!slugs) throw new Error("fixture memex has no slugs");
  memex = `${slugs.namespace}/${slugs.memex}`;
  const user = await db.query.users.findFirst({ where: (u, { eq: e }) => e(u.id, fx.actor.id) });
  actorEmail = user!.email;
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

async function archivedGroupTag(): Promise<{ id: string; value: string }> {
  const value = `archived-bind-${++seq}`;
  const id = await seedTag(fx.memexId, value, "milestone");
  await archiveTag(ctx, fx.memexId, id);
  return { id, value };
}

async function milestoneCount(): Promise<number> {
  const rows = await runWithMemexId(fx.memexId, async () =>
    db.select({ id: milestones.documentId }).from(milestones).where(eq(milestones.memexId, fx.memexId)),
  );
  return rows.length;
}

describe("ac-12: a new milestone can't take an archived tag", () => {
  it("by tag id (the New milestone dialog's existing-tag path): refused, restore first; nothing created", async () => {
    tagAc(AC(12));
    const tag = await archivedGroupTag();
    const before = await milestoneCount();
    const err = await createMilestone(ctx, fx.memexId, {
      title: "Takes an archived tag",
      ownerUserId: fx.actor.id,
      tag: { kind: "existing", tagId: tag.id },
    }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).code).toBe(TAG_ARCHIVED_NAME_RESERVED_CODE);
    expect((err as ValidationError).message).toContain(`milestone::${tag.value}`);
    expect((err as ValidationError).message).toMatch(/Restore it first/);
    expect(await milestoneCount()).toBe(before);
  });

  it("by name over MCP (`milestone` create resolves the name case-insensitively): refused", async () => {
    tagAc(AC(12));
    const tag = await archivedGroupTag();
    const before = await milestoneCount();
    const r = await call(fx.actor.id, "milestone", {
      verb: "create",
      memex,
      title: "Takes an archived tag by name",
      owner: actorEmail,
      tag: { kind: "existing", value: `MILESTONE::${tag.value.toUpperCase()}` },
    });
    expect(r.isError, text(r)).toBe(true);
    expect(text(r)).toMatch(/is archived/);
    expect(text(r)).toMatch(/Restore it first/);
    expect(await milestoneCount()).toBe(before);
    const [row] = await runWithMemexId(fx.memexId, async () => db.select().from(tags).where(eq(tags.id, tag.id)));
    expect(row!.archivedAt).toBeInstanceOf(Date);
  });
});

describe("ac-8: tag_delete over MCP", () => {
  it("refuses a tag Specs carry with the count and the next step, archive; nothing is removed", async () => {
    tagAc(AC(8));
    const value = `mcp-carried-${++seq}`;
    const id = await seedTag(fx.memexId, value, "area");
    const specs = [await seedSpec(fx.memexId), await seedSpec(fx.memexId)];
    await linkTag(fx.memexId, id, specs.map((s) => s.id));

    const r = await call(fx.actor.id, "tag_delete", { memex, tag: `area::${value}` });
    expect(r.isError, text(r)).toBe(true);
    expect(text(r)).toContain("2 Specs carry it");
    expect(text(r)).toContain("Archive it instead");
    // spec-599 t-3: the next step names the verb now that it exists.
    expect(text(r)).toContain(`Next step: tag(verb: "archive", tag: "area::${value}").`);
    const links = await runWithMemexId(fx.memexId, async () =>
      db.select().from(documentTags).where(eq(documentTags.tagId, id)),
    );
    expect(links).toHaveLength(2);
  });

  it("still deletes a tag no Spec carries, and says so without a Spec count", async () => {
    tagAc(AC(8));
    const value = `mcp-typo-${++seq}`;
    const id = await seedTag(fx.memexId, value, "area");
    const r = await call(fx.actor.id, "tag_delete", { memex, tag: `area::${value}` });
    expect(r.isError, text(r)).toBeFalsy();
    expect(text(r)).toContain(`Deleted tag area::${value}.`);
    const rows = await runWithMemexId(fx.memexId, async () => db.select().from(tags).where(eq(tags.id, id)));
    expect(rows).toHaveLength(0);
  });
});
