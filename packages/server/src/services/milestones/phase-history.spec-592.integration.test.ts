// spec-592 t-2 (dec-4 "the record"; ac-12, ac-29) — a member Spec's phase change is
// milestone history.
//
// What this file proves, through updateDocStatus (services/documents.ts, the only writer of
// documents.status) against a real Postgres:
//   - a phase change of a Spec carrying a milestone's bound tag writes ONE
//     `spec_phase_changed` row — from_value { phase }, to_value { phase }, the Spec's id and
//     handle, who (actor id and denormalised name) and how (the ctx's channel) — on the
//     ordinary path and on the reopen path (which also keeps its spec_reopened journal row);
//   - the row and the status commit or roll back together (a failing insert leaves the
//     status where it was), and a member Spec's move with no channel is refused, never
//     stamped 'server' (std-32);
//   - a Spec in no milestone, or in a Memex with the Milestones switch off, writes no row
//     (std-55 cl-11), and so does a status set to what it already is;
//   - the non-member path costs one lookup and opens no transaction; a no-op costs none;
//   - the bus keys are the status change's own (document/updated + status_changed, std-8);
//   - the rows are burn-up data, never history: the milestone read's latest history, the
//     paged history (get view 'history', the page ledger) and their counts leave them out
//     (ac-15).
//
// Fixtures follow std-37: a Memex per file, fresh milestones and Specs per case.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type postgres from "postgres";
import { and, asc, eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, sqlClient } from "../../db/connection.js";
import { documents, memexes, milestoneEvents, specLifecycleEvents } from "../../db/schema.js";
import { bus, type ChangeEvent } from "../bus.js";
import type { RequestCtx } from "../mutate.js";
import { updateDocStatus } from "../documents.js";
import { createMilestone } from "./index.js";
import { MILESTONE_HISTORY_LATEST, getMilestone, listMilestoneHistory } from "./reads.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "./__test__/fixtures.js";

const AC12 = "mindset-prod/memex-building-itself/specs/spec-592/acs/ac-12";
const AC29 = "mindset-prod/memex-building-itself/specs/spec-592/acs/ac-29";
const AC15 = "mindset-prod/memex-building-itself/specs/spec-592/acs/ac-15";

let fx: MilestoneFixtureMemex;
let ctx: RequestCtx;
let captured: ChangeEvent[] = [];
let unsubscribe: () => void = () => {};
let valueSeq = 0;

beforeAll(async () => {
  fx = await seedMilestoneMemex("s592ph");
  ctx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  unsubscribe = bus.subscribe({ memexId: fx.memexId }, (e) => captured.push(e));
});

afterEach(async () => {
  captured = [];
  await setSwitch(true);
});

afterAll(async () => {
  unsubscribe();
  await cleanupMilestoneFixtures();
});

async function setSwitch(on: boolean): Promise<void> {
  await db.update(memexes).set({ milestonesEnabled: on }).where(eq(memexes.id, fx.memexId));
}

/** A milestone of the fixture Memex, and a Spec in `status` carrying its bound tag. */
async function memberSpec(status = "build"): Promise<{ ms: { id: string; handle: string }; spec: FixtureSpec }> {
  valueSeq += 1;
  const ms = await createMilestone(ctx, fx.memexId, {
    title: `Phase history ${valueSeq}`,
    ownerUserId: fx.actor.id,
    tag: { kind: "new", value: `phase-history-${Date.now().toString(36)}-${valueSeq}` },
  });
  const spec = await seedSpec(fx.memexId, { status });
  await linkTag(fx.memexId, ms.tag.id, [spec.id]);
  return { ms: { id: ms.id, handle: ms.handle }, spec };
}

async function phaseRowsOf(milestoneId: string) {
  return db
    .select()
    .from(milestoneEvents)
    .where(eq(milestoneEvents.milestoneId, milestoneId))
    .orderBy(asc(milestoneEvents.createdAt), asc(milestoneEvents.id))
    .then((rows) => rows.filter((r) => r.kind === "spec_phase_changed"));
}

