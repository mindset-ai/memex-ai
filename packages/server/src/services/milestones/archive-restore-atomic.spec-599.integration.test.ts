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

const injected = vi.hoisted(() => ({ failNext: false, calls: 0 }));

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
      return real.archiveOrRestoreTagWithin(...args);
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
});
