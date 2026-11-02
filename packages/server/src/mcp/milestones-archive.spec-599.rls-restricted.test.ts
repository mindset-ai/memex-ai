// spec-599 t-3 (dec-6; ac-14, ac-21) — the new MCP reads and writes under the RESTRICTED
// `memex_app` role.
//
// Runs ONLY under vitest.rls.config.ts, where the Drizzle singleton connects as the
// RLS-subject role production uses (std-36: ENABLE, never FORCE, so the owner suite
// bypasses RLS). An MCP call holds no tenant context of its own, so it proves:
//   - list({ of: 'milestones', archived: true }) and get on an archived ms-N read the
//     archived milestone under its Memex's own context, and another Memex's archived
//     milestone never shows;
//   - milestone(verb: 'restore') and tag(verb: 'archive' | 'restore') write under that
//     context, and another Memex's milestone and tag are untouched.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, runWithMemexId } from "../db/connection.js";
import { documents, tags } from "../db/schema.js";
import { createMcpServer } from "./tools.js";
import { memexSlugsById } from "./refs.js";
import type { RequestCtx } from "../services/mutate.js";
import { getOrCreateTag, setTagOnDoc } from "../services/tags.js";
import { archiveMilestone, createMilestone, startMilestone } from "../services/milestones/index.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-599/acs/ac-${n}`;

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;

const text = (r: ToolResult) => r.content.map((c) => c.text).join("\n");

async function mcpOk(userId: string, tool: string, args: Record<string, unknown>): Promise<string> {
  const registry = (createMcpServer(userId) as unknown as { _registeredTools: Registry })._registeredTools;
  const r = await registry[tool].handler(args, {} as unknown);
  expect(r.isError, text(r)).toBeFalsy();
  return text(r);
}

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;

/** An archived started milestone of `fx`, its ref and its Memex's `<ns>/<mx>`. */
async function archivedMilestone(fx: MilestoneFixtureMemex, label: string) {
  const ctx: RequestCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  const ms = await createMilestone(ctx, fx.memexId, {
    title: label,
    ownerUserId: fx.actor.id,
    targetDate: "2027-03-01",
    tag: { kind: "new", value: `${label}-${Date.now().toString(36)}` },
  });
  await linkTag(fx.memexId, ms.tag.id, [(await seedSpec(fx.memexId)).id]);
  await startMilestone(ctx, fx.memexId, ms.handle);
  await archiveMilestone(ctx, fx.memexId, ms.handle, "Shelved");
  const slugs = (await memexSlugsById(fx.memexId))!;
  const memex = `${slugs.namespace}/${slugs.memex}`;
  return { ms, memex, ref: `${memex}/milestones/${ms.handle}` };
}

const archivedAt = async (fx: MilestoneFixtureMemex, docId: string) =>
  (await runWithMemexId(fx.memexId, async () => db.select({ at: documents.archivedAt }).from(documents).where(eq(documents.id, docId))))[0].at;

beforeAll(async () => {
  a = await seedMilestoneMemex("s599t3rlsa");
  b = await seedMilestoneMemex("s599t3rlsb");
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-599 t-3 under memex_app", () => {
  it("list archived: true and get read an archived milestone in its own Memex only; restore writes there", async () => {
    tagAc(AC(14));
    tagAc(AC(21));
    const own = await archivedMilestone(a, "rls-archived");
    const other = await archivedMilestone(b, "rls-archived");
    const list = await mcpOk(a.actor.id, "list", { of: "milestones", memex: own.memex, archived: true });
    expect(list).toContain(`ref: ${own.ref} `);
    expect(list).not.toContain(other.ref);
    const got = await mcpOk(a.actor.id, "get", { ref: own.ref });
    expect(got.split("\n")[0]).toContain("Archived");
    await mcpOk(a.member.id, "milestone", { verb: "restore", ref: own.ref, reason: "Back" });
    expect(await archivedAt(a, own.ms.id)).toBeNull();
    expect(await archivedAt(b, other.ms.id)).not.toBeNull();
  });

  it("tag archive and restore write the tag in its own Memex; another Memex's same-named tag is untouched", async () => {
    tagAc(AC(21));
    const name = `rls-${Date.now().toString(36)}`;
    const ctxA: RequestCtx = { actorUserId: a.actor.id, channel: "rest_ui" };
    const ctxB: RequestCtx = { actorUserId: b.actor.id, channel: "rest_ui" };
    const tagA = await runWithMemexId(a.memexId, () => getOrCreateTag(ctxA, a.memexId, "area", name));
    const tagB = await runWithMemexId(b.memexId, () => getOrCreateTag(ctxB, b.memexId, "area", name));
    const spec = await seedSpec(a.memexId);
    await runWithMemexId(a.memexId, () => setTagOnDoc(ctxA, a.memexId, spec.id, tagA));
    const slugs = (await memexSlugsById(a.memexId))!;
    const memex = `${slugs.namespace}/${slugs.memex}`;
    await mcpOk(a.actor.id, "tag", { verb: "archive", memex, tag: `area::${name}` });
    const rowA = (await runWithMemexId(a.memexId, async () => db.select().from(tags).where(eq(tags.id, tagA.id))))[0];
    const rowB = (await runWithMemexId(b.memexId, async () => db.select().from(tags).where(eq(tags.id, tagB.id))))[0];
    expect(rowA.archivedByUserId).toBe(a.actor.id);
    expect(rowB.archivedAt).toBeNull();
    await mcpOk(a.actor.id, "tag", { verb: "restore", memex, tag: `area::${name}` });
  });
});
