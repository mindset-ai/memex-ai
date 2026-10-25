// spec-593 t-2 (dec-5, dec-6; ac-11, ac-17) — addScopeChangeReason, the one reason write,
// now also answers an archive, writes both rows of a move, and stamps the reason's own
// channel. Every case runs through the module's public entry point.
//
// ac-11's "no longer pending" half is pending-reasons' read (spec-593 t-1): the last case
// archives a member of a STARTED milestone and asserts the change is pending until its
// reason is added, and not after (spec-593 t-3; the REST twin is
// routes/milestones-pending.spec-593.integration.test.ts).

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { asc, eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { SCOPE_REASON_EXISTS_CODE } from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import { milestoneEvents, type MilestoneEvent } from "../../db/schema.js";
import { bus, type ChangeEvent } from "../bus.js";
import type { RequestCtx } from "../mutate.js";
import { archiveDoc } from "../documents.js";
import { removeTagFromDoc, setTagOnDoc } from "../tags.js";
import { ConflictError } from "../../types/errors.js";
import {
  addScopeChangeReason,
  addSpecToMilestone,
  createMilestone,
  findMilestone,
  getMilestone,
  listMilestoneHistory,
  readPendingReasons,
  startMilestone,
} from "./index.js";
import { cleanupMilestoneFixtures, linkTag, seedMilestoneMemex, seedSpec, type MilestoneFixtureMemex } from "./__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-593/acs/ac-${n}`;

let fx: MilestoneFixtureMemex;
/** The scope change's own actor (who tagged, moved or archived the Spec). */
let tagger: RequestCtx;
/** A person adding a reason on the page. */
let web: RequestCtx;
/** The same person adding a reason through a coding agent. */
let agent: RequestCtx;
let captured: ChangeEvent[] = [];
let unsubscribe: () => void = () => {};

beforeAll(async () => {
  fx = await seedMilestoneMemex("msreason593");
  tagger = { actorUserId: fx.actor.id, channel: "in_app_agent" };
  web = { actorUserId: fx.member.id, channel: "rest_ui" };
  agent = { actorUserId: fx.member.id, channel: "mcp" };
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

async function newMilestone() {
  valueSeq += 1;
  const ms = await createMilestone({ actorUserId: fx.actor.id, channel: "rest_ui" }, fx.memexId, {
    title: `Reasons 593 ${valueSeq}`,
    ownerUserId: fx.actor.id,
    tag: { kind: "new", value: `reasons-593-${valueSeq}` },
  });
  const head = await findMilestone(fx.memexId, ms.handle);
  return { ...ms, head };
}

async function eventsOf(milestoneId: string): Promise<MilestoneEvent[]> {
  return runWithMemexId(fx.memexId, async () =>
    db
      .select()
      .from(milestoneEvents)
      .where(eq(milestoneEvents.milestoneId, milestoneId))
      .orderBy(asc(milestoneEvents.createdAt), asc(milestoneEvents.id)),
  );
}

async function onlyEvent(milestoneId: string, kind: MilestoneEvent["kind"]): Promise<MilestoneEvent> {
  const rows = (await eventsOf(milestoneId)).filter((e) => e.kind === kind);
  expect(rows, `${kind} rows`).toHaveLength(1);
  return rows[0];
}

async function eventById(id: string): Promise<MilestoneEvent> {
  const [row] = await db.select().from(milestoneEvents).where(eq(milestoneEvents.id, id));
  return row;
}

/** A Spec on milestone `from`, moved to `to` by one plain tag write (dec-15: no reason). */
async function reasonlessMove() {
  const from = await newMilestone();
  const to = await newMilestone();
  const spec = await seedSpec(fx.memexId);
  await setTagOnDoc(tagger, fx.memexId, spec.id, from.head.tag, fx.actor.id);
  await setTagOnDoc(tagger, fx.memexId, spec.id, to.head.tag, fx.actor.id);
  const left = await onlyEvent(from.id, "spec_left");
  const joined = await onlyEvent(to.id, "spec_joined");
  // done-record.ts's pairing: same Spec, same created_at, on another milestone.
  expect(joined.specId).toBe(left.specId);
  expect(joined.createdAt.getTime()).toBe(left.createdAt.getTime());
  expect(left.reason).toBeNull();
  expect(joined.reason).toBeNull();
  return { from, to, spec, left, joined };
}

type TestMilestone = Awaited<ReturnType<typeof newMilestone>>;

/** A Spec tagged onto `from`, then moved to `to` by one plain tag write. */
async function specMovedBetween(from: TestMilestone, to: TestMilestone) {
  const spec = await seedSpec(fx.memexId);
  await setTagOnDoc(tagger, fx.memexId, spec.id, from.head.tag, fx.actor.id);
  await setTagOnDoc(tagger, fx.memexId, spec.id, to.head.tag, fx.actor.id);
  const [left] = (await eventsOf(from.id)).filter((e) => e.kind === "spec_left" && e.specId === spec.id);
  const [joined] = (await eventsOf(to.id)).filter((e) => e.kind === "spec_joined" && e.specId === spec.id);
  expect(left && joined, "the move's two rows").toBeTruthy();
  return { left, joined };
}

type HoldTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Lock these milestones rows FOR UPDATE in another transaction and keep them until
 * `release`, which may first run `before` inside that transaction (committed with it).
 */
async function holdMilestones(ids: readonly string[]) {
  let release: (before?: (tx: HoldTx) => Promise<void>) => void = () => {};
  const released = new Promise<((tx: HoldTx) => Promise<void>) | undefined>((r) => (release = r));
  let held: () => void = () => {};
  const isHeld = new Promise<void>((r) => (held = r));
  const done = db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT 1 FROM milestones WHERE document_id IN (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )}) ORDER BY document_id FOR UPDATE`,
    );
    held();
    const before = await released;
    if (before) await before(tx);
  });
  await isHeld;
  return {
    release: async (before?: (tx: HoldTx) => Promise<void>) => {
      release(before);
      await done;
    },
  };
}

/** Poll until at least `n` other sessions on this test database wait on a lock (10s cap). */
async function waitForLockWaiters(n: number): Promise<void> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const [row] = (await db.execute(sql`
      SELECT count(*)::int AS n FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`)) as unknown as Array<{
      n: number;
    }>;
    if (row.n >= n) return;
    if (Date.now() > deadline) throw new Error(`expected ${n} lock waiter(s), saw ${row.n}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

function milestoneUpdates(): ChangeEvent[] {
  return captured.filter((e) => e.entity === "milestone" && e.action === "updated");
}

/** The columns a reason added later writes; everything else on the row is the scope change's. */
function scopeChangeOwn(row: MilestoneEvent) {
  const {
    reason: _r,
    reasonAddedByUserId: _u,
    reasonAddedByName: _n,
    reasonAddedAt: _a,
    reasonAddedChannel: _c,
    ...own
  } = row;
  return own;
}

describe("an archive takes a reason added later (ac-11)", () => {
  it("writes reason, reason_added_by_*, reason_added_at and reason_added_channel onto a reason-less spec_archived", async () => {
    tagAc(AC(11));
    const ms = await newMilestone();
    const spec = await seedSpec(fx.memexId);
    await setTagOnDoc(tagger, fx.memexId, spec.id, ms.head.tag, fx.actor.id);
    await archiveDoc(fx.memexId, spec.id, tagger);
    const archived = await onlyEvent(ms.id, "spec_archived");
    expect(archived.reason).toBeNull();
    captured = [];

    const out = await addScopeChangeReason(web, fx.memexId, ms.handle, archived.id, "  Superseded by the new import  ");

    const after = await eventById(archived.id);
    expect(after).toMatchObject({
      reason: "Superseded by the new import",
      reasonAddedByUserId: fx.member.id,
      reasonAddedByName: fx.member.name,
      reasonAddedChannel: "rest_ui",
    });
    expect(after.reasonAddedAt).toBeInstanceOf(Date);
    // The archive's own actor, channel, kind, values and time are untouched (std-32).
    expect(scopeChangeOwn(after)).toEqual(scopeChangeOwn(archived));
    expect(after).toMatchObject({ actorUserId: fx.actor.id, channel: "in_app_agent" });
    expect(out.event).toMatchObject({
      id: archived.id,
      kind: "spec_archived",
      reason: "Superseded by the new import",
      reasonAddedByName: fx.member.name,
      reasonAddedChannel: "rest_ui",
    });
    expect(out.paired).toBeNull();

    const updates = milestoneUpdates();
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      docId: ms.id,
      payload: { handle: ms.handle, changed: ["scope_change_reason"], spec: spec.handle, kind: "spec_archived" },
    });
  });

  it("refuses an archive recorded with its reason (won't do) with the 409", async () => {
    tagAc(AC(11));
    const ms = await newMilestone();
    const spec = await seedSpec(fx.memexId);
    await setTagOnDoc(tagger, fx.memexId, spec.id, ms.head.tag, fx.actor.id);
    await archiveDoc(fx.memexId, spec.id, tagger, "Not worth it", { via: "wont_do" });
    const archived = await onlyEvent(ms.id, "spec_archived");
    const err = await addScopeChangeReason(web, fx.memexId, ms.handle, archived.id, "Again").then(
      () => null,
      (e: unknown) => e as ConflictError,
    );
    expect(err).toBeInstanceOf(ConflictError);
    expect(err!.code).toBe(SCOPE_REASON_EXISTS_CODE);
    expect(await eventById(archived.id)).toMatchObject({ reason: "Not worth it", reasonAddedAt: null, reasonAddedChannel: null });
  });
});

