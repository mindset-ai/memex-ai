// spec-599 t-2 (dec-4, dec-5; s-2 "Enforcement and storage") — archiving and restoring a
// milestone, against a real Postgres.
//
// What this file proves:
//   - archive and restore both need a reason, refused before anything is written (ac-10);
//   - a milestone archives from every stage, its bound tag with it, and restore brings back
//     the milestone, its tag and its Specs, who, when and why recorded on both, the history
//     kept whole (ac-1, ac-2, ac-5);
//   - restore lands at the bottom of the ranking, the move recorded as rank_changed (ac-13);
//   - every milestone write on an archived milestone is refused with "ms-N is archived.
//     Restore it to change it." and MILESTONE_ARCHIVED_CODE, writing nothing, while an absent
//     handle or another Memex's archived milestone stays the plain not-found (ac-17, std-7);
//   - the reads: the live listings leave it out, the Archived listing and the milestone read
//     carry who, when and why, and the burn-up's Archived line and tile are derived on read
//     from the history, gone again on the next read after a restore (ac-19).
// The forced failure of the tag step is archive-restore-atomic.spec-599 (its own file,
// because it replaces the tag step's module); the restricted-role twin is
// archive-restore.spec-599.rls-restricted.
//
// Fixtures follow std-37: fresh Memexes per file, fresh milestones per case.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, asc, eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { MILESTONE_ARCHIVED_CODE, MILESTONE_OWN_SECTION_TYPE } from "@memex/shared";
import { db } from "../../db/connection.js";
import { documentTags, documents, milestoneAcs, milestoneEvents, milestones, tags } from "../../db/schema.js";
import { NotFoundError, ValidationError } from "../../types/errors.js";
import type { RequestCtx } from "../mutate.js";
import {
  addMilestoneAc,
  addMilestoneSection,
  archiveMilestone,
  changeMilestoneStage,
  createMilestone,
  editMilestoneAc,
  editMilestoneAcEvidence,
  getMilestone,
  listArchivedMilestones,
  listMilestones,
  pauseMilestone,
  rankMilestone,
  readBurnup,
  removeMilestoneAc,
  reorderMilestoneSpecs,
  restoreMilestone,
  setMilestoneAcAcceptance,
  settleIssue,
  settleLeftoverSpec,
  startMilestone,
  updateMilestone,
} from "./index.js";
import { cleanupMilestoneFixtures, seedMilestoneMemex, type MilestoneFixtureMemex } from "./__test__/fixtures.js";
import {
  markDoneThroughStageMachine,
  seedAcceptanceMilestone,
  signOffAcceptanceMilestone,
  startAcceptanceMilestone,
  type AcceptanceFixture,
} from "./__test__/acceptance-fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-599/acs/ac-${n}`;
const REASON = "Superseded by the payments milestone";
const archivedWords = (handle: string) => `${handle} is archived. Restore it to change it.`;
const DAY_MS = 86_400_000;

let fx: MilestoneFixtureMemex;
let other: MilestoneFixtureMemex;
let empty: MilestoneFixtureMemex;
let ctx: RequestCtx & { readonly channel: "rest_ui" };
let label = 0;

