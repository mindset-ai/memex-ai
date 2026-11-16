// spec-590 t-25 (dec-15, dec-16) — a scope change recorded without a reason can be
// given one later. addScopeChangeReason sets `reason` on one spec_joined / spec_left
// milestone_events row and stamps who added it and when; nothing else on the row
// changes, no new row is written, and every refusal is asserted here through the
// module's public entry point.

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { SCOPE_REASON_EXISTS_CODE } from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import { documents, memexes, milestoneEvents, type MilestoneEvent } from "../../db/schema.js";
import { bus, type ChangeEvent } from "../bus.js";
import type { RequestCtx } from "../mutate.js";
import { setTagOnDoc } from "../tags.js";
import { ConflictError, NotFoundError, ValidationError } from "../../types/errors.js";
import {
  MILESTONES_DISABLED_MESSAGE,
  addScopeChangeReason,
  addSpecToMilestone,
  archiveMilestone,
  createMilestone,
  findMilestone,
  listMilestoneHistory,
} from "./index.js";
import { cleanupMilestoneFixtures, seedMilestoneMemex, seedSpec, type MilestoneFixtureMemex } from "./__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

let fx: MilestoneFixtureMemex;
let other: MilestoneFixtureMemex;
/** The scope change's own actor (the one who tagged the Spec). */
let tagger: RequestCtx;
/** Who adds the reason later. */
let adder: RequestCtx;
let captured: ChangeEvent[] = [];
let unsubscribe: () => void = () => {};