async function phaseRowsForSpec(specId: string) {
  const rows = await db.select().from(milestoneEvents).where(eq(milestoneEvents.specId, specId));
  return rows.filter((r) => r.kind === "spec_phase_changed");
}

async function statusOf(specId: string): Promise<string> {
  const [row] = await db.select({ status: documents.status }).from(documents).where(eq(documents.id, specId));
  return row.status;
}

// Records what reaches Postgres (reads.spec-590's counter, kept to the statement text):
// every statement leaves postgres-js as sqlClient.unsafe or inside sqlClient.begin; the
// RLS seam's set_config and the transaction's own begin are plumbing, not the write's work.
// Each statement is marked with whether it ran inside a transaction: the RLS seam wraps a
// runWithMemexId read in one of its own, so "no write transaction" is asserted on the
// status UPDATE itself, not on a count of begins.
interface Recorded {
  readonly text: string;
  readonly inTx: boolean;
}
async function recordStatements<T>(fn: () => Promise<T>): Promise<{ result: T; statements: Recorded[] }> {
  const statements: Recorded[] = [];
  const plumbing = /^\s*(SELECT set_config\(|begin\b)/i;
  type Unsafe = (...args: unknown[]) => unknown;
  type Tx = postgres.TransactionSql;
  const originalBegin = sqlClient.begin.bind(sqlClient) as unknown as (cb: (tx: Tx) => unknown) => Promise<unknown>;
  const originalUnsafe = sqlClient.unsafe.bind(sqlClient) as Unsafe;
  const begin = vi.spyOn(sqlClient, "begin").mockImplementation(((cb: (tx: Tx) => unknown) =>
    originalBegin(async (tx) => {
      const txUnsafe = tx.unsafe.bind(tx) as Unsafe;
      tx.unsafe = ((...args: unknown[]) => {
        if (!plumbing.test(String(args[0]))) statements.push({ text: String(args[0]), inTx: true });
        return txUnsafe(...args);
      }) as never;
      return cb(tx);
    })) as never);
  const unsafe = vi.spyOn(sqlClient, "unsafe").mockImplementation(((...args: unknown[]) => {
    if (!plumbing.test(String(args[0]))) statements.push({ text: String(args[0]), inTx: false });
    return originalUnsafe(...args);
  }) as never);
  try {
    return { result: await fn(), statements };
  } finally {
    // std-37 cl-5: restore what the test replaced.
    begin.mockRestore();
    unsafe.mockRestore();
  }
}

/** The Spec's status UPDATE, as recorded. */
const statusUpdates = (statements: readonly Recorded[]) =>
  statements.filter((s) => /^\s*update "documents" set "status"/i.test(s.text));

/**
 * Another move of the Spec, held open: it updates the status in its own transaction and
 * commits only on release(). Lets a test make updateDocStatus race it deterministically.
 */
function heldMove(specId: string, status: string): { release: () => void; committed: Promise<void> } {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const committed = db.transaction(async (tx) => {
    await tx.update(documents).set({ status }).where(eq(documents.id, specId));
    await gate;
  });
  return { release, committed };
}

/** Poll (std-37) until a backend waits on a row lock held on `specId`'s documents row. */
async function untilSomeoneWaitsOn(specId: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const rows = (await db.execute(
      sql`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock' AND query ILIKE ${"%documents%"} AND state = 'active'`,
    )) as unknown as Array<{ n: number }>;
    if ((rows[0]?.n ?? 0) > 0) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`nothing waited on ${specId}'s row lock within 5s`);
}

/** Run updateDocStatus while another move of the same Spec holds its row, then let that one commit first. */
async function raceAfter(spec: FixtureSpec, other: string, to: string): Promise<void> {
  const held = heldMove(spec.id, other);
  // Let the held UPDATE take the row before this move reads.
  await untilRowLocked(spec.id);
  const move = updateDocStatus(fx.memexId, spec.id, to, { ctx });
  await untilSomeoneWaitsOn(spec.id);
  held.release();
  await held.committed;
  await move;
}

