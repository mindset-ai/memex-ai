// spec-599 t-1 — dec-2 (ac-12): an archived tag's name stays reserved. Creating a tag whose
// scope and value match an archived tag's, case-insensitively, is refused with exactly
// "An archived tag has this name: restore it or choose another." and
// TAG_ARCHIVED_NAME_RESERVED_CODE, from every creation path: createTag, the implicit
// creation in getOrCreateTag / applyTagString / applyTagStrings, renameTag, and a milestone
// created with a new tag. tags_memex_scope_value_ci_unique is unchanged, and restore
// always works.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { TAG_ARCHIVED_NAME_RESERVED_CODE } from "@memex/shared";
import { db } from "../db/connection.js";
import { documents, tags } from "../db/schema.js";
import { ValidationError } from "../types/errors.js";
import type { RequestCtx } from "./mutate.js";
import {
  applyTagString,
  applyTagStrings,
  archiveTag,
  createTag,
  getOrCreateTag,
  renameTag,
  restoreTag,
} from "./tags.js";
import { createMilestone } from "./milestones/index.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  seedSpec,
  seedTag,
  type MilestoneFixtureMemex,
} from "./milestones/__test__/fixtures.js";

const AC_12 = "mindset-prod/memex-building-itself/specs/spec-599/acs/ac-12";
const RESERVED = "An archived tag has this name: restore it or choose another.";

let fx: MilestoneFixtureMemex;
let ctx: RequestCtx;
let seq = 0;

beforeAll(async () => {
  fx = await seedMilestoneMemex("tagres599");
  ctx = { actorUserId: fx.actor.id, channel: "rest_ui" };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

/** An archived tag `scope::value`, the value lower-case so a case variant is upper-case. */
async function archived(scope = "area"): Promise<{ id: string; scope: string; value: string }> {
  const value = `reserved-${++seq}`;
  const id = await seedTag(fx.memexId, value, scope);
  await archiveTag(ctx, fx.memexId, id);
  return { id, scope, value };
}

async function expectReserved(op: Promise<unknown>): Promise<void> {
  const err = await op.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ValidationError);
  expect((err as ValidationError).message).toBe(RESERVED);
  expect((err as ValidationError).code).toBe(TAG_ARCHIVED_NAME_RESERVED_CODE);
}

async function tagsNamed(scope: string, value: string): Promise<number> {
  const rows = await db
    .select({ id: tags.id })
    .from(tags)
    .where(
      and(
        eq(tags.memexId, fx.memexId),
        sql`lower(${tags.scope}) = lower(${scope})`,
        sql`lower(${tags.value}) = lower(${value})`,
      ),
    );
  return rows.length;
}

describe("ac-12: an archived tag's name is reserved on every creation path", () => {
  it("createTag, exact and case variant", async () => {
    tagAc(AC_12);
    const t = await archived();
    await expectReserved(createTag(ctx, fx.memexId, t.scope, t.value));
    await expectReserved(createTag(ctx, fx.memexId, t.scope.toUpperCase(), t.value.toUpperCase()));
    expect(await tagsNamed(t.scope, t.value)).toBe(1);
  });

  it("a flat tag's name, too", async () => {
    tagAc(AC_12);
    const value = `flat-reserved-${++seq}`;
    const [row] = await db.insert(tags).values({ memexId: fx.memexId, scope: null, value }).returning();
    await archiveTag(ctx, fx.memexId, row!.id);
    await expectReserved(createTag(ctx, fx.memexId, null, value.toUpperCase()));
  });

  it("the implicit creation when a Spec is tagged: getOrCreateTag, applyTagString, applyTagStrings", async () => {
    tagAc(AC_12);
    const t = await archived();
    const spec = await seedSpec(fx.memexId);
    const variant = `${t.scope.toUpperCase()}::${t.value.toUpperCase()}`;
    await expectReserved(getOrCreateTag(ctx, fx.memexId, t.scope, t.value.toUpperCase()));
    await expectReserved(applyTagString(ctx, fx.memexId, spec.id, variant));
    await expectReserved(applyTagStrings(ctx, fx.memexId, spec.id, [variant]));
    expect(await tagsNamed(t.scope, t.value)).toBe(1);
  });

  it("renaming another tag onto the archived name", async () => {
    tagAc(AC_12);
    const t = await archived();
    const otherId = await seedTag(fx.memexId, `rename-me-${++seq}`, "area");
    await expectReserved(renameTag(ctx, fx.memexId, otherId, t.scope, t.value.toUpperCase()));
  });

  it("creating a milestone with a new tag whose name an archived milestone-group tag holds", async () => {
    tagAc(AC_12);
    const t = await archived("milestone");
    const before = await db.select({ id: documents.id }).from(documents).where(eq(documents.memexId, fx.memexId));
    await expectReserved(
      createMilestone(ctx, fx.memexId, {
        title: "Reserved",
        ownerUserId: fx.actor.id,
        tag: { kind: "new", value: t.value.toUpperCase() },
      }),
    );
    const after = await db.select({ id: documents.id }).from(documents).where(eq(documents.memexId, fx.memexId));
    expect(after).toHaveLength(before.length);
  });

  it("restore always works, and the name is usable again once restored", async () => {
    tagAc(AC_12);
    const t = await archived();
    const restored = await restoreTag(ctx, fx.memexId, t.id);
    expect(restored.tag.archivedAt).toBeNull();
    const spec = await seedSpec(fx.memexId);
    expect((await applyTagString(ctx, fx.memexId, spec.id, `${t.scope}::${t.value}`)).id).toBe(t.id);
  });

  it("tags_memex_scope_value_ci_unique is unchanged: no predicate on archived_at", async () => {
    tagAc(AC_12);
    const [idx] = (await db.execute(sql`
      SELECT pg_get_indexdef(c.oid) AS def FROM pg_class c WHERE c.relname = 'tags_memex_scope_value_ci_unique'`)) as unknown as Array<{
      def: string;
    }>;
    expect(idx!.def).toMatch(/UNIQUE INDEX tags_memex_scope_value_ci_unique ON public\.tags USING btree \(memex_id, lower\(scope\), lower\(value\)\) NULLS NOT DISTINCT$/);
  });
});
