// spec-591 t-2 — the stage machine (dec-9): Sign off, Back to In progress, Mark done with
// its frozen record (dec-10), Reopen, and every refused move. Asserted through the
// module's public entry point, as a Memex member who is NOT the owner (dec-5): write
// access is the only gate. Acceptance is t-3's write, so ACs are accepted here by
// fixture UPDATEs; t-5's archive hook isn't merged here, so its `spec_archived` rows are
// inserted directly with the agreed `to_value.via` contract.

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { and, asc, eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { MILESTONE_DONE_CODE, MILESTONE_NOT_READY_CODE, REOPEN_NEEDS_REASON_CODE, type DoneRecord } from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import {
  documentTags,
  documents,
  issues,
  milestoneAcEvidence,
  milestoneAcSpecs,
  milestoneAcs,
  milestoneEvents,
  milestones,
} from "../../db/schema.js";
import { bus, type ChangeEvent } from "../bus.js";
import type { RequestCtx } from "../mutate.js";
import { ConflictError, NotFoundError, ValidationError } from "../../types/errors.js";
import { updateDocStatus } from "../documents.js";
import { removeTagFromDoc } from "../tags.js";
import {
  addMilestoneAc,
  addSpecToMilestone,
  changeMilestoneStage,
  createMilestone,
  findMilestone,
  getMarkDoneCheck,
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

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;

let fx: MilestoneFixtureMemex;
let other: MilestoneFixtureMemex;
/** The owner: creates and starts every milestone. */
let ownerCtx: RequestCtx;
/** A member who is NOT the owner: makes every stage move (dec-5, ac-13). */
let ctx: RequestCtx;
let captured: ChangeEvent[] = [];
let unsubscribe: () => void = () => {};

beforeAll(async () => {
  fx = await seedMilestoneMemex("msstage");
  other = await seedMilestoneMemex("msstage2");
  ownerCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  ctx = { actorUserId: fx.member.id, channel: "rest_ui" };
  unsubscribe = bus.subscribe({ memexId: fx.memexId }, (e) => captured.push(e));
});

afterEach(() => {
  captured = [];
});

afterAll(async () => {
  unsubscribe();
  await cleanupMilestoneFixtures();
});

let valueSeq = 0;

interface Started {
  readonly id: string;
  readonly handle: string;
  readonly tagId: string;
  readonly specs: FixtureSpec[];
}

/** A started milestone (owned by fx.actor) with `specCount` Specs in Build and `acCount` ACs. */
async function startedMilestone(specCount = 2, acCount = 1): Promise<Started> {
  valueSeq += 1;
  const ms = await createMilestone(ownerCtx, fx.memexId, {
    title: `Checkout ${valueSeq}`,
    ownerUserId: fx.actor.id,
    assigneeUserIds: [fx.member.id],
    targetDate: "2026-12-01",
    tag: { kind: "new", value: `stage-${valueSeq}` },
  });
  const [row] = await db.select({ tagId: milestones.tagId }).from(milestones).where(eq(milestones.documentId, ms.id));
  const specs: FixtureSpec[] = [];
  for (let i = 0; i < specCount; i += 1) specs.push(await seedSpec(fx.memexId));
  await linkTag(fx.memexId, row.tagId, specs.map((s) => s.id));
  for (let i = 0; i < acCount; i += 1) await addMilestoneAc(ownerCtx, fx.memexId, ms.handle, `People can do thing ${i + 1}`);
  await startMilestone(ownerCtx, fx.memexId, ms.handle);
  return { id: ms.id, handle: ms.handle, tagId: row.tagId, specs };
}

async function markSpecsDone(specs: readonly FixtureSpec[]): Promise<void> {
  if (specs.length === 0) return;
  await runWithMemexId(fx.memexId, () =>
    db
      .update(documents)
      .set({ status: "done", statusChangedAt: new Date() })
      .where(sql`${documents.id} IN (${sql.join(specs.map((s) => sql`${s.id}::uuid`), sql`, `)})`),
  );
}

async function acceptAllAcs(milestoneId: string, exception: string | null = null): Promise<void> {
  await runWithMemexId(fx.memexId, () =>
    db
      .update(milestoneAcs)
      .set({ acceptedAt: new Date(), acceptedBy: fx.member.name, exception, note: "Looks right" })
      .where(eq(milestoneAcs.milestoneId, milestoneId)),
  );
}

/** A milestone in Sign off with every Spec Done and every AC accepted: ready to mark done. */
async function readyMilestone(specCount = 2, acCount = 1): Promise<Started> {
  const m = await startedMilestone(specCount, acCount);
  await changeMilestoneStage(ctx, fx.memexId, m.handle, "sign_off");
  await markSpecsDone(m.specs);
  await acceptAllAcs(m.id);
  return m;
}

async function stageEvents(milestoneId: string) {
  return db
    .select()
    .from(milestoneEvents)
    .where(and(eq(milestoneEvents.milestoneId, milestoneId), eq(milestoneEvents.kind, "stage_changed")))
    .orderBy(asc(milestoneEvents.createdAt), asc(milestoneEvents.id));
}

async function rowOf(milestoneId: string) {
  const [row] = await db.select().from(milestones).where(eq(milestones.documentId, milestoneId));
  return row;
}

async function refusal(op: Promise<unknown>): Promise<Error> {
  const err = await op.then(
    () => null,
    (e: unknown) => e as Error,
  );
  expect(err, "expected the move to be refused").not.toBeNull();
  return err as Error;
}

// ── forward and backward moves ───────────────────────────────────────────────

describe("moves", () => {
  it("In progress → Sign off: one stage_changed row attributed to a non-owner, and milestone/signed_off on the bus", async () => {
    tagAc(AC(13));
    tagAc(AC(18));
    tagAc(AC(31));
    const m = await startedMilestone();
    const res = await changeMilestoneStage(ctx, fx.memexId, m.handle, "sign_off");
    expect(res).toMatchObject({ handle: m.handle, from: "in_progress", to: "sign_off" });
    expect((await rowOf(m.id)).stage).toBe("sign_off");

    const rows = await stageEvents(m.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      fromValue: { stage: "in_progress" },
      toValue: { stage: "sign_off" },
      reason: null,
      actorUserId: fx.member.id,
      actorName: fx.member.name,
      channel: "rest_ui",
    });
    expect(captured.some((e) => e.entity === "milestone" && e.action === "signed_off" && e.docId === m.id)).toBe(true);
  });

  it("Sign off → In progress is refused without a non-blank reason, and records the reason with one", async () => {
    tagAc(AC(21));
    tagAc(AC(29));
    tagAc(AC(13));
    tagAc(AC(31));
    const m = await startedMilestone();
    await changeMilestoneStage(ctx, fx.memexId, m.handle, "sign_off");

    for (const reason of [undefined, "", "   "]) {
      const err = await refusal(changeMilestoneStage(ctx, fx.memexId, m.handle, "in_progress", reason));
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as ValidationError).code).toBe(REOPEN_NEEDS_REASON_CODE);
    }
    expect((await rowOf(m.id)).stage).toBe("sign_off");
    expect(await stageEvents(m.id)).toHaveLength(1);

    const res = await changeMilestoneStage(ctx, fx.memexId, m.handle, "in_progress", "  Two Specs still need work  ");
    expect(res).toMatchObject({ from: "sign_off", to: "in_progress", reason: "Two Specs still need work" });
    expect((await rowOf(m.id)).stage).toBe("in_progress");
    const rows = await stageEvents(m.id);
    expect(rows[1]).toMatchObject({
      fromValue: { stage: "sign_off" },
      toValue: { stage: "in_progress" },
      reason: "Two Specs still need work",
      actorUserId: fx.member.id,
      actorName: fx.member.name,
      channel: "rest_ui",
    });
  });

  it("refuses every move the machine does not allow, including any move back to Plan", async () => {
    tagAc(AC(21));
    const m = await startedMilestone();
    // In progress: only → Sign off.
    for (const to of ["plan", "in_progress", "done"] as const) {
      const err = await refusal(changeMilestoneStage(ctx, fx.memexId, m.handle, to, "a reason"));
      expect(err).toBeInstanceOf(ValidationError);
    }
    expect((await refusal(changeMilestoneStage(ctx, fx.memexId, m.handle, "plan", "back"))).message).toMatch(/Plan/);
    // An unknown stage is refused too.
    expect(await refusal(changeMilestoneStage(ctx, fx.memexId, m.handle, "shipped" as never))).toBeInstanceOf(
      ValidationError,
    );
    await changeMilestoneStage(ctx, fx.memexId, m.handle, "sign_off");
    for (const to of ["plan", "sign_off"] as const) {
      expect(await refusal(changeMilestoneStage(ctx, fx.memexId, m.handle, to, "a reason"))).toBeInstanceOf(
        ValidationError,
      );
    }
    // A milestone still in Plan has no move here: Start is its own act.
    valueSeq += 1;
    const plan = await createMilestone(ownerCtx, fx.memexId, { title: "Not started", ownerUserId: fx.actor.id, tag: { kind: "new", value: `stage-p${valueSeq}` } });
    for (const to of ["in_progress", "sign_off", "done"] as const) {
      expect(await refusal(changeMilestoneStage(ctx, fx.memexId, plan.handle, to, "a reason"))).toBeInstanceOf(
        ValidationError,
      );
    }
    expect((await rowOf(m.id)).stage).toBe("sign_off");
    expect(await stageEvents(m.id)).toHaveLength(1);
    expect(await stageEvents(plan.id)).toHaveLength(0);
  });

  it("a milestone of another Memex, or an absent one, is the same not-found", async () => {
    tagAc(AC(13));
    const m = await startedMilestone();
    expect(await refusal(changeMilestoneStage(ctx, other.memexId, m.handle, "sign_off"))).toBeInstanceOf(NotFoundError);
    expect(await refusal(changeMilestoneStage(ctx, fx.memexId, "ms-999999", "sign_off"))).toBeInstanceOf(NotFoundError);
    expect((await rowOf(m.id)).stage).toBe("in_progress");
  });

  it("is a person's act on the milestone page: any channel but rest_ui is refused before anything is written", async () => {
    tagAc(AC(32));
    const m = await startedMilestone();
    for (const channel of ["mcp", "in_app_agent"] as const) {
      const err = await refusal(changeMilestoneStage({ actorUserId: fx.member.id, channel }, fx.memexId, m.handle, "sign_off"));
      expect(err, channel).toBeInstanceOf(ValidationError);
      expect(err.message, channel).toMatch(/on the milestone page/);
    }
    expect((await rowOf(m.id)).stage).toBe("in_progress");
    expect(await stageEvents(m.id)).toHaveLength(0);
  });

  it("the stage is still never changed by update, and the refusal names every person-only move", async () => {
    tagAc(AC(21));
    const m = await startedMilestone();
    const err = await refusal(updateMilestone(ctx, fx.memexId, m.handle, { stage: "done" } as never));
    expect(err.message).toBe(
      "A milestone's stage is not changed by update. Starting, signing off, marking done and reopening are done by a person, on its page.",
    );
  });
});