beforeAll(async () => {
  fx = await seedMilestoneMemex("s599ar");
  other = await seedMilestoneMemex("s599ar-other");
  empty = await seedMilestoneMemex("s599ar-empty");
  ctx = { actorUserId: fx.actor.id, channel: "rest_ui" };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

type Stage = "plan" | "in_progress" | "sign_off" | "done";

/** A milestone with one AC and one member Spec, moved through the real writes to `stage`. */
async function milestoneAt(stage: Stage, memex: MilestoneFixtureMemex = fx): Promise<AcceptanceFixture> {
  label += 1;
  const ms = await seedAcceptanceMilestone(memex, `ar${label}`);
  if (stage === "in_progress") await startAcceptanceMilestone(memex, ms);
  if (stage === "sign_off" || stage === "done") await signOffAcceptanceMilestone(memex, ms);
  if (stage === "done") {
    await db.update(documents).set({ status: "done", statusChangedAt: new Date() }).where(eq(documents.id, ms.member.id));
    await markDoneThroughStageMachine(memex, ms);
  }
  return ms;
}

async function docRow(ms: AcceptanceFixture) {
  const [row] = await db.select().from(documents).where(eq(documents.id, ms.milestoneId));
  return row;
}

async function tagRow(ms: AcceptanceFixture) {
  const [row] = await db.select().from(tags).where(eq(tags.id, ms.tagId));
  return row;
}

async function events(ms: AcceptanceFixture) {
  return db
    .select()
    .from(milestoneEvents)
    .where(eq(milestoneEvents.milestoneId, ms.milestoneId))
    .orderBy(asc(milestoneEvents.createdAt), asc(milestoneEvents.id));
}

/** Everything a refused write must leave as it was. */
async function snapshot(ms: AcceptanceFixture): Promise<string> {
  const [m] = await db.select().from(milestones).where(eq(milestones.documentId, ms.milestoneId));
  const acs = await db.select().from(milestoneAcs).where(eq(milestoneAcs.milestoneId, ms.milestoneId)).orderBy(asc(milestoneAcs.seq));
  const links = await db.select().from(documentTags).where(eq(documentTags.tagId, ms.tagId));
  const member = await db.select({ boardKey: documents.boardKey, pausedAt: documents.pausedAt }).from(documents).where(eq(documents.id, ms.member.id));
  return JSON.stringify({ m, doc: await docRow(ms), tag: await tagRow(ms), acs, links: links.length, member, ev: (await events(ms)).length });
}

async function refusal(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => null,
    (e: unknown) => e,
  );
}

describe("spec-599 t-2: a reason is required (ac-10)", () => {
  it("archive refuses a missing or blank reason, writing nothing", async () => {
    tagAc(AC(10));
    const ms = await milestoneAt("in_progress");
    const before = await snapshot(ms);
    for (const reason of [undefined, null, "", "   "]) {
      const err = await refusal(archiveMilestone(ctx, fx.memexId, ms.handle, reason));
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as Error).message).toBe("Archiving a milestone needs a reason: say why.");
    }
    expect(await snapshot(ms)).toBe(before);
  });

  it("restore refuses a missing or blank reason, writing nothing", async () => {
    tagAc(AC(10));
    const ms = await milestoneAt("in_progress");
    await archiveMilestone(ctx, fx.memexId, ms.handle, REASON);
    const before = await snapshot(ms);
    for (const reason of [undefined, null, "", "   "]) {
      const err = await refusal(restoreMilestone(ctx, fx.memexId, ms.handle, reason));
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as Error).message).toBe("Restoring a milestone needs a reason: say why.");
    }
    expect(await snapshot(ms)).toBe(before);
  });
});

