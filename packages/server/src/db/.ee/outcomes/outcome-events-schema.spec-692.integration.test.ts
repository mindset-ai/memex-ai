// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-1 — migration 0224 as the database holds it, read through the Drizzle
// definitions connection.ts loads. This pins the schema the later tasks build on: the
// measure is whole or absent, an event key names one active behaviour in a Memex, a sending
// key has a kind, the raw table has a partition for today and the days ahead, one event id
// lands once per Memex, a refusal bucket accumulates, and the backlog function reports
// pending rows per Memex. The services that write these tables pin their own behaviour and
// carry the acceptance-criterion tags; nothing here is tagged.
//
// Runs as the owner role, so RLS is not in play; outcome-events-rls.spec-692 covers that
// under the restricted role.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../../connection.js";
import { memexEmissionKeys, milestoneAcs } from "../../schema.js";
import { outcomeEventIds, outcomeEventRefusals, outcomeEvents } from "./schema.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  type MilestoneFixtureMemex,
} from "../../../services/milestones/__test__/fixtures.js";
import { seedMilestoneAcAndSpec, type SignoffFixture } from "../../../services/milestones/__test__/signoff-fixtures.js";

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;
let fa: SignoffFixture;
let fa2: SignoffFixture;
let fb: SignoffFixture;

const failure = (op: Promise<unknown>) =>
  op.then(
    () => null,
    (e: unknown) => e as { cause?: { message?: string }; message?: string },
  );
const messageOf = (e: { cause?: { message?: string }; message?: string } | null) =>
  String(e?.cause?.message ?? e?.message ?? "");

const setMeasure = (acId: string, key: string | null, target: number | null, windowDays: number | null) =>
  db
    .update(milestoneAcs)
    .set({ measureEventKey: key, measureTarget: target, measureWindowDays: windowDays })
    .where(eq(milestoneAcs.id, acId));

beforeAll(async () => {
  a = await seedMilestoneMemex("oeschemaa");
  b = await seedMilestoneMemex("oeschemab");
  fa = await seedMilestoneAcAndSpec(a, "oe-a");
  fa2 = await seedMilestoneAcAndSpec(a, "oe-a2");
  fb = await seedMilestoneAcAndSpec(b, "oe-b");
});

afterAll(async () => {
  await db.delete(outcomeEvents).where(eq(outcomeEvents.memexId, a.memexId));
  await cleanupMilestoneFixtures();
});

describe("spec-692 (0224): the measure on a behaviour", () => {
  it("is absent on every existing row, and is stored whole", async () => {
    const [before] = await db.select().from(milestoneAcs).where(eq(milestoneAcs.id, fa.milestoneAcId));
    expect(before).toMatchObject({ measureEventKey: null, measureTarget: null, measureWindowDays: null, measureChangedAt: null });
    await setMeasure(fa.milestoneAcId, "account.created", 50, 30);
    const [after] = await db.select().from(milestoneAcs).where(eq(milestoneAcs.id, fa.milestoneAcId));
    expect(after).toMatchObject({ measureEventKey: "account.created", measureTarget: 50, measureWindowDays: 30 });
  });

  it("refuses an incomplete measure", async () => {
    for (const [key, target, days] of [
      ["k.one", null, null],
      ["k.one", 5, null],
      [null, 5, 30],
      [null, null, 30],
    ] as const) {
      expect(messageOf(await failure(setMeasure(fa2.milestoneAcId, key, target, days)))).toMatch(/milestone_acs_measure_complete/);
    }
  });

  it("refuses a window over 90 days, a target under 1 and a blank key", async () => {
    for (const [key, target, days] of [
      ["k.two", 5, 91],
      ["k.two", 5, 0],
      ["k.two", 0, 30],
      ["  ", 5, 30],
    ] as const) {
      expect(messageOf(await failure(setMeasure(fa2.milestoneAcId, key, target, days)))).toMatch(/milestone_acs_measure_valid/);
    }
  });

  it("lets an event key name one active behaviour in a Memex, and the same key in another Memex", async () => {
    await setMeasure(fa.milestoneAcId, "account.created", 50, 30);
    expect(messageOf(await failure(setMeasure(fa2.milestoneAcId, "account.created", 5, 7)))).toMatch(
      /milestone_acs_measure_event_key_key/,
    );
    await setMeasure(fb.milestoneAcId, "account.created", 5, 7);
    const rows = await db
      .select({ id: milestoneAcs.id })
      .from(milestoneAcs)
      .where(eq(milestoneAcs.measureEventKey, "account.created"));
    expect(rows.map((r) => r.id).sort()).toEqual([fa.milestoneAcId, fb.milestoneAcId].sort());
  });

  it("has the lookup index the accept path uses: memex and event key, active measured rows only", async () => {
    const [idx] = (await db.execute(sql`
      SELECT indexdef FROM pg_indexes WHERE indexname = 'milestone_acs_measure_event_key_key'
    `)) as unknown as Array<{ indexdef: string }>;
    expect(idx.indexdef).toMatch(/UNIQUE INDEX/);
    expect(idx.indexdef).toMatch(/\(memex_id, measure_event_key\)/);
    expect(idx.indexdef).toMatch(/measure_event_key IS NOT NULL/);
    expect(idx.indexdef).toMatch(/status = 'active'/);
  });
});

