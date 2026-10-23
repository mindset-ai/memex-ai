// spec-591 t-4 — settling a leftover Spec at sign-off: won't do (an archive with its
// required reason) and a move to another milestone (the existing "Move here" path, with
// its required reason). Every refusal lands before any write (std-53 cl-9), a paused
// Spec settles like any other and keeps its pause (dec-11), and the act is attributed to
// whoever took it, owner or not (dec-5).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { MILESTONE_DONE_CODE, type DoneRecord } from "@memex/shared";
import { db } from "../../db/connection.js";
import { documentTags, documents, milestoneEvents, milestones } from "../../db/schema.js";
import type { RequestCtx } from "../mutate.js";
import { ConflictError, NotFoundError, ValidationError } from "../../types/errors.js";
import { archiveMilestone, createMilestone, startMilestone } from "./index.js";
import { settleLeftoverSpec } from "./leftovers.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "./__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;

let fx: MilestoneFixtureMemex;
let ownerCtx: RequestCtx;
/** dec-5: a member who is not the milestone's owner takes the sign-off acts. */
let memberCtx: RequestCtx;

beforeAll(async () => {
  fx = await seedMilestoneMemex("msleft");
  ownerCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  memberCtx = { actorUserId: fx.member.id, channel: "rest_ui" };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

let valueSeq = 0;

interface Ms {
  readonly id: string;
  readonly handle: string;
  readonly tagId: string;
}

/** A milestone with `specs` as members, started, then put in `stage` directly. */
async function milestoneIn(stage: "in_progress" | "sign_off" | "done", specs: readonly FixtureSpec[]): Promise<Ms> {
  valueSeq += 1;
  const ms = await createMilestone(ownerCtx, fx.memexId, {
    title: `Leftovers ${valueSeq}`,
    ownerUserId: fx.actor.id,
    targetDate: "2027-01-15",
    tag: { kind: "new", value: `leftovers-${valueSeq}` },
  });
  // An anchor Spec in Build, so Start always has a counted Spec.
  const anchor = await seedSpec(fx.memexId);
  await linkTag(fx.memexId, ms.tag.id, [anchor.id, ...specs.map((s) => s.id)]);
  await startMilestone(ownerCtx, fx.memexId, ms.handle);
  if (stage !== "in_progress") {
    await db
      .update(milestones)
      .set(
        stage === "done"
          ? { stage, doneAt: new Date(), doneRecord: {} as DoneRecord }
          : { stage },
      )
      .where(eq(milestones.documentId, ms.id));
  }
  return { id: ms.id, handle: ms.handle, tagId: ms.tag.id };
}

async function docRow(id: string) {
  const [row] = await db.select().from(documents).where(eq(documents.id, id));
  return row;
}

async function tagIdsOf(specId: string): Promise<string[]> {
  const rows = await db.select({ tagId: documentTags.tagId }).from(documentTags).where(eq(documentTags.docId, specId));
  return rows.map((r) => r.tagId);
}

async function eventsOf(milestoneId: string) {
  return db
    .select()
    .from(milestoneEvents)
    .where(eq(milestoneEvents.milestoneId, milestoneId))
    .orderBy(asc(milestoneEvents.createdAt), asc(milestoneEvents.id));
}

async function expectNothingWritten(spec: FixtureSpec, ms: Ms, before: { tags: string[]; events: number }) {
  const row = await docRow(spec.id);
  expect(row.archivedAt).toBeNull();
  expect((await tagIdsOf(spec.id)).sort()).toEqual([...before.tags].sort());
  expect(await eventsOf(ms.id)).toHaveLength(before.events);
}

describe("won't do (ac-27, ac-2)", () => {
  it("is refused without a non-blank reason, before any write", async () => {
    tagAc(AC(27));
    const spec = await seedSpec(fx.memexId, { status: "build" });
    const ms = await milestoneIn("sign_off", [spec]);
    const before = { tags: await tagIdsOf(spec.id), events: (await eventsOf(ms.id)).length };
    for (const reason of ["", "   ", undefined]) {
      await expect(
        settleLeftoverSpec(ownerCtx, fx.memexId, ms.handle, spec.handle, { wontDo: { reason: reason as string } }),
      ).rejects.toBeInstanceOf(ValidationError);
    }
    await expect(
      settleLeftoverSpec(ownerCtx, fx.memexId, ms.handle, spec.handle, { wontDo: { reason: "x".repeat(281) } }),
    ).rejects.toThrow(/280/);
    await expectNothingWritten(spec, ms, before);
  });

  it("archives the Spec with its reason and who, leaving its tag; a member who is not the owner may do it (ac-13)", async () => {
    tagAc(AC(27));
    tagAc(AC(2));
    tagAc(AC(13));
    const spec = await seedSpec(fx.memexId, { status: "specify" });
    const ms = await milestoneIn("sign_off", [spec]);

    const settled = await settleLeftoverSpec(memberCtx, fx.memexId, ms.handle, spec.handle, {
      wontDo: { reason: "  Dropped: the vendor API was retired  " },
    });

    expect(settled).toMatchObject({ outcome: "wont_do", milestone: ms.handle, spec: { handle: spec.handle }, movedTo: null });
    const row = await docRow(spec.id);
    expect(row.archivedAt).not.toBeNull();
    expect(row.archiveReason).toBe("Dropped: the vendor API was retired");
    expect(row.archivedByUserId).toBe(fx.member.id);
    expect(row.archivedByName).toBe(fx.member.name);
    // The archive leaves the tag in place, so the Spec stays listed under Out of scope.
    expect(await tagIdsOf(spec.id)).toContain(ms.tagId);
  });

  // ac-31: the archive itself writes spec_archived through t-5's hook in archiveDoc,
  // marked as a won't do. Red until t-5's `archiveDoc(…, { via: 'wont_do' })` is merged.
  it("is recorded in the milestone's history as spec_archived, via won't do, with the reason and the actor (ac-31)", async () => {
    tagAc(AC(31));
    tagAc(AC(13));
    const spec = await seedSpec(fx.memexId, { status: "build" });
    const ms = await milestoneIn("sign_off", [spec]);

    await settleLeftoverSpec(memberCtx, fx.memexId, ms.handle, spec.handle, { wontDo: { reason: "Out of scope now" } });

    const archived = (await eventsOf(ms.id)).filter((e) => e.kind === "spec_archived");
    expect(archived).toHaveLength(1);
    expect(archived[0]).toMatchObject({
      specId: spec.id,
      specHandle: spec.handle,
      reason: "Out of scope now",
      actorUserId: fx.member.id,
      actorName: fx.member.name,
      channel: "rest_ui",
    });
    expect((archived[0].toValue as { via?: string }).via).toBe("wont_do");
  });
});

describe("move to another milestone (ac-27, ac-2)", () => {
  it("is refused without a reason, to a Done or archived milestone, or to itself, before any write", async () => {
    tagAc(AC(27));
    const spec = await seedSpec(fx.memexId, { status: "build" });
    const ms = await milestoneIn("sign_off", [spec]);
    const done = await milestoneIn("done", []);
    const archived = await milestoneIn("in_progress", []);
    await archiveMilestone(ownerCtx, fx.memexId, archived.handle, "Shelved");
    const open = await milestoneIn("in_progress", []);
    const before = { tags: await tagIdsOf(spec.id), events: (await eventsOf(ms.id)).length };

    await expect(
      settleLeftoverSpec(ownerCtx, fx.memexId, ms.handle, spec.handle, { moveTo: { milestone: open.handle, reason: "  " } }),
    ).rejects.toBeInstanceOf(ValidationError);
    const toDone = settleLeftoverSpec(ownerCtx, fx.memexId, ms.handle, spec.handle, {
      moveTo: { milestone: done.handle, reason: "Belongs there" },
    });
    await expect(toDone).rejects.toBeInstanceOf(ConflictError);
    await expect(toDone).rejects.toMatchObject({ code: MILESTONE_DONE_CODE });
    await expect(toDone).rejects.toThrow(new RegExp(`${done.handle} is Done`));
    await expect(
      settleLeftoverSpec(ownerCtx, fx.memexId, ms.handle, spec.handle, {
        moveTo: { milestone: archived.handle, reason: "Belongs there" },
      }),
    ).rejects.toThrow(new RegExp(`${archived.handle} is archived`));
    await expect(
      settleLeftoverSpec(ownerCtx, fx.memexId, ms.handle, spec.handle, {
        moveTo: { milestone: ms.handle, reason: "Stay" },
      }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      settleLeftoverSpec(ownerCtx, fx.memexId, ms.handle, spec.handle, {
        moveTo: { milestone: "ms-999999", reason: "Nowhere" },
      }),
    ).rejects.toBeInstanceOf(NotFoundError);

    await expectNothingWritten(spec, ms, before);
    expect(await eventsOf(open.id)).toHaveLength(2); // created + started only
  });

  it("changes the Spec's tag through Move here: spec_left here and spec_joined there, with the reason, by a non-owner (ac-13)", async () => {
    tagAc(AC(27));
    tagAc(AC(2));
    tagAc(AC(13));
    tagAc(AC(31));
    const spec = await seedSpec(fx.memexId, { status: "build" });
    const ms = await milestoneIn("sign_off", [spec]);
    const dest = await milestoneIn("in_progress", []);

    const settled = await settleLeftoverSpec(memberCtx, fx.memexId, ms.handle, spec.handle, {
      moveTo: { milestone: dest.handle, reason: "Next quarter's work" },
    });

    expect(settled).toMatchObject({ outcome: "move", milestone: ms.handle, movedTo: dest.handle });
    const tagIds = await tagIdsOf(spec.id);
    expect(tagIds).toContain(dest.tagId);
    expect(tagIds).not.toContain(ms.tagId);
    const left = (await eventsOf(ms.id)).filter((e) => e.kind === "spec_left");
    const joined = (await eventsOf(dest.id)).filter((e) => e.kind === "spec_joined");
    const attributed = { reason: "Next quarter's work", actorUserId: fx.member.id, actorName: fx.member.name, channel: "rest_ui" };
    expect(left).toEqual([expect.objectContaining({ specId: spec.id, ...attributed })]);
    expect(joined).toEqual([expect.objectContaining({ specId: spec.id, ...attributed })]);
    // One transaction writes both rows: t-2's "moved" detection pairs them on this.
    expect(left[0].createdAt).toEqual(joined[0].createdAt);
  });
});

describe("what counts as a leftover", () => {
  it("is refused unless the milestone is in Sign off, the Spec is a member and not Done", async () => {
    tagAc(AC(27));
    tagAc(AC(2));
    const member = await seedSpec(fx.memexId, { status: "build" });
    const doneSpec = await seedSpec(fx.memexId, { status: "done" });
    const stranger = await seedSpec(fx.memexId, { status: "build" });
    const inProgress = await milestoneIn("in_progress", [member]);
    const ms = await milestoneIn("sign_off", [doneSpec]);
    const wontDo = { wontDo: { reason: "No" } } as const;

    await expect(settleLeftoverSpec(ownerCtx, fx.memexId, inProgress.handle, member.handle, wontDo)).rejects.toThrow(
      /Sign off/,
    );
    await expect(settleLeftoverSpec(ownerCtx, fx.memexId, ms.handle, doneSpec.handle, wontDo)).rejects.toThrow(
      /is Done/,
    );
    await expect(settleLeftoverSpec(ownerCtx, fx.memexId, ms.handle, stranger.handle, wontDo)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(
      settleLeftoverSpec(ownerCtx, fx.memexId, ms.handle, member.handle, {} as never),
    ).rejects.toBeInstanceOf(ValidationError);
    for (const s of [member, doneSpec, stranger]) expect((await docRow(s.id)).archivedAt).toBeNull();
  });
});

describe("who settles a leftover", () => {
  it("a person, on the milestone page: any channel but rest_ui is refused before anything is written", async () => {
    tagAc(AC(32));
    const spec = await seedSpec(fx.memexId, { status: "build" });
    const ms = await milestoneIn("sign_off", [spec]);
    for (const channel of ["mcp", "in_app_agent"] as const) {
      await expect(
        settleLeftoverSpec({ actorUserId: fx.member.id, channel }, fx.memexId, ms.handle, spec.handle, {
          wontDo: { reason: "Not needed" },
        }),
        channel,
      ).rejects.toThrow(/on the milestone page/);
    }
    expect((await docRow(spec.id)).archivedAt).toBeNull();
  });
});

describe("a paused Spec (ac-26)", () => {
  it("can be marked won't do, and keeps its pause", async () => {
    tagAc(AC(26));
    const spec = await seedSpec(fx.memexId, { status: "build" });
    const pausedAt = new Date("2026-10-01T09:00:00Z");
    await db.update(documents).set({ pausedAt }).where(eq(documents.id, spec.id));
    const ms = await milestoneIn("sign_off", [spec]);

    await settleLeftoverSpec(ownerCtx, fx.memexId, ms.handle, spec.handle, { wontDo: { reason: "Parked for good" } });

    const row = await docRow(spec.id);
    expect(row.archivedAt).not.toBeNull();
    expect(row.pausedAt?.toISOString()).toBe(pausedAt.toISOString());
  });

  it("can be moved, and keeps its pause", async () => {
    tagAc(AC(26));
    const spec = await seedSpec(fx.memexId, { status: "verify" });
    const pausedAt = new Date("2026-10-02T09:00:00Z");
    await db.update(documents).set({ pausedAt }).where(eq(documents.id, spec.id));
    const ms = await milestoneIn("sign_off", [spec]);
    const dest = await milestoneIn("in_progress", []);

    await settleLeftoverSpec(ownerCtx, fx.memexId, ms.handle, spec.handle, {
      moveTo: { milestone: dest.handle, reason: "Waits on the next release" },
    });

    expect(await tagIdsOf(spec.id)).toContain(dest.tagId);
    expect((await docRow(spec.id)).pausedAt?.toISOString()).toBe(pausedAt.toISOString());
    const [moved] = await db
      .select({ id: documentTags.docId })
      .from(documentTags)
      .where(and(eq(documentTags.docId, spec.id), eq(documentTags.tagId, dest.tagId)));
    expect(moved).toBeDefined();
  });
});