/** Poll until the Spec's documents row is locked by an open transaction. */
async function untilRowLocked(specId: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const rows = (await db.execute(
      sql`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND state = 'idle in transaction' AND query ILIKE ${"%update \"documents\"%"}`,
    )) as unknown as Array<{ n: number }>;
    if ((rows[0]?.n ?? 0) > 0) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`no open transaction held ${specId}'s row within 5s`);
}

const touchesMilestones = (s: Recorded) => /"milestones"|"milestone_events"/.test(s.text);

describe("a member Spec's phase change is milestone history (spec-592 dec-4)", () => {
  it("the ordinary path writes one spec_phase_changed row: from, to, the Spec, who and how", async () => {
    tagAc(AC12);
    const { ms, spec } = await memberSpec("build");

    const counted = await recordStatements(() => updateDocStatus(fx.memexId, spec.id, "verify", { ctx }));
    expect(counted.result.status).toBe("verify");
    // The status UPDATE and the event INSERT ran in one transaction.
    expect(statusUpdates(counted.statements).map((s) => s.inTx)).toEqual([true]);
    const inserts = counted.statements.filter((s) => /^\s*insert into "milestone_events"/i.test(s.text));
    expect(inserts.map((s) => s.inTx)).toEqual([true]);

    const rows = await phaseRowsOf(ms.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      memexId: fx.memexId,
      milestoneId: ms.id,
      milestoneHandle: ms.handle,
      specId: spec.id,
      specHandle: spec.handle,
      kind: "spec_phase_changed",
      fromValue: { phase: "build" },
      toValue: { phase: "verify" },
      reason: null,
      actorUserId: fx.actor.id,
      actorName: fx.actor.name,
      channel: "rest_ui",
    });
  });

  it("each move is its own row, and the channel is the caller's", async () => {
    tagAc(AC12);
    const { ms, spec } = await memberSpec("build");
    const mcp: RequestCtx = { actorUserId: fx.member.id, channel: "mcp" };

    await updateDocStatus(fx.memexId, spec.id, "verify", { ctx: mcp });
    await updateDocStatus(fx.memexId, spec.id, "build", { ctx: mcp });

    const rows = await phaseRowsOf(ms.id);
    expect(rows.map((r) => [r.fromValue, r.toValue, r.channel, r.actorName])).toEqual([
      [{ phase: "build" }, { phase: "verify" }, "mcp", fx.member.name],
      [{ phase: "verify" }, { phase: "build" }, "mcp", fx.member.name],
    ]);
  });

  it("the reopen path writes the row beside its spec_reopened journal row", async () => {
    tagAc(AC12);
    const { ms, spec } = await memberSpec("done");

    await updateDocStatus(fx.memexId, spec.id, "build", { ctx, reason: "A regression turned up" });

    const rows = await phaseRowsOf(ms.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      specId: spec.id,
      specHandle: spec.handle,
      fromValue: { phase: "done" },
      toValue: { phase: "build" },
      actorUserId: fx.actor.id,
      actorName: fx.actor.name,
      channel: "rest_ui",
    });
    const journal = await db.select().from(specLifecycleEvents).where(eq(specLifecycleEvents.briefId, spec.id));
    expect(journal.map((j) => j.kind)).toEqual(["spec_reopened"]);
  });

  it("rides the status change's own bus keys: document/updated and document/status_changed", async () => {
    tagAc(AC12);
    const { spec } = await memberSpec("build");
    captured = [];

    await updateDocStatus(fx.memexId, spec.id, "verify", { ctx });

    const mine = captured.filter((e) => e.docId === spec.id || e.entity === "milestone");
    expect(mine.map((e) => `${e.entity}/${e.action}`).sort()).toEqual(["document/status_changed", "document/updated"]);
  });

  it("the row rolls back with the status: a failing insert leaves the Spec where it was", async () => {
    tagAc(AC12);
    const { ms, spec } = await memberSpec("build");
    // A channel outside std-32's list fails milestone_events_channel_valid on the insert,
    // after the status UPDATE has run in the same transaction.
    const badCtx = { actorUserId: fx.actor.id, channel: "carrier_pigeon" } as unknown as RequestCtx;

    await expect(updateDocStatus(fx.memexId, spec.id, "verify", { ctx: badCtx })).rejects.toThrow();

    expect(await statusOf(spec.id)).toBe("build");
    expect(await phaseRowsOf(ms.id)).toEqual([]);
  });

  it("two racing moves: `from` is the status read under the row lock, not the stale pre-read", async () => {
    tagAc(AC12);
    const { ms, spec } = await memberSpec("build");

    // Another move takes build → specify and commits while this build → verify waits.
    await raceAfter(spec, "specify", "verify");

    expect(await statusOf(spec.id)).toBe("verify");
    const rows = await phaseRowsOf(ms.id);
    expect(rows.map((r) => [r.fromValue, r.toValue])).toEqual([[{ phase: "specify" }, { phase: "verify" }]]);
  });

  it("two racing moves to the same phase: the second records no non-change", async () => {
    tagAc(AC12);
    const { ms, spec } = await memberSpec("build");

    // Another move already took it to verify; this build → verify finds it there.
    await raceAfter(spec, "verify", "verify");

    expect(await statusOf(spec.id)).toBe("verify");
    expect(await phaseRowsOf(ms.id)).toEqual([]);
  });

  it("a member Spec's move with no channel is refused, and the status rolls back (std-32)", async () => {
    tagAc(AC12);
    const { ms, spec } = await memberSpec("build");

    await expect(updateDocStatus(fx.memexId, spec.id, "verify", { ctx: { actorUserId: fx.actor.id } })).rejects.toThrow(
      /needs the status write's RequestCtx channel/,
    );
    await expect(updateDocStatus(fx.memexId, spec.id, "verify")).rejects.toThrow(/RequestCtx channel/);

    expect(await statusOf(spec.id)).toBe("build");
    expect(await phaseRowsOf(ms.id)).toEqual([]);
  });

  it("so is a member Spec's reopen with no channel", async () => {
    tagAc(AC12);
    const { ms, spec } = await memberSpec("done");

    await expect(updateDocStatus(fx.memexId, spec.id, "build", { reason: "No channel threaded" })).rejects.toThrow(
      /RequestCtx channel/,
    );

    expect(await statusOf(spec.id)).toBe("done");
    expect(await phaseRowsOf(ms.id)).toEqual([]);
    const journal = await db.select().from(specLifecycleEvents).where(eq(specLifecycleEvents.briefId, spec.id));
    expect(journal).toEqual([]);
  });

  it("a non-member's move needs no channel: nothing is recorded, so nothing is refused", async () => {
    tagAc(AC12);
    const spec = await seedSpec(fx.memexId, { status: "build" });

    const updated = await updateDocStatus(fx.memexId, spec.id, "verify");

    expect(updated.status).toBe("verify");
    expect(await phaseRowsForSpec(spec.id)).toEqual([]);
  });

  it("a Spec in no milestone writes no row, with one lookup and no transaction", async () => {
    tagAc(AC12);
    const spec = await seedSpec(fx.memexId, { status: "build" });

    const counted = await recordStatements(() => updateDocStatus(fx.memexId, spec.id, "verify", { ctx }));

    expect(counted.result.status).toBe("verify");
    expect(await phaseRowsForSpec(spec.id)).toEqual([]);
    expect(counted.statements.filter(touchesMilestones)).toHaveLength(1);
    expect(counted.statements.some((s) => /insert into "milestone_events"/i.test(s.text))).toBe(false);
    expect(statusUpdates(counted.statements).map((s) => s.inTx)).toEqual([false]);
  });

  it("a status set to what it already is writes nothing and looks nothing up", async () => {
    tagAc(AC12);
    const { ms, spec } = await memberSpec("build");

    const counted = await recordStatements(() => updateDocStatus(fx.memexId, spec.id, "build", { ctx }));

    expect(counted.statements.filter(touchesMilestones)).toEqual([]);
    expect(await phaseRowsOf(ms.id)).toEqual([]);
  });

  it("a non-Spec document writes nothing and looks nothing up", async () => {
    tagAc(AC12);
    const [doc] = await db
      .insert(documents)
      .values({ memexId: fx.memexId, handle: `doc-ph-${Date.now().toString(36)}`, title: "A plain doc", docType: "document", status: "draft" })
      .returning({ id: documents.id });

    const counted = await recordStatements(() => updateDocStatus(fx.memexId, doc.id, "specify", { ctx }));

    expect(counted.statements.filter(touchesMilestones)).toEqual([]);
  });
});