// ── Mark done ────────────────────────────────────────────────────────────────

describe("Mark done", () => {
  it("is refused, naming what is missing, until every live Spec is Done and every AC is accepted", async () => {
    tagAc(AC(5));
    const m = await startedMilestone(2, 2);
    await changeMilestoneStage(ctx, fx.memexId, m.handle, "sign_off");

    let err = await refusal(changeMilestoneStage(ctx, fx.memexId, m.handle, "done"));
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).code).toBe(MILESTONE_NOT_READY_CODE);
    expect(err.message).toContain(m.specs[0].handle);
    expect(err.message).toContain(m.specs[1].handle);
    expect(err.message).toContain("ac-1");
    expect(err.message).toContain("ac-2");

    await markSpecsDone([m.specs[0]]);
    await runWithMemexId(fx.memexId, () =>
      db
        .update(milestoneAcs)
        .set({ acceptedAt: new Date(), acceptedBy: fx.member.name })
        .where(and(eq(milestoneAcs.milestoneId, m.id), eq(milestoneAcs.seq, 1))),
    );
    err = await refusal(changeMilestoneStage(ctx, fx.memexId, m.handle, "done"));
    expect(err.message).toContain(m.specs[1].handle);
    expect(err.message).not.toContain(m.specs[0].handle);
    expect(err.message).toContain("ac-2");
    expect(err.message).not.toMatch(/\bac-1\b/);

    const check = await getMarkDoneCheck(fx.memexId, m.handle);
    expect(check.ready).toBe(false);
    expect(check.specsNotDone.map((s) => s.handle)).toEqual([m.specs[1].handle]);
    expect(check.acsNotAccepted.map((a) => a.seq)).toEqual([2]);
    // The dialog's held lines are the server's words, one per thing that holds it.
    expect(check.heldLines).toEqual([
      `${m.specs[1].handle} ${check.specsNotDone[0].title} is not Done`,
      `ac-2 ${check.acsNotAccepted[0].statement} is not accepted`,
    ]);
    expect(check.summary[0]).toBe("1 Spec Done");

    expect((await rowOf(m.id)).stage).toBe("sign_off");
    expect((await rowOf(m.id)).doneAt).toBeNull();
  });

  it("an archived member does not hold Mark done (it is out of scope)", async () => {
    tagAc(AC(5));
    const m = await startedMilestone(2, 0);
    await changeMilestoneStage(ctx, fx.memexId, m.handle, "sign_off");
    await markSpecsDone([m.specs[0]]);
    await runWithMemexId(fx.memexId, () =>
      db.update(documents).set({ archivedAt: new Date(), archiveReason: "Dropped" }).where(eq(documents.id, m.specs[1].id)),
    );
    const res = await changeMilestoneStage(ctx, fx.memexId, m.handle, "done");
    expect(res.to).toBe("done");
  });

  it("writes done_at, done_record and the stage together, one stage_changed row carrying the date and the record, and milestone/done", async () => {
    tagAc(AC(5));
    tagAc(AC(24));
    tagAc(AC(18));
    tagAc(AC(13));
    tagAc(AC(31));
    const m = await readyMilestone(2, 1);
    const res = await changeMilestoneStage(ctx, fx.memexId, m.handle, "done");
    expect(res).toMatchObject({ from: "sign_off", to: "done" });
    expect(res.doneAt).toBeInstanceOf(Date);

    const row = await rowOf(m.id);
    expect(row.stage).toBe("done");
    expect(row.doneAt?.toISOString()).toBe(res.doneAt?.toISOString());
    const record = row.doneRecord as DoneRecord;
    expect(new Date(record.doneAt).getTime()).toBe(res.doneAt?.getTime());
    expect(res.doneRecord).toEqual(record);

    const rows = await stageEvents(m.id);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({
      fromValue: { stage: "sign_off" },
      toValue: { stage: "done", doneAt: record.doneAt, record },
      actorUserId: fx.member.id,
      actorName: fx.member.name,
      channel: "rest_ui",
    });
    // done_at is the transaction's now(), as is the history row's created_at: the same
    // instant to the microsecond, and the record's doneAt states it at full precision.
    const [same] = (await db.execute(sql`
      SELECT m.done_at = e.created_at AS "equal",
             to_char(m.done_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS iso
        FROM milestones m
        JOIN milestone_events e ON e.id = ${rows[1].id}::uuid
       WHERE m.document_id = ${m.id}::uuid`)) as unknown as Array<{ equal: boolean; iso: string }>;
    expect(same).toEqual({ equal: true, iso: record.doneAt });
    expect(captured.some((e) => e.entity === "milestone" && e.action === "done" && e.docId === m.id)).toBe(true);
  });

  it("the database refuses done_at or done_record outside stage 'done'", async () => {
    tagAc(AC(24));
    const m = await startedMilestone(1, 0);
    const violation = async (set: Partial<typeof milestones.$inferInsert>) => {
      const err = (await runWithMemexId(fx.memexId, () =>
        db.update(milestones).set(set).where(eq(milestones.documentId, m.id)),
      ).then(
        () => null,
        (e: unknown) => e as Error & { cause?: { message?: string; constraint?: string } },
      )) as (Error & { cause?: { message?: string; constraint?: string } }) | null;
      expect(err, "expected the database to refuse").not.toBeNull();
      return `${err?.message} ${err?.cause?.message ?? ""} ${err?.cause?.constraint ?? ""}`;
    };
    expect(await violation({ doneAt: new Date() })).toMatch(/milestones_done_iff_stage_done/);
    expect(await violation({ doneRecord: { any: 1 } })).toMatch(/milestones_done_iff_stage_done/);
  });

  it("succeeds with an open issue and with no ACs; the confirm read warns and the record lists the issue left open", async () => {
    tagAc(AC(14));
    tagAc(AC(5));
    const m = await readyMilestone(1, 0);
    await runWithMemexId(fx.memexId, () =>
      db.insert(issues).values({
        memexId: fx.memexId,
        docId: m.specs[0].id,
        seq: 1,
        title: "Totals round wrong",
        body: "Off by a penny",
        type: "bug",
        status: "open",
      }),
    );
    const check = await getMarkDoneCheck(fx.memexId, m.handle);
    expect(check).toMatchObject({
      handle: m.handle,
      stage: "sign_off",
      ready: true,
      specsNotDone: [],
      acsNotAccepted: [],
      warnings: { noAcs: true, openIssues: [{ issue: "issue-1", onSpec: m.specs[0].handle, title: "Totals round wrong" }] },
    });
    // The warning Alert's and the summary's words come with the check, one snapshot (dec-6).
    expect(check.warningText).toEqual({
      lead: "1 issue is still open and will be left open:",
      items: [`issue-1 on ${m.specs[0].handle}: Totals round wrong`],
      tail: "They stay open and are listed on the record.",
      noAcs: "This milestone has no ACs: nothing was accepted",
    });
    expect(check.summary).toEqual(["1 Spec Done", "0 won't do", "0 moved"]);
    expect(check.heldLines).toEqual([]);

    const res = await changeMilestoneStage(ctx, fx.memexId, m.handle, "done");
    const record = res.doneRecord as DoneRecord;
    expect(record.acs).toEqual([]);
    expect(record.issues.open).toEqual([{ issue: "issue-1", onSpec: m.specs[0].handle }]);
  });

  it("the record holds the plan, delivered, won't do vs archived elsewhere, moved, removed, ACs, people, target and time", async () => {
    tagAc(AC(24));
    tagAc(AC(14));
    tagAc(AC(22));
    tagAc(AC(35));
    const m = await startedMilestone(5, 1);
    const [delivered, wontDo, elsewhere, moved, left] = m.specs;
    await changeMilestoneStage(ctx, fx.memexId, m.handle, "sign_off");

    // Won't do and archived elsewhere: both archived members, told apart by t-5's
    // spec_archived row (`via`).
    await runWithMemexId(fx.memexId, async () => {
      await db
        .update(documents)
        .set({ archivedAt: new Date(), archiveReason: "Not needed", archivedByName: fx.member.name })
        .where(eq(documents.id, wontDo.id));
      await db
        .update(documents)
        .set({ archivedAt: new Date(), archiveReason: "Duplicate", archivedByName: fx.actor.name })
        .where(eq(documents.id, elsewhere.id));
      await db.insert(milestoneEvents).values([
        {
          memexId: fx.memexId,
          milestoneId: m.id,
          milestoneHandle: m.handle,
          specId: wontDo.id,
          specHandle: wontDo.handle,
          kind: "spec_archived",
          toValue: { via: "wont_do" },
          reason: "Not needed",
          actorUserId: fx.member.id,
          actorName: fx.member.name,
          channel: "rest_ui",
        },
        {
          memexId: fx.memexId,
          milestoneId: m.id,
          milestoneHandle: m.handle,
          specId: elsewhere.id,
          specHandle: elsewhere.handle,
          kind: "spec_archived",
          toValue: { via: "archive" },
          reason: "Duplicate",
          actorUserId: fx.actor.id,
          actorName: fx.actor.name,
          channel: "rest_ui",
        },
      ]);
    });

    // Moved: "Move here" into another milestone, with its reason (spec_left here and
    // spec_joined there, in one tag write). Left: a plain tag removal is not a move.
    valueSeq += 1;
    const next = await createMilestone(ownerCtx, fx.memexId, { title: "Next", ownerUserId: fx.actor.id, tag: { kind: "new", value: `stage-n${valueSeq}` } });
    await addSpecToMilestone(
      ctx,
      fx.memexId,
      await findMilestone(fx.memexId, next.handle),
      moved.handle,
      "Belongs with the next release",
      fx.member.id,
    );
    await removeTagFromDoc(ctx, fx.memexId, left.id, m.tagId);

    await markSpecsDone([delivered]);
    await acceptAllAcs(m.id, "Only in English for now");
    const [ac] = await db.select().from(milestoneAcs).where(eq(milestoneAcs.milestoneId, m.id));
    await runWithMemexId(fx.memexId, async () => {
      await db.insert(milestoneAcSpecs).values({
        memexId: fx.memexId,
        milestoneAcId: ac.id,
        specId: delivered.id,
        actorUserId: fx.member.id,
        actorName: fx.member.name,
        channel: "rest_ui",
      });
      await db.insert(milestoneAcEvidence).values([
        { memexId: fx.memexId, milestoneAcId: ac.id, body: "Demo recording", actorUserId: fx.member.id, actorName: fx.member.name, channel: "rest_ui" },
        {
          memexId: fx.memexId,
          milestoneAcId: ac.id,
          body: "Removed note",
          actorUserId: fx.member.id,
          actorName: fx.member.name,
          channel: "rest_ui",
          removedAt: new Date(),
          removedByName: fx.member.name,
        },
      ]);
    });

    const res = await changeMilestoneStage(ctx, fx.memexId, m.handle, "done");
    const record = res.doneRecord as DoneRecord;
    expect(record.originalPlan.targetDate).toBe("2026-12-01");
    expect(record.originalPlan.specs.map((s) => s.handle).sort()).toEqual(m.specs.map((s) => s.handle).sort());
    expect(record.originalPlan.acs).toHaveLength(1);
    expect(record.delivered).toEqual([{ id: delivered.id, handle: delivered.handle, title: `fixture ${delivered.handle}` }]);
    expect(record.wontDo).toEqual([
      { id: wontDo.id, handle: wontDo.handle, title: `fixture ${wontDo.handle}`, reason: "Not needed", by: fx.member.name },
    ]);
    expect(record.archivedElsewhere).toEqual([
      { id: elsewhere.id, handle: elsewhere.handle, title: `fixture ${elsewhere.handle}`, reason: "Duplicate", by: fx.actor.name },
    ]);
    expect(record.moved).toEqual([
      {
        id: moved.id,
        handle: moved.handle,
        title: `fixture ${moved.handle}`,
        toMilestone: next.handle,
        reason: "Belongs with the next release",
      },
    ]);
    expect(record.acs).toEqual([
      {
        seq: 1,
        statement: "People can do thing 1",
        acceptedBy: fx.member.name,
        acceptedAt: ac.acceptedAt?.toISOString(),
        note: "Looks right",
        exception: "Only in English for now",
        coveringSpecs: [delivered.handle],
        evidenceNotes: 1,
      },
    ]);
    expect(record.owner).toBe(fx.actor.name);
    expect(record.assignees).toEqual([fx.member.name]);
    expect(record.targetDate).toBe("2026-12-01");
    expect(record.issues).toEqual({ settled: [], open: [] });
    expect(record.time).toEqual({ elapsedDays: 0, activeDays: 0, reopenCount: 0 });
    // A planned Spec removed by a plain tag removal (no join elsewhere) is in `removed`
    // alone (dec-15), with who removed it; it is in no other bucket.
    expect(record.removed).toEqual([
      { id: left.id, handle: left.handle, title: `fixture ${left.handle}`, reason: null, by: fx.member.name },
    ]);
    const everyBucket = [...record.delivered, ...record.wontDo, ...record.moved, ...record.archivedElsewhere];
    expect(everyBucket.map((s) => s.handle)).not.toContain(left.handle);
    expect(record.originalPlan.specs.map((s) => s.handle)).toContain(left.handle);
  });

  it("only changes since Start count: a move during Plan and an archive before Start are not in the record", async () => {
    tagAc(AC(24));
    tagAc(AC(31));
    valueSeq += 1;
    const ms = await createMilestone(ownerCtx, fx.memexId, {
      title: `Plan-time changes ${valueSeq}`,
      ownerUserId: fx.actor.id,
      targetDate: "2026-12-01",
      tag: { kind: "new", value: `stage-pl${valueSeq}` },
    });
    const head = await findMilestone(fx.memexId, ms.handle);
    const kept = await seedSpec(fx.memexId);
    const movedInPlan = await seedSpec(fx.memexId);
    const archivedInPlan = await seedSpec(fx.memexId);
    await linkTag(fx.memexId, head.tag.id, [kept.id, movedInPlan.id, archivedInPlan.id]);

    // During Plan: one Spec moves to another milestone, one is archived (with its history row).
    valueSeq += 1;
    const other = await createMilestone(ownerCtx, fx.memexId, {
      title: "Elsewhere",
      ownerUserId: fx.actor.id,
      tag: { kind: "new", value: `stage-el${valueSeq}` },
    });
    await addSpecToMilestone(
      ctx,
      fx.memexId,
      await findMilestone(fx.memexId, other.handle),
      movedInPlan.handle,
      "Not this one",
      fx.member.id,
    );
    await runWithMemexId(fx.memexId, async () => {
      await db
        .update(documents)
        .set({ archivedAt: new Date(), archiveReason: "Out early" })
        .where(eq(documents.id, archivedInPlan.id));
      await db.insert(milestoneEvents).values({
        memexId: fx.memexId,
        milestoneId: ms.id,
        milestoneHandle: ms.handle,
        specId: archivedInPlan.id,
        specHandle: archivedInPlan.handle,
        kind: "spec_archived",
        toValue: { via: "archive" },
        reason: "Out early",
        actorUserId: fx.member.id,
        actorName: fx.member.name,
        channel: "rest_ui",
      });
    });

    await startMilestone(ownerCtx, fx.memexId, ms.handle);
    await changeMilestoneStage(ctx, fx.memexId, ms.handle, "sign_off");
    await markSpecsDone([kept]);
    const res = await changeMilestoneStage(ctx, fx.memexId, ms.handle, "done");
    const record = res.doneRecord as DoneRecord;
    expect(record.originalPlan.specs.map((s) => s.handle)).toEqual([kept.handle]);
    expect(record.delivered.map((s) => s.handle)).toEqual([kept.handle]);
    expect(record.moved).toEqual([]);
    expect(record.archivedElsewhere).toEqual([]);
    expect(record.wontDo).toEqual([]);
  });

  it("the record is a snapshot: a later member Spec reopen or restore leaves it unchanged", async () => {
    tagAc(AC(24));
    const m = await readyMilestone(2, 1);
    await changeMilestoneStage(ctx, fx.memexId, m.handle, "done");
    const before = await rowOf(m.id);
    await updateDocStatus(fx.memexId, m.specs[0].id, "build", { ctx, reason: "A regression turned up" });
    const [spec] = await db.select({ status: documents.status }).from(documents).where(eq(documents.id, m.specs[0].id));
    expect(spec.status).toBe("build");
    const after = await rowOf(m.id);
    expect(after.doneRecord).toEqual(before.doneRecord);
    expect(after.doneAt?.toISOString()).toBe(before.doneAt?.toISOString());
  });
});