describe("spec-599 t-2: archive and restore at every stage, the tag with it (ac-1, ac-2, ac-5)", () => {
  for (const stage of ["plan", "in_progress", "sign_off", "done"] as const) {
    it(`archives a milestone in ${stage} with its tag, and restores milestone, tag and Specs`, async () => {
      tagAc(AC(1));
      tagAc(AC(2));
      tagAc(AC(5));
      tagAc(AC(10));
      const ms = await milestoneAt(stage);
      const historyBefore = await events(ms);

      const archived = await archiveMilestone(ctx, fx.memexId, ms.handle, `  ${REASON}  `);
      expect(archived).toMatchObject({ id: ms.milestoneId, handle: ms.handle, tagId: ms.tagId });

      // Who, when and why, on the documents row and the history row; the tag archived with it.
      const doc = await docRow(ms);
      expect(doc.archivedAt).not.toBeNull();
      expect(doc.archiveReason).toBe(REASON);
      expect(doc.archivedByUserId).toBe(fx.actor.id);
      expect(doc.archivedByName).toBe(fx.actor.name);
      const tag = await tagRow(ms);
      expect(tag.archivedAt).not.toBeNull();
      expect(tag.archivedByUserId).toBe(fx.actor.id);
      expect(tag.archivedByName).toBe(fx.actor.name);
      const afterArchive = await events(ms);
      const archivedRow = afterArchive.find((e) => e.kind === "archived");
      expect(archivedRow).toMatchObject({ reason: REASON, actorUserId: fx.actor.id, actorName: fx.actor.name, channel: "rest_ui" });
      // One clock: the banner's archived_at and the burn-up's Archived line (the event) agree.
      expect(doc.archivedAt).toEqual(archivedRow?.createdAt);
      // The stage is untouched, and the Specs keep the tag.
      const [m] = await db.select().from(milestones).where(eq(milestones.documentId, ms.milestoneId));
      expect(m.stage).toBe(stage);
      expect(await db.select().from(documentTags).where(eq(documentTags.tagId, ms.tagId))).toHaveLength(1);

      const restored = await restoreMilestone(ctx, fx.memexId, ms.handle, "Back on the roadmap");
      expect(restored).toMatchObject({ id: ms.milestoneId, handle: ms.handle, stage, tagId: ms.tagId });
      const back = await docRow(ms);
      expect(back).toMatchObject({ archivedAt: null, archiveReason: null, archivedByUserId: null, archivedByName: null });
      expect(await tagRow(ms)).toMatchObject({ archivedAt: null, archivedByUserId: null, archivedByName: null });
      const [after] = await db.select().from(milestones).where(eq(milestones.documentId, ms.milestoneId));
      expect(after.stage).toBe(stage);
      expect(await db.select().from(documentTags).where(eq(documentTags.tagId, ms.tagId))).toHaveLength(1);

      // The history is kept whole: every row from before is still there, then archived,
      // restored and (unless Done, which has no place in Priorities) rank_changed.
      const history = await events(ms);
      expect(history.map((e) => e.id)).toEqual(expect.arrayContaining(historyBefore.map((e) => e.id)));
      const added = history.slice(historyBefore.length).map((e) => e.kind).sort();
      expect(added).toEqual(stage === "done" ? ["archived", "restored"] : ["archived", "rank_changed", "restored"]);
      const restoredRow = history.find((e) => e.kind === "restored");
      expect(restoredRow).toMatchObject({
        reason: "Back on the roadmap",
        actorUserId: fx.actor.id,
        actorName: fx.actor.name,
        channel: "rest_ui",
        toValue: { stage },
      });
      // The milestone reads at its stage again, live.
      const detail = await getMilestone(fx.memexId, ms.milestoneId);
      expect(detail).toMatchObject({ stage, archivedAt: null, archived: null });
    });
  }
});

