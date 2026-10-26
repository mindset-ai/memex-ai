// spec-591 t-2 — what a Done milestone refuses and what it still takes (dec-9). Anything
// that would make the frozen record untrue is refused with "Reopen the milestone to
// change this" (a 409, MILESTONE_DONE_CODE): its ACs, rank, the order of its Specs, and a
// Spec joining it by its tag (by any route — the tag service and "Move here"). The title,
// people, target and references stay editable, and a Spec may still leave.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { MILESTONE_DONE_CODE } from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import { documentTags, documents, milestoneEvents, milestones, tags, type Tag } from "../../db/schema.js";
import type { RequestCtx } from "../mutate.js";
import { ConflictError } from "../../types/errors.js";
import { removeTagFromDoc, setTagOnDoc } from "../tags.js";
import {
  addMilestoneAc,
  addSpecToMilestone,
  changeMilestoneStage,
  createMilestone,
  editMilestoneAc,
  findMilestone,
  rankMilestone,
  reorderMilestoneSpecs,
  startMilestone,
  updateMilestone,
} from "./index.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "./__test__/fixtures.js";

const AC_23 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-23";
const AC_13 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-13";

let fx: MilestoneFixtureMemex;
let ownerCtx: RequestCtx;
let ctx: RequestCtx;