// ── Reopen ───────────────────────────────────────────────────────────────────

describe("Reopen", () => {
  it("is refused without a reason; with one it lands on Sign off, clears done_at and the record, and history keeps the earlier completion", async () => {
    tagAc(AC(21));
    tagAc(AC(29));
    tagAc(AC(13));
    tagAc(AC(31));
    const m = await readyMilestone(1, 1);
    const done = await changeMilestoneStage(ctx, fx.memexId, m.handle, "done");

    for (const reason of [undefined, "", "  "]) {
      const err = await refusal(changeMilestoneStage(ctx, fx.memexId, m.handle, "sign_off", reason));
      expect((err as ValidationError).code).toBe(REOPEN_NEEDS_REASON_CODE);
    }
    expect((await rowOf(m.id)).stage).toBe("done");
    // Done can only reopen, to Sign off; never straight back to In progress or Plan.
    for (const to of ["in_progress", "plan"] as const) {
      expect(await refusal(changeMilestoneStage(ctx, fx.memexId, m.handle, to, "a reason"))).toBeInstanceOf(
        ValidationError,
      );
    }

    const res = await changeMilestoneStage(ctx, fx.memexId, m.handle, "sign_off", "A bug reached customers");
    expect(res).toMatchObject({ from: "done", to: "sign_off", reason: "A bug reached customers", doneAt: null, doneRecord: null });
    const row = await rowOf(m.id);
    expect(row).toMatchObject({ stage: "sign_off", doneAt: null, doneRecord: null });

    const rows = await stageEvents(m.id);
    expect(rows.map((r) => (r.toValue as { stage: string }).stage)).toEqual(["sign_off", "done", "sign_off"]);
    expect((rows[1].toValue as { record: DoneRecord }).record).toEqual(done.doneRecord);
    expect(rows[2]).toMatchObject({
      fromValue: { stage: "done", doneAt: done.doneRecord?.doneAt },
      reason: "A bug reached customers",
      actorUserId: fx.member.id,
      actorName: fx.member.name,
      channel: "rest_ui",
    });
    expect(captured.some((e) => e.entity === "milestone" && e.action === "reopened" && e.docId === m.id)).toBe(true);
  });

  it("active time excludes every Done → reopen interval, across two reopens, and counts the reopens", async () => {
    tagAc(AC(22));
    tagAc(AC(29));
    const m = await readyMilestone(1, 0);
    await changeMilestoneStage(ctx, fx.memexId, m.handle, "done");
    await changeMilestoneStage(ctx, fx.memexId, m.handle, "sign_off", "First reopen");
    await changeMilestoneStage(ctx, fx.memexId, m.handle, "done");
    await changeMilestoneStage(ctx, fx.memexId, m.handle, "sign_off", "Second reopen");

    // Backdate the history: started 30 days ago, Sign off at -25, Done at -20, reopened
    // at -15, Done at -10, reopened at -5. Ten days spent Done are dead time.
    await runWithMemexId(fx.memexId, async () => {
      await db.execute(sql`UPDATE milestones SET started_at = now() - interval '30 days' WHERE document_id = ${m.id}::uuid`);
      const rows = await stageEvents(m.id);
      const offsets = [25, 20, 15, 10, 5];
      expect(rows).toHaveLength(offsets.length);
      for (const [i, r] of rows.entries()) {
        await db.execute(
          sql`UPDATE milestone_events SET created_at = now() - make_interval(days => ${offsets[i]}) WHERE id = ${r.id}::uuid`,
        );
      }
    });

    const res = await changeMilestoneStage(ctx, fx.memexId, m.handle, "done");
    expect((res.doneRecord as DoneRecord).time).toEqual({ elapsedDays: 30, activeDays: 20, reopenCount: 2 });
  });
});

// ── Done refusals on the stage path ─────────────────────────────────────────

describe("while Done", () => {
  it("only a reopen moves the stage; the refusal says how", async () => {
    tagAc(AC(23));
    const m = await readyMilestone(1, 0);
    await changeMilestoneStage(ctx, fx.memexId, m.handle, "done");
    const err = await refusal(changeMilestoneStage(ctx, fx.memexId, m.handle, "done"));
    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).code).toBe(MILESTONE_DONE_CODE);
    expect(err.message).toMatch(/already Done.*Reopen the milestone to change this/s);
  });
});
