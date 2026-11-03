// spec-599 t-1 — the tag archive under the RESTRICTED `memex_app` role (std-36).
//
// Runs ONLY under vitest.rls.config.ts, where the Drizzle singleton connects as the
// RLS-subject role production uses. memex_app with no app.memex_id sees no tags,
// document_tags or milestones rows, so these cases prove the new reads and writes run
// under the named Memex's context: archiveTag / restoreTag find, stamp and guard the tag;
// deleteTag COUNTS the Specs carrying it (a count read with no context would be zero and
// the carried tag would be deleted); the reserved-name and not-applicable refusals read the
// archived row; the live and Spec reads keep and drop the right rows.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  TAG_ARCHIVED_NAME_RESERVED_CODE,
  TAG_CARRIED_BY_SPECS_CODE,
  TAG_MILESTONE_BOUND_CODE,
} from "@memex/shared";
import { db, runWithMemexId } from "../db/connection.js";
import { tags } from "../db/schema.js";
import { ValidationError } from "../types/errors.js";
import type { RequestCtx } from "./mutate.js";
import {
  applyTagString,
  archiveTag,
  createTag,
  deleteTag,
  listDocTags,
  listMemexTags,
  listMemexTagsWithCounts,
  removeTagFromDoc,
  restoreTag,
  setTagOnDoc,
} from "./tags.js";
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

let fx: MilestoneFixtureMemex;
let ctx: RequestCtx;
let seq = 0;

beforeAll(async () => {
  fx = await seedMilestoneMemex("tagarchrls");
  ctx = { actorUserId: fx.actor.id, channel: "rest_ui" };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

// async, so a returned query builder runs inside the context (as the fixtures do).
const inMemex = <T>(fn: () => PromiseLike<T>) => runWithMemexId(fx.memexId, async () => await fn());

async function readTag(id: string) {
  const [row] = await inMemex(() => db.select().from(tags).where(eq(tags.id, id)));
  return row;
}

async function code(op: Promise<unknown>): Promise<string | undefined> {
  const err = await op.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ValidationError);
  return (err as ValidationError).code;
}

describe("tag archive under memex_app", () => {
  it("archive and restore find, stamp and clear the tag under their own tenant context", async () => {
    tagAc(AC(3));
    const id = await seedTag(fx.memexId, `rls-arch-${++seq}`, "area");
    expect((await archiveTag(ctx, fx.memexId, id)).changed).toBe(true);
    expect(await readTag(id)).toMatchObject({ archivedByUserId: fx.actor.id, archivedByName: fx.actor.name });
    expect((await restoreTag(ctx, fx.memexId, id)).changed).toBe(true);
    expect(await readTag(id)).toMatchObject({ archivedAt: null, archivedByUserId: null, archivedByName: null });
  });

  it("the binding guard sees a milestone's tag under its own tenant context", async () => {
    tagAc(AC(3));
    const ms = await createMilestone(ctx, fx.memexId, {
      title: "RLS bound",
      ownerUserId: fx.actor.id,
      tag: { kind: "new", value: `rls-bound-${++seq}` },
    });
    expect(await code(archiveTag(ctx, fx.memexId, ms.tag.id))).toBe(TAG_MILESTONE_BOUND_CODE);
  });

  it("deleteTag counts the Specs carrying the tag under its own tenant context", async () => {
    tagAc(AC(8));
    const spec = await seedSpec(fx.memexId);
    const id = await seedTag(fx.memexId, `rls-carried-${++seq}`, "area");
    await linkTag(fx.memexId, id, [spec.id]);
    expect(await code(deleteTag(ctx, fx.memexId, id))).toBe(TAG_CARRIED_BY_SPECS_CODE);
    expect(await readTag(id)).toBeDefined();

    const typo = await seedTag(fx.memexId, `rls-typo-${++seq}`, "area");
    expect((await deleteTag(ctx, fx.memexId, typo)).removed).toBe(1);
  });

  it("a Spec keeps an archived tag, can drop it, and can't be given it", async () => {
    tagAc(AC(11));
    const [keeps, wants] = [await seedSpec(fx.memexId), await seedSpec(fx.memexId)];
    const value = `rls-kept-${++seq}`;
    const id = await seedTag(fx.memexId, value, "area");
    await linkTag(fx.memexId, id, [keeps.id]);
    await archiveTag(ctx, fx.memexId, id);
    const tag = await readTag(id);

    expect((await inMemex(() => listDocTags(fx.memexId, keeps.id))).map((t) => t.id)).toEqual([id]);
    expect(await code(setTagOnDoc(ctx, fx.memexId, wants.id, tag!))).toBe(TAG_ARCHIVED_NAME_RESERVED_CODE);
    expect(await code(inMemex(() => applyTagString(ctx, fx.memexId, wants.id, `area::${value}`)))).toBe(
      TAG_ARCHIVED_NAME_RESERVED_CODE,
    );
    expect((await removeTagFromDoc(ctx, fx.memexId, keeps.id, id)).removed).toBe(1);
  });

  it("the live read leaves archived tags out; the Manage-tags read lists them flagged", async () => {
    tagAc(AC(20));
    tagAc(AC(11));
    const live = await seedTag(fx.memexId, `rls-live-${++seq}`, "area");
    const gone = await seedTag(fx.memexId, `rls-gone-${++seq}`, "area");
    await archiveTag(ctx, fx.memexId, gone);

    const offered = (await inMemex(() => listMemexTags(fx.memexId))).map((t) => t.id);
    expect(offered).toContain(live);
    expect(offered).not.toContain(gone);
    const managed = await inMemex(() => listMemexTagsWithCounts(fx.memexId, { milestonesVisible: true }));
    expect(managed.find((t) => t.id === gone)?.archivedAt).toBeInstanceOf(Date);
  });

  it("createTag refuses an archived tag's name under the request's tenant context", async () => {
    tagAc(AC(12));
    const value = `rls-reserved-${++seq}`;
    const id = await seedTag(fx.memexId, value, "area");
    await archiveTag(ctx, fx.memexId, id);
    expect(await code(inMemex(() => createTag(ctx, fx.memexId, "area", value.toUpperCase())))).toBe(
      TAG_ARCHIVED_NAME_RESERVED_CODE,
    );
  });
});