describe("spec-692 (0224): the kind of a sending key", () => {
  it("defaults to test_results, takes outcome_events, and refuses anything else", async () => {
    const base = { memexId: a.memexId, name: "k", prefix: "mxk_test", createdByUserId: a.actor.id };
    const [plain] = await db
      .insert(memexEmissionKeys)
      .values({ ...base, hashedKey: `h-${randomUUID()}` })
      .returning({ kind: memexEmissionKeys.kind });
    expect(plain.kind).toBe("test_results");
    const [outcome] = await db
      .insert(memexEmissionKeys)
      .values({ ...base, hashedKey: `h-${randomUUID()}`, kind: "outcome_events" })
      .returning({ kind: memexEmissionKeys.kind });
    expect(outcome.kind).toBe("outcome_events");
    const err = await failure(
      db.execute(sql`
        INSERT INTO memex_emission_keys (memex_id, name, hashed_key, prefix, kind)
        VALUES (${a.memexId}::uuid, 'k', ${`h-${randomUUID()}`}, 'mxk_test', 'browser')
      `),
    );
    expect(messageOf(err)).toMatch(/memex_emission_keys_kind_valid/);
  });
});

describe("spec-692 (0224): the raw events table", () => {
  it("is partitioned by day on received_at, with today's partition, days ahead and no default", async () => {
    const rows = (await db.execute(sql`
      SELECT c.relname AS name, pg_get_expr(c.relpartbound, c.oid) AS bound
      FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
      WHERE i.inhparent = 'public.outcome_events'::regclass
    `)) as unknown as Array<{ name: string; bound: string }>;
    expect(rows.length).toBeGreaterThanOrEqual(30);
    expect(rows.filter((r) => r.bound === "DEFAULT")).toEqual([]);
    expect(rows.filter((r) => !/^outcome_events_\d{8}$/.test(r.name))).toEqual([]);
    const [{ key }] = (await db.execute(sql`
      SELECT pg_get_partkeydef('public.outcome_events'::regclass) AS key
    `)) as unknown as Array<{ key: string }>;
    expect(key).toBe("RANGE (received_at)");
  });

  it("takes a row for now, pending by default, and reads it back through db.query", async () => {
    const eventId = `evt-${randomUUID()}`;
    await db.insert(outcomeEvents).values({
      memexId: a.memexId,
      outcomeId: randomUUID(),
      behaviourId: fa.milestoneAcId,
      eventId,
      eventKey: "account.created",
      subject: "s-1",
      occurredAt: new Date(Date.now() - 86_400_000),
    });
    const row = await db.query.outcomeEvents.findFirst({ where: eq(outcomeEvents.eventId, eventId) });
    expect(row).toMatchObject({ countPending: true, specRef: null, subject: "s-1" });
    expect(row?.receivedAt).toBeInstanceOf(Date);
  });

  it("reports the pending rows per Memex through outcome_events_backlog()", async () => {
    const rows = (await db.execute(sql`SELECT memex_id, pending::int AS pending FROM outcome_events_backlog(1000)`)) as unknown as Array<{
      memex_id: string;
      pending: number;
    }>;
    expect(rows.find((r) => r.memex_id === a.memexId)?.pending).toBe(1);
    expect(rows.find((r) => r.memex_id === b.memexId)).toBeUndefined();
  });
});

describe("spec-692 (0224): one event id lands once per Memex", () => {
  it("a repeat is not inserted, whatever its time; the same id in another Memex is", async () => {
    const eventId = `evt-${randomUUID()}`;
    const land = (memexId: string, occurredAt: Date) =>
      db
        .insert(outcomeEventIds)
        .values({ memexId, eventId, occurredAt })
        .onConflictDoNothing()
        .returning({ eventId: outcomeEventIds.eventId });
    expect(await land(a.memexId, new Date())).toHaveLength(1);
    expect(await land(a.memexId, new Date())).toHaveLength(0);
    expect(await land(a.memexId, new Date(Date.now() - 5 * 86_400_000))).toHaveLength(0);
    expect(await land(b.memexId, new Date())).toHaveLength(1);
  });
});

describe("spec-692 (0224): refusals are counted per bucket", () => {
  it("a second refusal in the same hour adds to the row; another reason is another row", async () => {
    const hour = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000);
    const refuse = (reason: string, n: number, detail: string) =>
      db
        .insert(outcomeEventRefusals)
        .values({ memexId: a.memexId, hour, keyPrefix: "mxk_abcd1234", reason, eventKey: "nope", refusedCount: n, sampleDetail: detail })
        .onConflictDoUpdate({
          target: [
            outcomeEventRefusals.memexId,
            outcomeEventRefusals.hour,
            outcomeEventRefusals.keyPrefix,
            outcomeEventRefusals.reason,
            outcomeEventRefusals.eventKey,
          ],
          set: {
            refusedCount: sql`${outcomeEventRefusals.refusedCount} + excluded.refused_count`,
            lastSeenAt: sql`now()`,
          },
        });
    await refuse("unknown_event_key", 3, "first");
    await refuse("unknown_event_key", 400, "second");
    await refuse("invalid_event", 1, "other");
    const rows = await db
      .select()
      .from(outcomeEventRefusals)
      .where(and(eq(outcomeEventRefusals.memexId, a.memexId), eq(outcomeEventRefusals.hour, hour)));
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.reason === "unknown_event_key")).toMatchObject({ refusedCount: 403, sampleDetail: "first" });
  });

  it("refuses an hour that is not on the hour", async () => {
    const err = await failure(
      db.insert(outcomeEventRefusals).values({
        memexId: a.memexId,
        hour: new Date("2026-12-11T10:30:00Z"),
        keyPrefix: "mxk_abcd1234",
        reason: "invalid_event",
        refusedCount: 1,
      }),
    );
    expect(messageOf(err)).toMatch(/outcome_event_refusals_valid/);
  });
});