describe("spec-599 t-2: restore lands at the bottom of the ranking (ac-13)", () => {
  it("places the restored milestone last and records the move as rank_changed with the reason", async () => {
    tagAc(AC(13));
    const memex = await seedMilestoneMemex("s599ar-rank");
    const mctx: RequestCtx = { actorUserId: memex.actor.id, channel: "rest_ui" };
    const made = [];
    for (const n of [1, 2, 3]) {
      made.push(
        await createMilestone(mctx, memex.memexId, { title: `Ranked ${n}`, ownerUserId: memex.actor.id, tag: { kind: "new", value: `rank-${n}` } }),
      );
    }
    const [first, second, third] = made;
    await archiveMilestone(mctx, memex.memexId, first.handle, "Parked for now");
    expect((await listMilestones(memex.memexId)).map((m) => m.handle)).toEqual([second.handle, third.handle]);

    const restored = await restoreMilestone(mctx, memex.memexId, first.handle, "Picked back up");
    expect(restored.position).toBe(3);
    expect((await listMilestones(memex.memexId)).map((m) => m.handle)).toEqual([second.handle, third.handle, first.handle]);
    const [row] = await db.select().from(milestones).where(eq(milestones.documentId, first.id));
    expect(row.rankKey).toBe(restored.rankKey);

    const ranks = await db
      .select()
      .from(milestoneEvents)
      .where(and(eq(milestoneEvents.milestoneId, first.id), eq(milestoneEvents.kind, "rank_changed")));
    expect(ranks).toHaveLength(1);
    expect(ranks[0]).toMatchObject({
      reason: "Picked back up",
      fromValue: { position: null },
      toValue: { position: 3 },
      actorUserId: memex.actor.id,
      channel: "rest_ui",
    });
    // A person can drag it up again: the ranking's own write.
    await rankMilestone(mctx, memex.memexId, first.handle, { top: true });
    expect((await listMilestones(memex.memexId)).map((m) => m.handle)).toEqual([first.handle, second.handle, third.handle]);
  });

  it("a restored Done milestone gets the bottom key too, with no Priorities position and no rank row", async () => {
    tagAc(AC(13));
    const ms = await milestoneAt("done");
    await archiveMilestone(ctx, fx.memexId, ms.handle, REASON);
    const restored = await restoreMilestone(ctx, fx.memexId, ms.handle, "Record wanted back");
    expect(restored.position).toBeNull();
    expect((await events(ms)).filter((e) => e.kind === "rank_changed")).toEqual([]);
    const [mine] = await db.select({ key: milestones.rankKey }).from(milestones).where(eq(milestones.documentId, ms.milestoneId));
    const all = await db.select({ key: milestones.rankKey }).from(milestones).where(eq(milestones.memexId, fx.memexId));
    expect(all.every((r) => Buffer.compare(Buffer.from(r.key), Buffer.from(mine.key)) <= 0)).toBe(true);
  });
});