beforeAll(async () => {
  fx = await seedMilestoneMemex("msreason");
  other = await seedMilestoneMemex("msreason-b");
  tagger = { actorUserId: fx.actor.id, channel: "mcp" };
  adder = { actorUserId: fx.member.id, channel: "rest_ui" };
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

async function newMilestone(memex: MilestoneFixtureMemex = fx) {
  valueSeq += 1;
  return createMilestone({ actorUserId: memex.actor.id, channel: "rest_ui" }, memex.memexId, {
    title: `Reasons ${valueSeq}`,
    ownerUserId: memex.actor.id,
    tag: { kind: "new", value: `reasons-${valueSeq}` },
  });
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

async function eventById(id: string): Promise<MilestoneEvent> {
  const [row] = await db.select().from(milestoneEvents).where(eq(milestoneEvents.id, id));
  return row;
}

/** A milestone with a Spec that joined it by a plain tag write: a spec_joined with no reason. */
async function reasonlessJoin(memex: MilestoneFixtureMemex = fx) {
  const ms = await newMilestone(memex);
  const spec = await seedSpec(memex.memexId);
  const head = await findMilestone(memex.memexId, ms.handle);
  const ctx = memex === fx ? tagger : { actorUserId: memex.actor.id, channel: "mcp" as const };
  await setTagOnDoc(ctx, memex.memexId, spec.id, head.tag, memex.actor.id);
  const [joined] = (await eventsOf(ms.id)).filter((e) => e.kind === "spec_joined");
  return { ms, spec, event: joined };
}

async function refusal(op: Promise<unknown>): Promise<Error> {
  const err = await op.then(
    () => null,
    (e: unknown) => e as Error,
  );
  expect(err, "expected the write to be refused").not.toBeNull();
  return err as Error;
}

describe("adding a reason later", () => {
  it("writes the reason onto a reason-less spec_joined, stamps who and when, and changes nothing else", async () => {
    tagAc(AC(48));
    tagAc(AC(50));
    const { ms, event } = await reasonlessJoin();
    expect(event.reason).toBeNull();
    const before = await eventsOf(ms.id);

    const out = await addScopeChangeReason(adder, fx.memexId, ms.handle, event.id, "  Billing needs it first  ");

    expect(out.event).toMatchObject({
      id: event.id,
      kind: "spec_joined",
      reason: "Billing needs it first",
      reasonAddedByName: fx.member.name,
    });
    const after = await eventById(event.id);
    expect(after.reason).toBe("Billing needs it first");
    expect(after.reasonAddedByUserId).toBe(fx.member.id);
    expect(after.reasonAddedByName).toBe(fx.member.name);
    expect(after.reasonAddedAt).toBeInstanceOf(Date);
    expect(after.reasonAddedAt!.getTime()).toBeGreaterThanOrEqual(event.createdAt.getTime());
    // The scope change's own actor, channel, kind, values and time are untouched.
    const { reason: _r, reasonAddedByUserId: _u, reasonAddedByName: _n, reasonAddedAt: _a, reasonAddedChannel: _c, ...rest } = after;
    const { reason: _r0, reasonAddedByUserId: _u0, reasonAddedByName: _n0, reasonAddedAt: _a0, reasonAddedChannel: _c0, ...was } = event;
    expect(rest).toEqual(was);
    expect(after).toMatchObject({ actorUserId: fx.actor.id, actorName: fx.actor.name, channel: "mcp" });

    // No new scope change: the history has exactly the rows it had.
    const now = await eventsOf(ms.id);
    expect(now.map((e) => e.id)).toEqual(before.map((e) => e.id));
  });

  it("works on a reason-less spec_left too", async () => {
    tagAc(AC(48));
    const { ms: from, spec } = await reasonlessJoin();
    const to = await newMilestone();
    const toHead = await findMilestone(fx.memexId, to.handle);
    // A plain tag write moves the Spec with no reason (dec-15): spec_left on `from`.
    await setTagOnDoc(tagger, fx.memexId, spec.id, toHead.tag, fx.actor.id);
    const [left] = (await eventsOf(from.id)).filter((e) => e.kind === "spec_left");
    expect(left.reason).toBeNull();

    const out = await addScopeChangeReason(adder, fx.memexId, from.handle, left.id, "Moved to the launch work");
    expect(out.event).toMatchObject({ kind: "spec_left", reason: "Moved to the launch work" });
    expect((await eventById(left.id)).reasonAddedByName).toBe(fx.member.name);
  });

  it("emits milestone/updated on the milestone's document, attributed to the adder", async () => {
    tagAc(AC(48));
    const { ms, spec, event } = await reasonlessJoin();
    captured = [];
    await addScopeChangeReason(adder, fx.memexId, ms.handle, event.id, "Why it is here");
    const mine = captured.filter((e) => e.entity === "milestone");
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      memexId: fx.memexId,
      docId: ms.id,
      action: "updated",
      actorUserId: fx.member.id,
      channel: "rest_ui",
      payload: { handle: ms.handle, changed: ["scope_change_reason"], spec: spec.handle, kind: "spec_joined" },
    });
    // No scope-change key: adding a reason is not a Spec joining or leaving.
    expect(captured.some((e) => e.action === "spec_joined" || e.action === "spec_left")).toBe(false);
  });

  it("the history read returns the reason with who added it and when, by event id", async () => {
    tagAc(AC(48));
    tagAc(AC(50));
    const { ms, event } = await reasonlessJoin();
    await addScopeChangeReason(adder, fx.memexId, ms.handle, event.id, "Read back");
    const page = await listMilestoneHistory(fx.memexId, ms.id);
    const row = page.events.find((e) => e.id === event.id);
    expect(row).toMatchObject({ reason: "Read back", reasonAddedByName: fx.member.name, actorName: fx.actor.name });
    expect(row!.reasonAddedAt).toBeInstanceOf(Date);
    const untouched = page.events.find((e) => e.kind === "created");
    expect(untouched).toMatchObject({ reasonAddedByName: null, reasonAddedAt: null });
  });
});

describe("refusals", () => {
  it("refuses an event that already has a reason, and changes nothing", async () => {
    tagAc(AC(48));
    const { ms, event } = await reasonlessJoin();
    await addScopeChangeReason(adder, fx.memexId, ms.handle, event.id, "First");
    const err = await refusal(addScopeChangeReason(tagger, fx.memexId, ms.handle, event.id, "Second"));
    expect(err).toBeInstanceOf(ConflictError);
    expect(err.message).toMatch(/already has a reason/);
    expect((err as ConflictError).code).toBe("scope_reason_exists");
    expect(SCOPE_REASON_EXISTS_CODE).toBe("scope_reason_exists");
    expect(await eventById(event.id)).toMatchObject({ reason: "First", reasonAddedByName: fx.member.name });
  });

  it("refuses a scope change recorded with its reason (Move here)", async () => {
    tagAc(AC(48));
    const { spec } = await reasonlessJoin();
    const to = await newMilestone();
    const head = await findMilestone(fx.memexId, to.handle);
    await addSpecToMilestone(tagger, fx.memexId, head, spec.handle, "Given at the move", fx.actor.id);
    const [joined] = (await eventsOf(to.id)).filter((e) => e.kind === "spec_joined");
    expect(joined.reason).toBe("Given at the move");
    const err = await refusal(addScopeChangeReason(adder, fx.memexId, to.handle, joined.id, "Another"));
    expect(err).toBeInstanceOf(ConflictError);
    expect((await eventById(joined.id)).reasonAddedAt).toBeNull();
  });

  it("refuses an event of another kind", async () => {
    tagAc(AC(48));
    const ms = await newMilestone();
    const [created] = await eventsOf(ms.id);
    expect(created.kind).toBe("created");
    const err = await refusal(addScopeChangeReason(adder, fx.memexId, ms.handle, created.id, "Nope"));
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.message).toMatch(/only a Spec joining or leaving/i);
    expect((await eventById(created.id)).reason).toBeNull();
  });

  it("refuses, as not found, an event of another milestone, another Memex, or none at all (std-7)", async () => {
    tagAc(AC(48));
    const { ms } = await reasonlessJoin();
    const { event: siblingEvent } = await reasonlessJoin();
    const { event: foreignEvent } = await reasonlessJoin(other);
    for (const id of [siblingEvent.id, foreignEvent.id, "00000000-0000-4000-8000-000000000000", "not-a-uuid"]) {
      const err = await refusal(addScopeChangeReason(adder, fx.memexId, ms.handle, id, "Why"));
      expect(err, id).toBeInstanceOf(NotFoundError);
      expect(err.message).toBe(`Scope change not found on ${ms.handle}`);
    }
    expect((await eventById(siblingEvent.id)).reason).toBeNull();
    expect((await eventById(foreignEvent.id)).reason).toBeNull();
  });

  it("refuses a junk event id with exactly the unknown-UUID not-found, before taking the milestone lock", async () => {
    tagAc(AC(48));
    const { ms } = await reasonlessJoin();
    const unknown = await refusal(
      addScopeChangeReason(adder, fx.memexId, ms.handle, "00000000-0000-4000-8000-000000000000", "Why"),
    );
    // Hold the milestone's row lock in another transaction: a junk id must not wait on it.
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    let locked: () => void = () => {};
    const lockTaken = new Promise<void>((r) => (locked = r));
    const holder = db.transaction(async (tx) => {
      await tx.execute(sql`SELECT 1 FROM milestones WHERE document_id = ${ms.id} FOR UPDATE`);
      locked();
      await held;
    });
    await lockTaken;
    try {
      for (const junk of ["not-a-uuid", "", "00000000-0000-4000-8000-00000000000Z", "'; DROP TABLE x; --"]) {
        const timeout = new Promise<"blocked">((r) => setTimeout(() => r("blocked"), 1500));
        const outcome = await Promise.race([
          addScopeChangeReason(adder, fx.memexId, ms.handle, junk, "Why").then(
            () => null,
            (e: unknown) => e as Error,
          ),
          timeout,
        ]);
        expect(outcome, junk).not.toBe("blocked");
        expect(outcome, junk).toBeInstanceOf(NotFoundError);
        expect((outcome as Error).message, junk).toBe(unknown.message);
      }
    } finally {
      release();
      await holder;
    }
  });

  it("refuses an unknown milestone as not found, and an archived one as archived (spec-599 ac-17)", async () => {
    tagAc(AC(48));
    const { ms, event } = await reasonlessJoin();
    const unknown = await refusal(addScopeChangeReason(adder, fx.memexId, "ms-999999", event.id, "Why"));
    expect(unknown).toBeInstanceOf(NotFoundError);
    await archiveMilestone(tagger, fx.memexId, ms.handle, "Archived in a test");
    const archived = await refusal(addScopeChangeReason(adder, fx.memexId, ms.handle, event.id, "Why"));
    expect(archived).toMatchObject({ code: "milestone_archived", message: `${ms.handle} is archived. Restore it to change it.` });
    expect((await eventById(event.id)).reason).toBeNull();
  });

  it("refuses a blank, overlong or non-text reason", async () => {
    tagAc(AC(48));
    const { ms, event } = await reasonlessJoin();
    for (const bad of ["   ", "", null, undefined, 42, "x".repeat(501), "bell\u0007"]) {
      const err = await refusal(addScopeChangeReason(adder, fx.memexId, ms.handle, event.id, bad));
      expect(err, String(bad)).toBeInstanceOf(ValidationError);
    }
    expect((await eventById(event.id)).reason).toBeNull();
  });

  it("refuses with the switch-off not-found while Milestones is off", async () => {
    tagAc(AC(48));
    const { ms, event } = await reasonlessJoin();
    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, fx.memexId));
    try {
      const err = await refusal(addScopeChangeReason(adder, fx.memexId, ms.handle, event.id, "Why"));
      expect(err).toBeInstanceOf(NotFoundError);
      expect(err.message).toBe(MILESTONES_DISABLED_MESSAGE);
    } finally {
      await db.update(memexes).set({ milestonesEnabled: true }).where(eq(memexes.id, fx.memexId));
    }
    expect((await eventById(event.id)).reason).toBeNull();
  });

  it("refuses a write with no actor to attribute it to (std-32)", async () => {
    tagAc(AC(50));
    const { ms, event } = await reasonlessJoin();
    const err = await refusal(addScopeChangeReason({ channel: "rest_ui" }, fx.memexId, ms.handle, event.id, "Who?"));
    expect(err.message).toMatch(/attribut/i);
    expect((await eventById(event.id)).reason).toBeNull();
  });
});

