// spec-603 t-4 (dec-1, ac-7; spec-590 issue-13): a milestone update carries the revision it
// was built on. references and assignees are whole lists, so a writer who has not seen
// another's change would otherwise erase it in silence. A stale `expectedRevision` is
// refused (409, MILESTONE_STALE_REVISION_CODE) and writes nothing; a matching one, or
// none, writes and bumps the revision — once per update that changes something.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { MILESTONE_STALE_REVISION_CODE } from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import { milestones, type MilestoneReference } from "../../db/schema.js";
import { ConflictError, NotFoundError } from "../../types/errors.js";
import type { RequestCtx } from "../mutate.js";
import { createMilestone, getMilestone, updateMilestone } from "./index.js";
import { cleanupMilestoneFixtures, seedMilestoneMemex, type MilestoneFixtureMemex } from "./__test__/fixtures.js";

const AC_3 = "mindset-prod/memex-building-itself/specs/spec-603/acs/ac-3";
const AC_7 = "mindset-prod/memex-building-itself/specs/spec-603/acs/ac-7";

let fx: MilestoneFixtureMemex;
let ctx: RequestCtx;
let seq = 0;

const ref = (label: string): MilestoneReference => ({ kind: "link", label, url: `https://example.com/${label}` });

async function newMilestone() {
  seq += 1;
  return createMilestone(ctx, fx.memexId, {
    title: `Revision ${seq}`,
    ownerUserId: fx.actor.id,
    tag: { kind: "new", value: `revision-603-${seq}` },
  });
}

async function stored(id: string) {
  const [row] = await runWithMemexId(fx.memexId, () =>
    db
      .select({ revision: milestones.revision, references: milestones.references })
      .from(milestones)
      .where(and(eq(milestones.documentId, id), eq(milestones.memexId, fx.memexId))),
  );
  return row!;
}

async function refusal(op: Promise<unknown>): Promise<Error> {
  const err = await op.then(
    () => null,
    (e: unknown) => e as Error,
  );
  expect(err, "expected the update to be refused").not.toBeNull();
  return err as Error;
}

beforeAll(async () => {
  fx = await seedMilestoneMemex("s603rev");
  ctx = { actorUserId: fx.actor.id, channel: "rest_ui" };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("updateMilestone — expectedRevision (spec-603 dec-1)", () => {
  it("a new milestone starts at revision 0, and the page read returns it", async () => {
    tagAc(AC_7);
    const ms = await newMilestone();
    expect((await stored(ms.id)).revision).toBe(0);
    const detail = await getMilestone(fx.memexId, ms.id);
    expect(detail?.revision).toBe(0);
  });

  it("a matching revision writes and bumps it; the reply carries the new one", async () => {
    tagAc(AC_7);
    const ms = await newMilestone();
    const res = await updateMilestone(ctx, fx.memexId, ms.handle, { references: [ref("a")], expectedRevision: 0 });
    expect(res.revision).toBe(1);
    expect(await stored(ms.id)).toEqual({ revision: 1, references: [ref("a")] });
  });

  it("a stale revision is a 409 with its code, and writes nothing — the other writer's add survives", async () => {
    tagAc(AC_3);
    tagAc(AC_7);
    const ms = await newMilestone();
    // A adds R1 from revision 0.
    await updateMilestone(ctx, fx.memexId, ms.handle, { references: [ref("r1")], expectedRevision: 0 });
    // B, still on revision 0, sends its list without R1.
    const err = await refusal(updateMilestone(ctx, fx.memexId, ms.handle, { references: [], expectedRevision: 0 }));
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).code).toBe(MILESTONE_STALE_REVISION_CODE);
    expect(err.message).toContain(ms.handle);
    expect(await stored(ms.id)).toEqual({ revision: 1, references: [ref("r1")] });
  });

  it("assignees are guarded the same way", async () => {
    tagAc(AC_7);
    const ms = await newMilestone();
    await updateMilestone(ctx, fx.memexId, ms.handle, { assigneeUserIds: [fx.actor.id], expectedRevision: 0 });
    const err = await refusal(updateMilestone(ctx, fx.memexId, ms.handle, { assigneeUserIds: [], expectedRevision: 0 }));
    expect((err as ConflictError).code).toBe(MILESTONE_STALE_REVISION_CODE);
  });

  it("no expectedRevision still writes (and bumps); an update that changes nothing does not bump", async () => {
    tagAc(AC_7);
    const ms = await newMilestone();
    await updateMilestone(ctx, fx.memexId, ms.handle, { title: "Renamed" });
    expect((await stored(ms.id)).revision).toBe(1);
    const same = await updateMilestone(ctx, fx.memexId, ms.handle, { title: "Renamed", expectedRevision: 1 });
    expect(same.changed).toEqual([]);
    expect(same.revision).toBe(1);
    expect((await stored(ms.id)).revision).toBe(1);
  });

  it("refuses a malformed expectedRevision before any write, and a missing milestone stays a 404", async () => {
    tagAc(AC_7);
    const ms = await newMilestone();
    for (const bad of [-1, 1.5, "1", null]) {
      const err = await refusal(
        updateMilestone(ctx, fx.memexId, ms.handle, { title: "x", expectedRevision: bad as unknown as number }),
      );
      expect(err.message).toContain("expectedRevision");
    }
    const missing = await refusal(updateMilestone(ctx, fx.memexId, "ms-9999", { title: "x", expectedRevision: 0 }));
    expect(missing).toBeInstanceOf(NotFoundError);
  });
});