beforeAll(async () => {
  fx = await seedMilestoneMemex("msdone");
  ownerCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  ctx = { actorUserId: fx.member.id, channel: "rest_ui" };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

let valueSeq = 0;

interface DoneMilestone {
  readonly id: string;
  readonly handle: string;
  readonly tag: Tag;
  readonly specs: FixtureSpec[];
}

/** A milestone marked Done by a non-owner, with two delivered Specs and one accepted AC. */
async function doneMilestone(): Promise<DoneMilestone> {
  valueSeq += 1;
  const ms = await createMilestone(ownerCtx, fx.memexId, {
    title: `Done ${valueSeq}`,
    ownerUserId: fx.actor.id,
    targetDate: "2026-12-01",
    tag: { kind: "new", value: `done-${valueSeq}` },
  });
  const [row] = await db.select({ tagId: milestones.tagId }).from(milestones).where(eq(milestones.documentId, ms.id));
  const [tag] = await db.select().from(tags).where(eq(tags.id, row.tagId));
  const specs = [await seedSpec(fx.memexId), await seedSpec(fx.memexId)];
  await linkTag(fx.memexId, tag.id, specs.map((s) => s.id));
  await addMilestoneAc(ownerCtx, fx.memexId, ms.handle, "Customers can pay");
  await startMilestone(ownerCtx, fx.memexId, ms.handle);
  await changeMilestoneStage(ctx, fx.memexId, ms.handle, "sign_off");
  await runWithMemexId(fx.memexId, async () => {
    await db
      .update(documents)
      .set({ status: "done", statusChangedAt: new Date() })
      .where(sql`${documents.id} IN (${specs[0].id}::uuid, ${specs[1].id}::uuid)`);
    await db.execute(
      sql`UPDATE milestone_acs SET accepted_at = now(), accepted_by = ${fx.member.name} WHERE milestone_id = ${ms.id}::uuid`,
    );
  });
  await changeMilestoneStage(ctx, fx.memexId, ms.handle, "done");
  return { id: ms.id, handle: ms.handle, tag, specs };
}

async function refusedAsDone(op: Promise<unknown>, handle: string): Promise<ConflictError> {
  const err = await op.then(
    () => null,
    (e: unknown) => e as Error,
  );
  expect(err, "expected the write to be refused while Done").toBeInstanceOf(ConflictError);
  expect((err as ConflictError).code).toBe(MILESTONE_DONE_CODE);
  expect(err?.message).toContain(handle);
  expect(err?.message).toContain("Reopen the milestone to change this");
  return err as ConflictError;
}

describe("refused while Done", () => {
  it("adding and editing a milestone AC", async () => {
    tagAc(AC_23);
    const m = await doneMilestone();
    await refusedAsDone(addMilestoneAc(ctx, fx.memexId, m.handle, "Another outcome"), m.handle);
    await refusedAsDone(editMilestoneAc(ctx, fx.memexId, m.handle, 1, "Customers can pay by card"), m.handle);
    const [ac] = await db.execute(sql`SELECT statement FROM milestone_acs WHERE milestone_id = ${m.id}::uuid`);
    expect((ac as { statement: string }).statement).toBe("Customers can pay");
  });

  it("ranking it", async () => {
    tagAc(AC_23);
    const m = await doneMilestone();
    valueSeq += 1;
    const below = await createMilestone(ownerCtx, fx.memexId, { title: "Below", ownerUserId: fx.actor.id, tag: { kind: "new", value: `done-b${valueSeq}` } });
    const before = (await db.select().from(milestones).where(eq(milestones.documentId, m.id)))[0].rankKey;
    await refusedAsDone(rankMilestone(ctx, fx.memexId, m.handle, { after: below.handle }), m.handle);
    expect((await db.select().from(milestones).where(eq(milestones.documentId, m.id)))[0].rankKey).toBe(before);
  });

  it("re-ordering its Specs", async () => {
    tagAc(AC_23);
    const m = await doneMilestone();
    // Two members reopened since Done, so there is an order of work to change.
    await runWithMemexId(fx.memexId, () =>
      db
        .update(documents)
        .set({ status: "build", statusChangedAt: new Date() })
        .where(sql`${documents.id} IN (${m.specs[0].id}::uuid, ${m.specs[1].id}::uuid)`),
    );
    await refusedAsDone(
      reorderMilestoneSpecs(ctx, fx.memexId, m.handle, [m.specs[1].handle, m.specs[0].handle]),
      m.handle,
    );
  });

  it("a Spec joining by its tag, naming the milestone, by the tag service and by Move here", async () => {
    tagAc(AC_23);
    const m = await doneMilestone();
    const newcomer = await seedSpec(fx.memexId);
    const err = await refusedAsDone(setTagOnDoc(ctx, fx.memexId, newcomer.id, m.tag, fx.member.id), m.handle);
    expect(err.message).toContain(newcomer.handle);

    // "Move here" from another milestone is the same join, refused the same way.
    valueSeq += 1;
    const from = await createMilestone(ownerCtx, fx.memexId, { title: "From", ownerUserId: fx.actor.id, tag: { kind: "new", value: `done-f${valueSeq}` } });
    const [fromRow] = await db.select({ tagId: milestones.tagId }).from(milestones).where(eq(milestones.documentId, from.id));
    const mover = await seedSpec(fx.memexId);
    await linkTag(fx.memexId, fromRow.tagId, [mover.id]);
    await refusedAsDone(
      addSpecToMilestone(ctx, fx.memexId, await findMilestone(fx.memexId, m.handle), mover.handle, "Fits better", fx.member.id),
      m.handle,
    );

    // Nothing was linked and nothing recorded; the mover keeps its old milestone.
    const links = await db
      .select()
      .from(documentTags)
      .where(and(eq(documentTags.tagId, m.tag.id), sql`${documentTags.docId} IN (${newcomer.id}::uuid, ${mover.id}::uuid)`));
    expect(links).toEqual([]);
    expect(
      await db.select().from(documentTags).where(and(eq(documentTags.docId, mover.id), eq(documentTags.tagId, fromRow.tagId))),
    ).toHaveLength(1);
    const joins = await db
      .select()
      .from(milestoneEvents)
      .where(and(eq(milestoneEvents.milestoneId, m.id), eq(milestoneEvents.kind, "spec_joined")));
    expect(joins).toEqual([]);
  });
});

describe("still allowed while Done", () => {
  it("a Spec leaving, recorded as spec_left", async () => {
    tagAc(AC_23);
    const m = await doneMilestone();
    const res = await removeTagFromDoc(ctx, fx.memexId, m.specs[0].id, m.tag.id);
    expect(res.removed).toBe(1);
    const left = await db
      .select()
      .from(milestoneEvents)
      .where(and(eq(milestoneEvents.milestoneId, m.id), eq(milestoneEvents.kind, "spec_left")));
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ specId: m.specs[0].id, actorUserId: fx.member.id, channel: "rest_ui" });
    // The frozen record is untouched by the leave.
    const [row] = await db.select().from(milestones).where(eq(milestones.documentId, m.id));
    expect(row.stage).toBe("done");
    expect(row.doneRecord).not.toBeNull();
  });

  it("title, people, target and references, by a non-owner", async () => {
    tagAc(AC_23);
    tagAc(AC_13);
    const m = await doneMilestone();
    const [before] = await db.select().from(milestones).where(eq(milestones.documentId, m.id));
    await updateMilestone(ctx, fx.memexId, m.handle, {
      title: "Renamed after Done",
      ownerUserId: fx.member.id,
      assigneeUserIds: [fx.actor.id],
      targetDate: "2026-12-15",
      references: [{ kind: "link", label: "Launch notes", url: "https://example.com/notes" }],
    });
    const [after] = await db.select().from(milestones).where(eq(milestones.documentId, m.id));
    expect(after).toMatchObject({ stage: "done", ownerUserId: fx.member.id, targetDate: "2026-12-15" });
    expect(after.doneRecord).toEqual(before.doneRecord);
    const [doc] = await db.select({ title: documents.title }).from(documents).where(eq(documents.id, m.id));
    expect(doc.title).toBe("Renamed after Done");
  });
});