describe("the reason's own channel (std-32, std-34 cl-6)", () => {
  it("stamps rest_ui from the page and mcp from an agent; the scope change keeps its own channel", async () => {
    tagAc(AC(11));
    tagAc(AC(17));
    const a = await reasonlessMove();
    const b = await reasonlessMove();

    await addScopeChangeReason(web, fx.memexId, a.from.handle, a.left.id, "Typed on the page");
    await addScopeChangeReason(agent, fx.memexId, b.from.handle, b.left.id, "Given by an agent");

    for (const id of [a.left.id, a.joined.id]) {
      expect(await eventById(id)).toMatchObject({ reasonAddedChannel: "rest_ui", channel: "in_app_agent" });
    }
    for (const id of [b.left.id, b.joined.id]) {
      expect(await eventById(id)).toMatchObject({ reasonAddedChannel: "mcp", channel: "in_app_agent" });
    }
  });

  it("every reason this service writes carries a channel beside reason_added_at", async () => {
    tagAc(AC(11));
    const ms = await newMilestone();
    const spec = await seedSpec(fx.memexId);
    await setTagOnDoc(tagger, fx.memexId, spec.id, ms.head.tag, fx.actor.id);
    await removeTagFromDoc(tagger, fx.memexId, spec.id, ms.head.tag.id);
    const joined = await onlyEvent(ms.id, "spec_joined");
    const left = await onlyEvent(ms.id, "spec_left");
    await addScopeChangeReason(web, fx.memexId, ms.handle, joined.id, "Joined for the launch");
    await addScopeChangeReason(agent, fx.memexId, ms.handle, left.id, "Dropped after review");

    const reasoned = (await eventsOf(ms.id)).filter((e) => e.reasonAddedAt !== null);
    expect(reasoned).toHaveLength(2);
    for (const row of reasoned) expect(row.reasonAddedChannel, row.kind).not.toBeNull();
  });

  it("refuses a ctx with no channel before anything is written", async () => {
    tagAc(AC(11));
    const { from, left, joined } = await reasonlessMove();
    const err = await addScopeChangeReason({ actorUserId: fx.member.id }, fx.memexId, from.handle, left.id, "How?").then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(err?.message).toMatch(/channel/);
    expect(await eventById(left.id)).toMatchObject({ reason: null, reasonAddedChannel: null });
    expect(await eventById(joined.id)).toMatchObject({ reason: null, reasonAddedChannel: null });
  });
});

