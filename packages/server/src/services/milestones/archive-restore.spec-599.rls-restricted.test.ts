// spec-599 t-2 — archiving and restoring a milestone under the RESTRICTED `memex_app` role.
//
// Runs ONLY under vitest.rls.config.ts, where the Drizzle singleton connects as the
// RLS-subject role production uses. In the owner suite RLS is bypassed (std-36: ENABLE,
// never FORCE), so the explicit memex_id filters alone would pass there. Here they prove
// archive, restore, the archived refusal, the Archived listing, the milestone read's archive
// and the burn-up's Archived line each run under the named Memex's tenant context ITSELF
// (memex_app with no app.memex_id sees no rows), and that another Memex's rows are neither
// read nor written: its archived milestone is not found here (std-7).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { MILESTONE_ARCHIVED_CODE } from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import { documents, milestoneEvents, milestones, tags } from "../../db/schema.js";
import { NotFoundError } from "../../types/errors.js";
import type { RequestCtx } from "../mutate.js";
import {
  archiveMilestone,
  getMilestone,
  listArchivedMilestones,
  listMilestones,
  readBurnup,
  restoreMilestone,
  updateMilestone,
} from "./index.js";
import { cleanupMilestoneFixtures, seedMilestoneMemex, type MilestoneFixtureMemex } from "./__test__/fixtures.js";
import { seedAcceptanceMilestone, startAcceptanceMilestone } from "./__test__/acceptance-fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-599/acs/ac-${n}`;

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;
let ctxA: RequestCtx;

/** Everything of memex `id` a write could touch, under its own tenant context. */
async function rowsOf(memexId: string): Promise<string> {
  return runWithMemexId(memexId, async () => {
    const ms = await db.select().from(milestones).where(eq(milestones.memexId, memexId));
    const docs = await db
      .select({ id: documents.id, archivedAt: documents.archivedAt })
      .from(documents)
      .where(eq(documents.memexId, memexId));
    const tg = await db.select({ id: tags.id, archivedAt: tags.archivedAt }).from(tags).where(eq(tags.memexId, memexId));
    const ev = await db.select({ id: milestoneEvents.id }).from(milestoneEvents).where(eq(milestoneEvents.memexId, memexId));
    const sort = <T extends { id?: string; documentId?: string }>(xs: T[]) =>
      [...xs].sort((x, y) => ((x.id ?? x.documentId ?? "") < (y.id ?? y.documentId ?? "") ? -1 : 1));
    return JSON.stringify({ ms: sort(ms), docs: sort(docs), tg: sort(tg), ev: ev.length });
  });
}

beforeAll(async () => {
  a = await seedMilestoneMemex("s599rlsa");
  b = await seedMilestoneMemex("s599rlsb");
  ctxA = { actorUserId: a.actor.id, channel: "rest_ui" };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-599 t-2: archive and restore under memex_app", () => {
  it("archive, the archived reads and restore run under their own tenant context, never touching another Memex", async () => {
    tagAc(AC(1));
    tagAc(AC(2));
    tagAc(AC(19));
    // b holds an archived milestone with the same handle a's will have.
    const theirs = await seedAcceptanceMilestone(b, "rls-b");
    await archiveMilestone({ actorUserId: b.actor.id, channel: "rest_ui" }, b.memexId, theirs.handle, "Theirs");
    const bBefore = await rowsOf(b.memexId);

    const ms = await seedAcceptanceMilestone(a, "rls-a");
    await startAcceptanceMilestone(a, ms);
    expect(ms.handle).toBe(theirs.handle);
    await archiveMilestone(ctxA, a.memexId, ms.handle, "Parked");

    const [tag] = await runWithMemexId(a.memexId, async () => db.select().from(tags).where(eq(tags.id, ms.tagId)));
    expect(tag.archivedAt).not.toBeNull();
    expect((await listMilestones(a.memexId)).map((m) => m.handle)).not.toContain(ms.handle);
    const archived = await listArchivedMilestones(a.memexId);
    expect(archived.map((m) => m.id)).toEqual([ms.milestoneId]);
    expect(archived[0]).toMatchObject({ specCount: 1, archive: { reason: "Parked", byName: a.actor.name } });
    expect((await getMilestone(a.memexId, ms.milestoneId))?.archived).toMatchObject({ reason: "Parked" });
    expect((await readBurnup(a.memexId, { id: ms.milestoneId })).archived).toMatchObject({ reason: "Parked" });

    const restored = await restoreMilestone(ctxA, a.memexId, ms.handle, "Back");
    expect(restored.position).toBe(1);
    expect((await listMilestones(a.memexId)).map((m) => m.handle)).toContain(ms.handle);
    expect(await listArchivedMilestones(a.memexId)).toHaveLength(0);
    expect((await readBurnup(a.memexId, { id: ms.milestoneId })).archived).toBeNull();

    // b's archived milestone, its tag and its history are untouched, and still archived.
    expect(await rowsOf(b.memexId)).toBe(bBefore);
    expect((await listArchivedMilestones(b.memexId)).map((m) => m.id)).toEqual([theirs.milestoneId]);
  });

  it("refuses a write on an archived milestone with the archived words; another Memex's stays not-found", async () => {
    tagAc(AC(17));
    const ms = await seedAcceptanceMilestone(a, "rls-ro");
    await archiveMilestone(ctxA, a.memexId, ms.handle, "Parked");
    await expect(updateMilestone(ctxA, a.memexId, ms.handle, { title: "Renamed" })).rejects.toMatchObject({
      code: MILESTONE_ARCHIVED_CODE,
      message: `${ms.handle} is archived. Restore it to change it.`,
    });

    const lone = await seedMilestoneMemex("s599rlsc");
    const theirs = await seedAcceptanceMilestone(b, "rls-ro-b");
    await archiveMilestone({ actorUserId: b.actor.id, channel: "rest_ui" }, b.memexId, theirs.handle, "Theirs");
    const lctx: RequestCtx = { actorUserId: lone.actor.id, channel: "rest_ui" };
    await expect(updateMilestone(lctx, lone.memexId, theirs.handle, { title: "x" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(restoreMilestone(lctx, lone.memexId, theirs.handle, "x")).rejects.toBeInstanceOf(NotFoundError);
  });
});