describe("Milestones switched off: no phase history (std-55 cl-11)", () => {
  it("a member Spec's phase change writes no row, on the ordinary path, with no transaction", async () => {
    tagAc(AC12);
    tagAc(AC29);
    const { ms, spec } = await memberSpec("build");
    await setSwitch(false);

    const counted = await recordStatements(() => updateDocStatus(fx.memexId, spec.id, "verify", { ctx }));

    expect(counted.result.status).toBe("verify");
    expect(await phaseRowsOf(ms.id)).toEqual([]);
    expect(counted.statements.filter(touchesMilestones)).toHaveLength(1);
    expect(statusUpdates(counted.statements).map((s) => s.inTx)).toEqual([false]);
  });

  it("nor on the reopen path", async () => {
    tagAc(AC12);
    tagAc(AC29);
    const { ms, spec } = await memberSpec("done");
    await setSwitch(false);

    await updateDocStatus(fx.memexId, spec.id, "build", { ctx, reason: "Reopened while switched off" });

    expect(await statusOf(spec.id)).toBe("build");
    expect(await phaseRowsOf(ms.id)).toEqual([]);
  });

  it("switching back on records the next move", async () => {
    tagAc(AC29);
    const { ms, spec } = await memberSpec("build");
    await setSwitch(false);
    await updateDocStatus(fx.memexId, spec.id, "verify", { ctx });
    await setSwitch(true);

    await updateDocStatus(fx.memexId, spec.id, "done", { ctx });

    const rows = await phaseRowsOf(ms.id);
    expect(rows.map((r) => [r.fromValue, r.toValue])).toEqual([[{ phase: "verify" }, { phase: "done" }]]);
  });
});

describe("spec_phase_changed rows are never history (ac-15)", () => {
  it("the detail's latest history, the paged history and their counts leave them out", async () => {
    tagAc(AC15);
    const { ms, spec } = await memberSpec("build");
    // More phase moves than the latest-history window holds, so a leak would fill it.
    const moves = MILESTONE_HISTORY_LATEST + 2;
    for (let i = 0; i < moves; i++) {
      await updateDocStatus(fx.memexId, spec.id, i % 2 === 0 ? "verify" : "build", { ctx });
    }
    expect(await phaseRowsOf(ms.id)).toHaveLength(moves);

    const detail = await getMilestone(fx.memexId, ms.id);
    expect(detail?.history.events.map((e) => e.kind)).toEqual(["created"]);
    expect(detail?.history).toMatchObject({ total: 1, remaining: 0 });

    const page = await listMilestoneHistory(fx.memexId, ms.id, { pageSize: 5 });
    expect(page.events.map((e) => e.kind)).toEqual(["created"]);
    expect(page).toMatchObject({ total: 1, pageCount: 1, hasMore: false });
  });
});
