// spec-599 t-2 (s-2 "Archive and restore are one transaction"; ac-18) — the milestone and its
// tag change together or not at all.
//
// The tag step (tag-archive.ts archiveOrRestoreTagWithin) is made to fail AFTER the milestone's
// documents row has been written in the same transaction, and both the milestone and the tag
// must be left exactly as they were: no archive columns, no tag stamps, no history row, no new
// rank key. The failure is injected by replacing the tag step's module for this file only
// (vi.mock, passing through to the real step unless `failNext` is set), so no production
// export is widened to reach it (std-51). Its own file, because the mock is module-wide.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { asc, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../../db/connection.js";
import { documents, milestoneEvents, milestones, tags } from "../../db/schema.js";
import type { RequestCtx } from "../mutate.js";

// failNext: throw INSTEAD of the tag step (it never writes). failAfterNext: run the real tag
// step (its UPDATE lands in the transaction), THEN throw, so the rollback must undo a tag
// write that really happened.
const injected = vi.hoisted(() => ({ failNext: false, failAfterNext: false, calls: 0 }));

vi.mock("../tag-archive.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../tag-archive.js")>();
  return {
    ...real,
    archiveOrRestoreTagWithin: async (...args: Parameters<typeof real.archiveOrRestoreTagWithin>) => {
      injected.calls += 1;
      if (injected.failNext) {
        injected.failNext = false;
        throw new Error("injected: the tag step failed");
      }
      const result = await real.archiveOrRestoreTagWithin(...args);
      if (injected.failAfterNext) {
        injected.failAfterNext = false;
        if (!result.changed) throw new Error("injected: expected the real tag step to write");
        throw new Error("injected: failed after the tag step wrote");
      }
      return result;
    },
  };
});

import { archiveMilestone, restoreMilestone } from "./index.js";
import { cleanupMilestoneFixtures, seedMilestoneMemex, type MilestoneFixtureMemex } from "./__test__/fixtures.js";
import { seedAcceptanceMilestone, startAcceptanceMilestone, type AcceptanceFixture } from "./__test__/acceptance-fixtures.js";

const AC18 = "mindset-prod/memex-building-itself/specs/spec-599/acs/ac-18";

let fx: MilestoneFixtureMemex;
let ctx: RequestCtx;

beforeAll(async () => {
  fx = await seedMilestoneMemex("s599atom");
  ctx = { actorUserId: fx.actor.id, channel: "rest_ui" };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

/** The milestone's row, documents row, tag row and history, as one comparable value. */
async function state(ms: AcceptanceFixture): Promise<string> {
  const [m] = await db.select().from(milestones).where(eq(milestones.documentId, ms.milestoneId));
  const [doc] = await db.select().from(documents).where(eq(documents.id, ms.milestoneId));
  const [tag] = await db.select().from(tags).where(eq(tags.id, ms.tagId));
  const ev = await db
    .select({ id: milestoneEvents.id, kind: milestoneEvents.kind })
    .from(milestoneEvents)
    .where(eq(milestoneEvents.milestoneId, ms.milestoneId))
    .orderBy(asc(milestoneEvents.createdAt), asc(milestoneEvents.id));
  return JSON.stringify({ m, doc, tag, ev });
}

describe("spec-599 t-2: archive and restore are one transaction with the tag (ac-18)", () => {
  it("a failed tag step rolls the archive back: the milestone and its tag are both unchanged", async () => {
    tagAc(AC18);
    const ms = await seedAcceptanceMilestone(fx, "atom-a");
    await startAcceptanceMilestone(fx, ms);
    const before = await state(ms);

    injected.failNext = true;
    const calls = injected.calls;
    await expect(archiveMilestone(ctx, fx.memexId, ms.handle, "Parked")).rejects.toThrow("injected: the tag step failed");
    expect(injected.calls).toBe(calls + 1);
    expect(await state(ms)).toBe(before);

    // Unforced, the same archive goes through, the tag with it.
    await archiveMilestone(ctx, fx.memexId, ms.handle, "Parked");
    const [tag] = await db.select().from(tags).where(eq(tags.id, ms.tagId));
    expect(tag.archivedAt).not.toBeNull();
  });

  it("a failed tag step rolls the restore back: still archived, the tag still archived, no new rank", async () => {
    tagAc(AC18);
    const ms = await seedAcceptanceMilestone(fx, "atom-r");
    await archiveMilestone(ctx, fx.memexId, ms.handle, "Parked");
    const before = await state(ms);

    injected.failNext = true;
    await expect(restoreMilestone(ctx, fx.memexId, ms.handle, "Back")).rejects.toThrow("injected: the tag step failed");
    expect(await state(ms)).toBe(before);

    await restoreMilestone(ctx, fx.memexId, ms.handle, "Back");
    const [doc] = await db.select().from(documents).where(eq(documents.id, ms.milestoneId));
    const [tag] = await db.select().from(tags).where(eq(tags.id, ms.tagId));
    expect(doc.archivedAt).toBeNull();
    expect(tag.archivedAt).toBeNull();
  });

  it("a failure AFTER the tag step wrote rolls back the tag too: archive leaves the tag live, its stamps clear", async () => {
    tagAc(AC18);
    const ms = await seedAcceptanceMilestone(fx, "atom-a2");
    const before = await state(ms);
    injected.failAfterNext = true;
    await expect(archiveMilestone(ctx, fx.memexId, ms.handle, "Parked")).rejects.toThrow("injected: failed after the tag step wrote");
    expect(await state(ms)).toBe(before);
    const [tag] = await db.select().from(tags).where(eq(tags.id, ms.tagId));
    expect(tag).toMatchObject({ archivedAt: null, archivedByUserId: null, archivedByName: null });
  });

  it("a failure AFTER the tag step wrote rolls back the tag too: restore leaves the tag archived, its stamps kept", async () => {
    tagAc(AC18);
    const ms = await seedAcceptanceMilestone(fx, "atom-r2");
    await archiveMilestone(ctx, fx.memexId, ms.handle, "Parked");
    const [archivedTag] = await db.select().from(tags).where(eq(tags.id, ms.tagId));
    const before = await state(ms);
    injected.failAfterNext = true;
    await expect(restoreMilestone(ctx, fx.memexId, ms.handle, "Back")).rejects.toThrow("injected: failed after the tag step wrote");
    expect(await state(ms)).toBe(before);
    const [tag] = await db.select().from(tags).where(eq(tags.id, ms.tagId));
    expect(tag.archivedAt).toEqual(archivedTag.archivedAt);
    expect(tag).toMatchObject({ archivedByUserId: fx.actor.id, archivedByName: fx.actor.name });
  });
});