describe("both rows of a move (ac-17)", () => {
  it("writes the reason, attributed, onto the paired spec_joined in the same transaction", async () => {
    tagAc(AC(17));
    const { from, to, spec, left, joined } = await reasonlessMove();
    captured = [];

    const out = await addScopeChangeReason(web, fx.memexId, from.handle, left.id, "Belongs with the launch work");

    const [l, j] = [await eventById(left.id), await eventById(joined.id)];
    for (const row of [l, j]) {
      expect(row).toMatchObject({
        reason: "Belongs with the launch work",
        reasonAddedByUserId: fx.member.id,
        reasonAddedByName: fx.member.name,
        reasonAddedChannel: "rest_ui",
      });
    }
    // reason_added_at is the DB's now(), the transaction's start time: one transaction
    // wrote both rows, so they share it to the microsecond.
    expect(j.reasonAddedAt!.getTime()).toBe(l.reasonAddedAt!.getTime());
    // Neither scope change's own columns moved.
    expect(scopeChangeOwn(l)).toEqual(scopeChangeOwn(left));
    expect(scopeChangeOwn(j)).toEqual(scopeChangeOwn(joined));

    expect(out.event).toMatchObject({ id: left.id, kind: "spec_left", reason: "Belongs with the launch work" });
    expect(out.paired).toMatchObject({
      milestone: { id: to.id, handle: to.handle },
      event: { id: joined.id, kind: "spec_joined", reason: "Belongs with the launch work", reasonAddedChannel: "rest_ui" },
    });

    // milestone/updated for EACH milestone touched (std-8), attributed to the adder.
    const updates = milestoneUpdates();
    expect(updates.map((e) => e.docId).sort()).toEqual([from.id, to.id].sort());
    for (const e of updates) {
      expect(e).toMatchObject({ actorUserId: fx.member.id, channel: "rest_ui" });
      expect(e.payload).toMatchObject({ changed: ["scope_change_reason"], spec: spec.handle });
    }
  });

  it("two concurrent adds on the leaving row: one winner, a 409 for the other, both rows carry the winner's reason", async () => {
    tagAc(AC(17));
    const { from, left, joined } = await reasonlessMove();
    const results = await Promise.allSettled([
      addScopeChangeReason(web, fx.memexId, from.handle, left.id, "From the first tab"),
      addScopeChangeReason(agent, fx.memexId, from.handle, left.id, "From an agent"),
    ]);
    const won = results.filter(
      (r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof addScopeChangeReason>>> => r.status === "fulfilled",
    );
    const lost = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(lost[0].reason).toBeInstanceOf(ConflictError);
    expect((lost[0].reason as ConflictError).code).toBe(SCOPE_REASON_EXISTS_CODE);
    const winner = won[0].value.event;
    for (const id of [left.id, joined.id]) {
      expect(await eventById(id)).toMatchObject({
        reason: winner.reason,
        reasonAddedChannel: winner.reasonAddedChannel,
      });
    }
  });

  it("two moves in opposite directions, answered at once, never deadlock (one lock order, std-39 cl-2)", async () => {
    tagAc(AC(17));
    const a = await newMilestone();
    const b = await newMilestone();
    const there = await specMovedBetween(a, b);
    const back = await specMovedBetween(b, a);
    // Deterministic interleave: hold BOTH milestones rows until both adds are queued on a
    // lock, then release them in one commit. Each add's first lock is then granted at the
    // same instant. In one global order (documents.id) both queue on the SAME row first,
    // so one waits and nothing cycles. In "own milestone first" order each would be
    // granted its own row and then wait on the other's: a deadlock, 40P01 for one of them.
    const hold = await holdMilestones([a.id, b.id]);
    const adds = Promise.allSettled([
      addScopeChangeReason(web, fx.memexId, a.handle, there.left.id, "Back to the launch"),
      addScopeChangeReason(agent, fx.memexId, b.handle, back.left.id, "Back to the import"),
    ]);
    await waitForLockWaiters(2);
    await hold.release();
    const results = await adds;
    expect(results.filter((r) => r.status === "rejected")).toEqual([]);
    for (const [move, why] of [
      [there, "Back to the launch"],
      [back, "Back to the import"],
    ] as const) {
      expect(await eventById(move.left.id)).toMatchObject({ reason: why });
      expect(await eventById(move.joined.id)).toMatchObject({ reason: why });
    }
  });

  it("emits nothing for the other milestone when its joining row gains a reason between the pair read and the locks", async () => {
    tagAc(AC(17));
    const { from, to, left, joined } = await reasonlessMove();
    const hold = await holdMilestones([from.id, to.id]);
    captured = [];
    const add = addScopeChangeReason(web, fx.memexId, from.handle, left.id, "Said here");
    // Waiting on a milestone lock means the pair read (taken before the transaction) has
    // already named `joined`. Give it a reason of its own now, committed before the add's
    // locks are granted, as a direct Add reason on the other milestone would.
    await waitForLockWaiters(1);
    await hold.release(async (tx) => {
      await tx.update(milestoneEvents).set({ reason: "Said on the other milestone" }).where(eq(milestoneEvents.id, joined.id));
    });
    const out = await add;

    expect(out.paired).toBeNull();
    expect(await eventById(left.id)).toMatchObject({ reason: "Said here", reasonAddedChannel: "rest_ui" });
    expect(await eventById(joined.id)).toMatchObject({ reason: "Said on the other milestone", reasonAddedAt: null });
    // No milestone/updated (and so no activity_log line, std-32) for the milestone nothing
    // was written on; exactly one for the one that was.
    expect(milestoneUpdates().map((e) => e.docId)).toEqual([from.id]);
    expect(captured.filter((e) => e.docId === to.id)).toEqual([]);
  });

  it("does not overwrite a reason the joining row already has; writes the leaving row alone", async () => {
    tagAc(AC(17));
    const { from, to, left, joined } = await reasonlessMove();
    await addScopeChangeReason(agent, fx.memexId, to.handle, joined.id, "Said on the other milestone");
    captured = [];

    const out = await addScopeChangeReason(web, fx.memexId, from.handle, left.id, "Said here");

    expect(await eventById(joined.id)).toMatchObject({ reason: "Said on the other milestone", reasonAddedChannel: "mcp" });
    expect(await eventById(left.id)).toMatchObject({ reason: "Said here", reasonAddedChannel: "rest_ui" });
    expect(out.paired).toBeNull();
    expect(milestoneUpdates().map((e) => e.docId)).toEqual([from.id]);
  });

  it("a plain untag (a spec_left with no pair) writes its one row", async () => {
    tagAc(AC(17));
    const ms = await newMilestone();
    const spec = await seedSpec(fx.memexId);
    await setTagOnDoc(tagger, fx.memexId, spec.id, ms.head.tag, fx.actor.id);
    await removeTagFromDoc(tagger, fx.memexId, spec.id, ms.head.tag.id);
    const left = await onlyEvent(ms.id, "spec_left");
    captured = [];

    const out = await addScopeChangeReason(web, fx.memexId, ms.handle, left.id, "Dropped for now");

    expect(out.paired).toBeNull();
    expect(await eventById(left.id)).toMatchObject({ reason: "Dropped for now", reasonAddedChannel: "rest_ui" });
    expect(milestoneUpdates().map((e) => e.docId)).toEqual([ms.id]);
  });

  it("Move here carries its reason on both rows, so neither takes another", async () => {
    tagAc(AC(17));
    const from = await newMilestone();
    const to = await newMilestone();
    const spec = await seedSpec(fx.memexId);
    await setTagOnDoc(tagger, fx.memexId, spec.id, from.head.tag, fx.actor.id);
    await addSpecToMilestone(tagger, fx.memexId, to.head, spec.handle, "Given at the move", fx.actor.id);
    const left = await onlyEvent(from.id, "spec_left");
    const err = await addScopeChangeReason(web, fx.memexId, from.handle, left.id, "Another").then(
      () => null,
      (e: unknown) => e as ConflictError,
    );
    expect(err).toBeInstanceOf(ConflictError);
    expect(err!.code).toBe(SCOPE_REASON_EXISTS_CODE);
    expect((await onlyEvent(to.id, "spec_joined")).reasonAddedAt).toBeNull();
  });
});

describe("a reason takes the change out of what still needs one (ac-11)", () => {
  it("an archive of a started milestone's member is pending until its reason is added, and not after", async () => {
    tagAc(AC(11));
    const ctx: RequestCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
    valueSeq += 1;
    const ms = await createMilestone(ctx, fx.memexId, {
      title: `Reasons 593 started ${valueSeq}`,
      ownerUserId: fx.actor.id,
      targetDate: "2027-03-01",
      tag: { kind: "new", value: `reasons-593-started-${valueSeq}` },
    });
    const [archived, stays] = [await seedSpec(fx.memexId), await seedSpec(fx.memexId)];
    await linkTag(fx.memexId, ms.tag.id, [archived.id, stays.id]);
    await startMilestone(ctx, fx.memexId, ms.handle);
    await archiveDoc(fx.memexId, archived.id, tagger);
    const row = await onlyEvent(ms.id, "spec_archived");

    const pendingIds = async () => ((await readPendingReasons(fx.memexId, [ms.id])).get(ms.id) ?? []).map((p) => p.eventId);
    expect(await pendingIds()).toEqual([row.id]);
    expect((await getMilestone(fx.memexId, ms.id))!.pendingReasonCount).toBe(1);

    await addScopeChangeReason(web, fx.memexId, ms.handle, row.id, "Replaced by the new import");

    expect(await pendingIds()).toEqual([]);
    expect((await getMilestone(fx.memexId, ms.id))!.pendingReasonCount).toBe(0);
    const history = await listMilestoneHistory(fx.memexId, ms.id);
    expect(history.events.find((e) => e.id === row.id)).toMatchObject({ pending: false, reasonAddedChannel: "rest_ui" });
    expect((await listMilestoneHistory(fx.memexId, ms.id, { needsReason: true })).total).toBe(0);
  });
});