describe("spec-599 t-2: an archived milestone is read-only (ac-17)", () => {
  it("refuses every milestone write with the archived words and code, writing nothing", async () => {
    tagAc(AC(17));
    const ms = await milestoneAt("in_progress");
    // A second AC (for edit / remove / acceptance / evidence) and a second member (for order).
    const ac2 = await addMilestoneAc(ctx, fx.memexId, ms.handle, "Refunds work");
    await archiveMilestone(ctx, fx.memexId, ms.handle, REASON);
    const before = await snapshot(ms);
    const h = ms.handle;
    const writes: Array<[string, () => Promise<unknown>]> = [
      ["rename", () => updateMilestone(ctx, fx.memexId, h, { title: "Renamed" })],
      ["people: owner", () => updateMilestone(ctx, fx.memexId, h, { ownerUserId: fx.member.id })],
      ["people: assignees", () => updateMilestone(ctx, fx.memexId, h, { assigneeUserIds: [fx.member.id] })],
      ["target", () => updateMilestone(ctx, fx.memexId, h, { targetDate: "2027-01-15" })],
      ["AC add", () => addMilestoneAc(ctx, fx.memexId, h, "Another AC")],
      ["AC edit", () => editMilestoneAc(ctx, fx.memexId, h, ac2.seq, "Refunds work, quickly")],
      ["AC remove", () => removeMilestoneAc(ctx, fx.memexId, h, ac2.seq, { reason: "Not needed" })],
      ["acceptance", () => setMilestoneAcAcceptance(ctx, fx.memexId, h, ms.seq, { kind: "accept" })],
      ["evidence", () => editMilestoneAcEvidence(ctx, fx.memexId, h, ms.seq, { add: "Demoed on Friday" })],
      ["rank", () => rankMilestone(ctx, fx.memexId, h, { top: true })],
      ["order of work", () => reorderMilestoneSpecs(ctx, fx.memexId, h, [ms.member.handle])],
      ["stage", () => changeMilestoneStage(ctx, fx.memexId, h, "sign_off")],
      ["pause", () => pauseMilestone(fx.memexId, h, { reason: "Waiting on legal" }, ctx)],
      ["start", () => startMilestone(ctx, fx.memexId, h)],
      ["archive again", () => archiveMilestone(ctx, fx.memexId, h, "Twice")],
      ["need section", () => addMilestoneSection(ctx, fx.memexId, h, { sectionType: MILESTONE_OWN_SECTION_TYPE, title: "Risks", content: "None" })],
      ["leftover: won't do", () => settleLeftoverSpec(ctx, fx.memexId, h, ms.member.handle, { wontDo: { reason: "Dropped" } })],
      ["leftover: move", () => settleLeftoverSpec(ctx, fx.memexId, h, ms.member.handle, { moveTo: { milestone: "ms-1", reason: "Fits there" } })],
      ["issue settle", () => settleIssue(ctx, fx.memexId, h, { spec: ms.member.handle, issue: "issue-1" }, { wontFix: { reason: "Not needed" } })],
    ];
    for (const [what, write] of writes) {
      const err = await refusal(write());
      expect(err, what).toBeInstanceOf(ValidationError);
      expect(err, what).toMatchObject({ code: MILESTONE_ARCHIVED_CODE, message: archivedWords(h) });
    }
    expect(await snapshot(ms)).toBe(before);
  });

  it("an absent handle, or another Memex's archived milestone, is the plain not-found (std-7)", async () => {
    tagAc(AC(17));
    // `empty` has no milestones; `other` has an archived ms-N under the same handle shape.
    const theirs = await milestoneAt("in_progress", other);
    await archiveMilestone({ actorUserId: other.actor.id, channel: "rest_ui" }, other.memexId, theirs.handle, REASON);
    const ectx: RequestCtx & { readonly channel: "rest_ui" } = { actorUserId: empty.actor.id, channel: "rest_ui" };
    for (const handle of [theirs.handle, "ms-9999"]) {
      for (const write of [
        () => updateMilestone(ectx, empty.memexId, handle, { title: "x" }),
        () => addMilestoneAc(ectx, empty.memexId, handle, "x"),
        () => rankMilestone(ectx, empty.memexId, handle, { top: true }),
        () => reorderMilestoneSpecs(ectx, empty.memexId, handle, []),
        () => pauseMilestone(empty.memexId, handle, { reason: "x" }, ectx),
        () => archiveMilestone(ectx, empty.memexId, handle, REASON),
        () => restoreMilestone(ectx, empty.memexId, handle, REASON),
      ]) {
        const err = await refusal(write());
        expect(err).toBeInstanceOf(NotFoundError);
        expect((err as Error).message).not.toMatch(/archived/);
      }
    }
  });

  it("restore of a live milestone is not-found, writing nothing", async () => {
    tagAc(AC(17));
    const ms = await milestoneAt("plan");
    const before = await snapshot(ms);
    expect(await refusal(restoreMilestone(ctx, fx.memexId, ms.handle, REASON))).toBeInstanceOf(NotFoundError);
    expect(await snapshot(ms)).toBe(before);
  });
});