describe("concurrency", () => {
  it("two adds racing on one event: exactly one wins, the other is refused", async () => {
    tagAc(AC(48));
    const { ms, event } = await reasonlessJoin();
    const results = await Promise.allSettled([
      addScopeChangeReason(adder, fx.memexId, ms.handle, event.id, "From the first tab"),
      addScopeChangeReason(tagger, fx.memexId, ms.handle, event.id, "From the second tab"),
    ]);
    const won = results.filter((r) => r.status === "fulfilled");
    const lost = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(lost[0].reason).toBeInstanceOf(ConflictError);
    const row = await eventById(event.id);
    const winner = (won[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof addScopeChangeReason>>>).value;
    expect(row.reason).toBe(winner.event.reason);
    expect(row.reasonAddedByName).toBe(winner.event.reasonAddedByName);
  });
});

describe("documents are untouched", () => {
  it("adding a reason writes neither the Spec's nor the milestone's documents row", async () => {
    tagAc(AC(50));
    const { ms, spec, event } = await reasonlessJoin();
    const read = () =>
      db
        .select()
        .from(documents)
        .where(and(eq(documents.memexId, fx.memexId), inArray(documents.id, [spec.id, ms.id])))
        .orderBy(asc(documents.id));
    const before = await read();
    expect(before).toHaveLength(2);
    await addScopeChangeReason(adder, fx.memexId, ms.handle, event.id, "Docs stay put");
    expect(await read()).toEqual(before);
  });
});