describe("spec-599 t-2: archived reads (ac-5, ac-19)", () => {
  it("the live listings leave it out; the Archived listing and the milestone read carry who, when and why", async () => {
    tagAc(AC(5));
    const memex = await seedMilestoneMemex("s599ar-reads");
    const ms = await milestoneAt("in_progress", memex);
    const mctx: RequestCtx = { actorUserId: memex.actor.id, channel: "rest_ui" };
    await archiveMilestone(mctx, memex.memexId, ms.handle, REASON);

    expect((await listMilestones(memex.memexId)).map((m) => m.handle)).not.toContain(ms.handle);
    expect((await listMilestones(memex.memexId, { stage: "in_progress" })).map((m) => m.handle)).not.toContain(ms.handle);
    const archived = await listArchivedMilestones(memex.memexId);
    expect(archived).toHaveLength(1);
    expect(archived[0]).toMatchObject({
      id: ms.milestoneId,
      handle: ms.handle,
      stage: "in_progress",
      specCount: 1,
      owner: { userId: memex.actor.id },
      tag: { id: ms.tagId },
      archive: { byName: memex.actor.name, reason: REASON },
    });
    expect(archived[0].archive.text).toMatch(new RegExp(`^Archived \\d+ \\w+ by ${memex.actor.name}: ${REASON}$`));

    const detail = await getMilestone(memex.memexId, ms.milestoneId);
    expect(detail?.stage).toBe("in_progress");
    expect(detail?.archived).toMatchObject({ byName: memex.actor.name, reason: REASON });
    expect(detail?.archived?.at).toEqual(detail?.archivedAt);

    await restoreMilestone(mctx, memex.memexId, ms.handle, "Back again");
    expect(await listArchivedMilestones(memex.memexId)).toHaveLength(0);
    expect((await listMilestones(memex.memexId)).map((m) => m.handle)).toContain(ms.handle);
    expect((await getMilestone(memex.memexId, ms.milestoneId))?.archived).toBeNull();
    // Another Memex's archive never shows here.
    expect((await listArchivedMilestones(empty.memexId)).length).toBe(0);
  });

  it("the burn-up's Archived line and tile are derived on read from the history, and a restore clears them", async () => {
    tagAc(AC(19));
    const ms = await milestoneAt("in_progress");
    expect((await readBurnup(fx.memexId, { id: ms.milestoneId })).archived).toBeNull();

    await archiveMilestone(ctx, fx.memexId, ms.handle, REASON);
    const [row] = await db
      .select()
      .from(milestoneEvents)
      .where(and(eq(milestoneEvents.milestoneId, ms.milestoneId), eq(milestoneEvents.kind, "archived")));
    const later = new Date(row.createdAt.getTime() + 3 * DAY_MS);
    const burnup = await readBurnup(fx.memexId, { id: ms.milestoneId }, { now: later });
    const days = Math.round((Date.parse("2026-12-01T00:00:00Z") - Date.parse(`${row.createdAt.toISOString().slice(0, 10)}T00:00:00Z`)) / DAY_MS);
    expect(burnup.archived).toEqual({
      at: row.createdAt,
      date: row.createdAt.toISOString().slice(0, 10),
      byName: fx.actor.name,
      reason: REASON,
      daysBeforeTarget: days,
      targetText:
        days === 0
          ? "Archived on its target date"
          : `Archived ${Math.abs(days)} ${Math.abs(days) === 1 ? "day" : "days"} ${days > 0 ? "before" : "after"} target`,
    });
    // The series stops at the Archived line, though the read is three days later.
    expect(burnup.until).toEqual(row.createdAt);
    expect(burnup.points.at(-1)?.date).toBe(row.createdAt.toISOString().slice(0, 10));

    await restoreMilestone(ctx, fx.memexId, ms.handle, "Back again");
    const after = await readBurnup(fx.memexId, { id: ms.milestoneId }, { now: later });
    expect(after.archived).toBeNull();
    expect(after.until).toEqual(later);
  });
});

// ── lock order and the leftover race ───────────────────────────────────────

type Holder = { pid: number; release: () => void; done: Promise<void> };

/** A transaction that runs `take` (its locks), reports its backend pid, and holds until released. */
async function hold(take: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<unknown>): Promise<Holder> {
  let release: () => void = () => {};
  const held = new Promise<void>((r) => (release = r));
  let ready: (pid: number) => void = () => {};
  const isReady = new Promise<number>((r) => (ready = r));
  const done = db.transaction(async (tx) => {
    const [{ pid }] = (await tx.execute(sql`SELECT pg_backend_pid() AS pid`)) as unknown as Array<{ pid: number }>;
    await take(tx);
    ready(pid);
    await held;
  });
  return { pid: await isReady, release, done };
}

/** The backend in THIS test database that `holder` blocks, once one is (polled, 5s cap). */
async function blockedBy(holderPid: number): Promise<number | null> {
  for (let i = 0; i < 250; i += 1) {
    const rows = (await db.execute(
      sql`SELECT pid FROM pg_stat_activity
           WHERE datname = current_database() AND ${holderPid}::int = ANY(pg_blocking_pids(pid))`,
    )) as unknown as Array<{ pid: number }>;
    if (rows.length > 0) return rows[0].pid;
    await new Promise((r) => setTimeout(r, 20));
  }
  return null;
}

/** True when a third transaction can lock the tag row at once (no one holds it). */
async function tagRowFree(tagId: string): Promise<boolean> {
  return db
    .transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '200ms'`);
      await tx.select({ id: tags.id }).from(tags).where(eq(tags.id, tagId)).for("no key update");
      return true;
    })
    .catch(() => false);
}

describe("spec-599 t-2: the milestone row is locked before the tag row (ac-18)", () => {
  it("archive: queued on the milestone row, it holds no lock on the tag row", async () => {
    tagAc(AC(18));
    const ms = await milestoneAt("in_progress");
    const holder = await hold((tx) => tx.select().from(milestones).where(eq(milestones.documentId, ms.milestoneId)).for("no key update"));
    const archive = archiveMilestone(ctx, fx.memexId, ms.handle, REASON);
    const waiter = await blockedBy(holder.pid);
    expect(waiter, "the archive waits on the holder's milestone row").not.toBeNull();
    expect(await tagRowFree(ms.tagId)).toBe(true);
    holder.release();
    await holder.done;
    await archive;
    expect((await tagRow(ms)).archivedAt).not.toBeNull();
  });

  it("restore: the rank lock first, then the milestone row; the tag row is untouched while it waits", async () => {
    tagAc(AC(18));
    const ms = await milestoneAt("in_progress");
    await archiveMilestone(ctx, fx.memexId, ms.handle, REASON);
    const holder = await hold((tx) => tx.select().from(milestones).where(eq(milestones.documentId, ms.milestoneId)).for("no key update"));
    const restore = restoreMilestone(ctx, fx.memexId, ms.handle, "Back");
    const waiter = await blockedBy(holder.pid);
    expect(waiter, "the restore waits on the holder's milestone row").not.toBeNull();
    const advisory = (await db.execute(
      sql`SELECT count(*)::int AS n FROM pg_locks WHERE pid = ${waiter as number}::int AND locktype = 'advisory' AND granted`,
    )) as unknown as Array<{ n: number }>;
    expect(advisory[0].n, "the milestone-rank lock is already held").toBeGreaterThan(0);
    expect(await tagRowFree(ms.tagId)).toBe(true);
    holder.release();
    await holder.done;
    await restore;
    expect((await tagRow(ms)).archivedAt).toBeNull();
  });
});

describe("spec-599 t-2: a leftover's won't do can't land on a just-archived milestone (ac-17)", () => {
  it("an archive committing after the leftover's read refuses the won't do, writing nothing", async () => {
    tagAc(AC(17));
    const ms = await milestoneAt("sign_off");
    // Hold the leftover Spec's row, so the won't do passes its unlocked read and then waits.
    const holder = await hold((tx) => tx.select().from(documents).where(eq(documents.id, ms.member.id)).for("update"));
    const settle = settleLeftoverSpec(ctx, fx.memexId, ms.handle, ms.member.handle, { wontDo: { reason: "Dropped" } }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(await blockedBy(holder.pid), "the won't do waits on the Spec row").not.toBeNull();
    // The milestone is archived meanwhile (it touches no Spec row), then the Spec is let go.
    await archiveMilestone(ctx, fx.memexId, ms.handle, REASON);
    holder.release();
    await holder.done;

    expect(await settle).toMatchObject({ code: MILESTONE_ARCHIVED_CODE, message: archivedWords(ms.handle) });
    const [spec] = await db.select().from(documents).where(eq(documents.id, ms.member.id));
    expect(spec.archivedAt).toBeNull();
    expect((await events(ms)).filter((e) => e.kind === "spec_archived")).toEqual([]);
  });
});
