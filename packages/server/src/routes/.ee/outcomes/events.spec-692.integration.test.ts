// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-2 — POST /api/outcome-events{,/batch} through the real app and a real
// database: the key before the body, the refusals and their records, once-per-Memex ids,
// the off switch, the rate, the backlog gate and its separation from test results, and the
// sending-key surface (created by a member, shown once, revocable).

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  OUTCOME_EVENTS_BATCH_MAX_BODY_BYTES,
  OUTCOME_EVENTS_MAX_BATCH,
  OUTCOME_REFUSAL_BUCKETS_PER_HOUR_MAX,
  type OutcomeEventBatchResponse,
} from "@memex/shared";
import { app } from "../../../app.js";
import { db, runWithMemexId } from "../../../db/connection.js";
import { documents, memexEmissionKeys, milestoneAcs, testEvents } from "../../../db/schema.js";
import {
  outcomeDailyCounts,
  outcomeEventIds,
  outcomeEventRefusals,
  outcomeEvents,
} from "../../../db/.ee/outcomes/schema.js";
import { signSessionToken } from "../../../services/auth-jwt.js";
import { mintEmissionKey } from "../../../services/emission-keys.js";
import { memexSlugsById } from "../../../mcp/refs.js";
import { getPendingDepth } from "../../../services/test-event-drain.js";
import { emissionGate } from "../../../middleware/emission-admission.js";
import { EmissionGate } from "../../../services/admission/emission-gate.js";
import { __setOutcomeEventsGateForTest } from "../../../services/.ee/outcomes/admission.js";
import { OutcomeRateLimiter, __setOutcomeRateLimiterForTest } from "../../../services/.ee/outcomes/rate-limit.js";
import { drainAllOutcomePending } from "../../../services/.ee/outcomes/drain.js";
import { readBehaviourCounts } from "../../../services/.ee/outcomes/counts.js";
import { readRecentRefusals } from "../../../services/.ee/outcomes/refusals.js";
import { mintOutcomeSendingKey } from "../../../services/.ee/outcomes/sending-keys.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  type MilestoneFixtureMemex,
} from "../../../services/milestones/__test__/fixtures.js";
import { seedMilestoneAcAndSpec, type SignoffFixture } from "../../../services/milestones/__test__/signoff-fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-692/acs/ac-${n}`;
const H = 3_600_000;

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;
let fa: SignoffFixture; // behaviour in A, measured as `signup.a`
let fa2: SignoffFixture; // a second behaviour in A, measured as `archived.a` on its own Outcome
let fb: SignoffFixture; // behaviour in B, measured as `signup.a` too
let keyA: string;
let keyA2: string;
let keyB: string;
let testKeyA: string;
let outcomeA2: string;

const post = (path: string, key: string | null, body: unknown, headers: Record<string, string> = {}) =>
  app.request(path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Host: "memex.ai",
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

let n = 0;
const ev = (over: Record<string, unknown> = {}) => ({
  event_id: `e-${Date.now().toString(36)}-${++n}`,
  event_key: "signup.a",
  subject: `s-${n}`,
  occurred_at: new Date(Date.now() - H).toISOString(),
  ...over,
});

const refusalRows = (memexId: string) =>
  runWithMemexId(memexId, async () =>
    db.select().from(outcomeEventRefusals).where(eq(outcomeEventRefusals.memexId, memexId)),
  );

const setMeasure = (acId: string, key: string | null, target: number | null, windowDays: number | null) =>
  db
    .update(milestoneAcs)
    .set({ measureEventKey: key, measureTarget: target, measureWindowDays: windowDays })
    .where(eq(milestoneAcs.id, acId));

beforeAll(async () => {
  a = await seedMilestoneMemex("oeroutea");
  b = await seedMilestoneMemex("oerouteb");
  fa = await seedMilestoneAcAndSpec(a, "oer-a");
  fa2 = await seedMilestoneAcAndSpec(a, "oer-a2");
  fb = await seedMilestoneAcAndSpec(b, "oer-b");
  await setMeasure(fa.milestoneAcId, "signup.a", 100, 30);
  await setMeasure(fa2.milestoneAcId, "archived.a", 10, 7);
  await setMeasure(fb.milestoneAcId, "signup.a", 100, 30);
  const [row] = await db.select({ m: milestoneAcs.milestoneId }).from(milestoneAcs).where(eq(milestoneAcs.id, fa2.milestoneAcId));
  outcomeA2 = row.m;
  keyA = (await mintOutcomeSendingKey(a.memexId, "a", a.actor.id)).raw;
  keyA2 = (await mintOutcomeSendingKey(a.memexId, "a2", a.actor.id)).raw;
  keyB = (await mintOutcomeSendingKey(b.memexId, "b", b.actor.id)).raw;
  testKeyA = (await mintEmissionKey(a.memexId, "tests", a.actor.id)).raw;
});

afterEach(() => {
  __setOutcomeEventsGateForTest(null);
  __setOutcomeRateLimiterForTest(null);
});

afterAll(async () => {
  for (const m of [a, b]) {
    await runWithMemexId(m.memexId, () => db.delete(outcomeEvents).where(eq(outcomeEvents.memexId, m.memexId)));
  }
  await db.delete(memexEmissionKeys).where(inArray(memexEmissionKeys.memexId, [a.memexId, b.memexId]));
  await cleanupMilestoneFixtures();
});

describe("spec-692: sending one event or a batch", () => {
  it("accepts one event and a batch, each recorded against its behaviour, Outcome, time and Spec", async () => {
    tagAc(AC(2));
    const occurred = new Date(Date.now() - 2 * H);
    const one = ev({ occurred_at: occurred.toISOString(), spec_ref: "spec-12" });
    const res = await post("/api/outcome-events", keyA, one);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ accepted: true, duplicate: false });

    const batch = await post("/api/outcome-events/batch", keyA, { events: [ev(), ev()] });
    expect(batch.status).toBe(200);
    const body = (await batch.json()) as OutcomeEventBatchResponse;
    expect(body).toMatchObject({ accepted: 2, duplicates: 0, refused: 0 });
    expect(body.results.map((r) => r.status)).toEqual(["accepted", "accepted"]);

    const [row] = await runWithMemexId(a.memexId, () =>
      db.select().from(outcomeEvents).where(and(eq(outcomeEvents.memexId, a.memexId), eq(outcomeEvents.eventId, one.event_id))),
    );
    const [ms] = await db.select({ m: milestoneAcs.milestoneId }).from(milestoneAcs).where(eq(milestoneAcs.id, fa.milestoneAcId));
    expect(row).toMatchObject({
      behaviourId: fa.milestoneAcId,
      outcomeId: ms.m,
      eventKey: "signup.a",
      subject: one.subject,
      specRef: "spec-12",
      countPending: true,
    });
    expect(row.occurredAt.toISOString()).toBe(occurred.toISOString());

    await drainAllOutcomePending();
    const counts = await readBehaviourCounts(a.memexId, [{ behaviourId: fa.milestoneAcId, windowDays: 30 }]);
    expect(counts.get(fa.milestoneAcId)?.count).toBeGreaterThanOrEqual(3);
  });
});

describe("spec-692: the key comes before the body", () => {
  it("refuses a missing or unknown key as unknown_key without reading the body, and records nothing", async () => {
    tagAc(AC(15));
    tagAc(AC(3));
    const before = (await refusalRows(a.memexId)).length;
    for (const key of [null, "mxk_not-a-real-key", "Basic abc"]) {
      // A body that is not JSON at all: were it read first, the answer would be invalid_body.
      const res = await post("/api/outcome-events", key, "{{{ not json");
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ reason: "unknown_key" });
    }
    expect((await refusalRows(a.memexId)).length).toBe(before);
  });

  it("refuses a test-result key here, and an Outcome events key on /api/test-events", async () => {
    tagAc(AC(16));
    tagAc(AC(4));
    const res = await post("/api/outcome-events", testKeyA, ev());
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ reason: "wrong_key_kind" });

    const slugs = await memexSlugsById(a.memexId);
    const te = await post("/api/test-events", keyA, {
      subject_ref: `${slugs!.namespace}/${slugs!.memex}/specs/spec-1/acs/ac-1`,
      status: "pass",
    });
    expect(te.status).toBe(401);
    const rows = await db.select({ id: testEvents.id }).from(testEvents).where(eq(testEvents.memexId, a.memexId));
    expect(rows).toHaveLength(0);
  });
});

describe("spec-692: refusals with a reason the sender can act on, recorded and readable", () => {
  it("gives each refusal its own reason code and records every one once the key is known", async () => {
    tagAc(AC(15));
    tagAc(AC(3));
    const cases: Array<{ res: Promise<Response>; status: number; reason: string }> = [
      { res: post("/api/outcome-events", keyA2, "not json"), status: 400, reason: "invalid_body" },
      { res: post("/api/outcome-events/batch", keyA2, { nope: true }), status: 400, reason: "invalid_body" },
      {
        res: post("/api/outcome-events/batch", keyA2, { events: Array.from({ length: OUTCOME_EVENTS_MAX_BATCH + 1 }, () => ev()) }),
        status: 413,
        reason: "batch_too_large",
      },
      { res: post("/api/outcome-events/batch", keyA2, { events: [] }), status: 413, reason: "batch_too_large" },
      {
        res: post("/api/outcome-events/batch", keyA2, "x".repeat(OUTCOME_EVENTS_BATCH_MAX_BODY_BYTES + 1)),
        status: 413,
        reason: "body_too_large",
      },
      { res: post("/api/outcome-events", keyA2, ev({ event_key: "nobody.measures.this" })), status: 422, reason: "unknown_event_key" },
      { res: post("/api/outcome-events", keyA2, ev({ subject: "has spaces in it" })), status: 422, reason: "invalid_event" },
      {
        res: post("/api/outcome-events", keyA2, ev({ occurred_at: new Date(Date.now() - 91 * 24 * H).toISOString() })),
        status: 422,
        reason: "occurred_at_out_of_range",
      },
    ];
    for (const c of cases) {
      const res = await c.res;
      expect(res.status, c.reason).toBe(c.status);
      const body = (await res.json()) as { reason: string; error: string };
      expect(body.reason).toBe(c.reason);
      expect(body.error.length).toBeGreaterThan(10);
    }

    const prefix = (await db.select().from(memexEmissionKeys).where(eq(memexEmissionKeys.memexId, a.memexId)))
      .find((k) => keyA2.startsWith(k.prefix) && k.name === "a2")!.prefix;
    const views = await readRecentRefusals(a.memexId, { limit: 100 });
    const mine = views.filter((v) => v.keyPrefix === prefix);
    const reasons = new Set(mine.map((v) => v.reason));
    for (const r of ["invalid_body", "batch_too_large", "body_too_large", "unknown_event_key", "invalid_event", "occurred_at_out_of_range"]) {
      expect(reasons, r).toContain(r);
    }
    expect(mine.find((v) => v.reason === "unknown_event_key")?.eventKey).toBe("nobody.measures.this");
    expect(mine.find((v) => v.reason === "invalid_body")?.eventKey).toBeNull();
  });

  it("refuses a call over the backlog mark as backlog_full, and records it", async () => {
    tagAc(AC(15));
    tagAc(AC(21));
    __setOutcomeEventsGateForTest(new EmissionGate({ mark: 10, mode: "enforcing", depthOf: async () => 11 }));
    const res = await post("/api/outcome-events/batch", keyB, { events: [ev(), ev()] });
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ reason: "backlog_full" });
    const rows = await refusalRows(b.memexId);
    expect(rows.find((r) => r.reason === "backlog_full")?.refusedCount).toBeGreaterThanOrEqual(2);
  });

  it("answers every event of a mixed batch at its index; none is dropped silently", async () => {
    tagAc(AC(3));
    const good = ev();
    const res = await post("/api/outcome-events/batch", keyA, {
      events: [good, ev({ event_key: "nope.nope" }), { ...good }, 42],
    });
    const body = (await res.json()) as OutcomeEventBatchResponse;
    expect(body.results.map((r) => [r.index, r.status])).toEqual([
      [0, "accepted"],
      [1, "refused"],
      [2, "duplicate"],
      [3, "refused"],
    ]);
    expect(body).toMatchObject({ accepted: 1, duplicates: 1, refused: 2 });
  });
});

describe("spec-692: one event id counts once per Memex", () => {
  it("counts an id once whether repeated in one batch, in separate calls or on different days", async () => {
    tagAc(AC(16));
    tagAc(AC(3));
    const id = `dup-${Date.now().toString(36)}`;
    const first = await post("/api/outcome-events/batch", keyA, { events: [ev({ event_id: id }), ev({ event_id: id })] });
    expect(((await first.json()) as OutcomeEventBatchResponse).results.map((r) => r.status)).toEqual(["accepted", "duplicate"]);
    const again = await post("/api/outcome-events", keyA, ev({ event_id: id }));
    expect(await again.json()).toEqual({ accepted: true, duplicate: true });
    const otherDay = await post("/api/outcome-events", keyA, ev({ event_id: id, occurred_at: new Date(Date.now() - 5 * 24 * H).toISOString() }));
    expect(await otherDay.json()).toEqual({ accepted: true, duplicate: true });

    const raw = await runWithMemexId(a.memexId, () =>
      db.select().from(outcomeEvents).where(and(eq(outcomeEvents.memexId, a.memexId), eq(outcomeEvents.eventId, id))),
    );
    expect(raw).toHaveLength(1);
  });

  it("counts the same id from two Memexes once in each", async () => {
    tagAc(AC(16));
    tagAc(AC(4));
    const id = `shared-${Date.now().toString(36)}`;
    for (const key of [keyA, keyB]) {
      const res = await post("/api/outcome-events", key, ev({ event_id: id }));
      expect(await res.json()).toEqual({ accepted: true, duplicate: false });
    }
    for (const m of [a, b]) {
      const ids = await runWithMemexId(m.memexId, () =>
        db.select().from(outcomeEventIds).where(and(eq(outcomeEventIds.memexId, m.memexId), eq(outcomeEventIds.eventId, id))),
      );
      expect(ids).toHaveLength(1);
    }
  });
});

describe("spec-692: one Memex's events are never counted for another", () => {
  it("binds the key to its Memex: B's events land on B's behaviour only, though both measure the same key", async () => {
    tagAc(AC(4));
    await drainAllOutcomePending();
    const before = await readBehaviourCounts(a.memexId, [{ behaviourId: fa.milestoneAcId, windowDays: 30 }]);
    const subject = `only-b-${Date.now().toString(36)}`;
    await post("/api/outcome-events", keyB, ev({ subject }));
    await drainAllOutcomePending();
    const after = await readBehaviourCounts(a.memexId, [{ behaviourId: fa.milestoneAcId, windowDays: 30 }]);
    expect(after.get(fa.milestoneAcId)?.count).toBe(before.get(fa.milestoneAcId)?.count);
    // The suite runs as the owner role, so RLS is not in play here (outcome-events-rls covers
    // it); the Memex filter is explicit.
    const inA = await runWithMemexId(a.memexId, () =>
      db.select().from(outcomeEvents).where(and(eq(outcomeEvents.memexId, a.memexId), eq(outcomeEvents.subject, subject))),
    );
    expect(inA).toHaveLength(0);
    const inB = await runWithMemexId(b.memexId, () =>
      db.select().from(outcomeEvents).where(and(eq(outcomeEvents.memexId, b.memexId), eq(outcomeEvents.subject, subject))),
    );
    expect(inB.map((r) => r.behaviourId)).toEqual([fb.milestoneAcId]);
  });
});

describe("spec-692: collection switches off with the measure or the Outcome", () => {
  it("refuses an event whose key no measure uses, and one whose Outcome is archived", async () => {
    tagAc(AC(21));
    const live = await post("/api/outcome-events", keyA, ev({ event_key: "archived.a" }));
    expect(live.status).toBe(202);

    await runWithMemexId(a.memexId, () => db.update(documents).set({ archivedAt: new Date() }).where(eq(documents.id, outcomeA2)));
    try {
      const archived = await post("/api/outcome-events", keyA, ev({ event_key: "archived.a" }));
      expect(archived.status).toBe(422);
      expect(await archived.json()).toMatchObject({ reason: "unknown_event_key" });
    } finally {
      await runWithMemexId(a.memexId, () => db.update(documents).set({ archivedAt: null }).where(eq(documents.id, outcomeA2)));
    }

    await setMeasure(fa2.milestoneAcId, null, null, null);
    try {
      const removed = await post("/api/outcome-events", keyA, ev({ event_key: "archived.a" }));
      expect(removed.status).toBe(422);
      expect(await removed.json()).toMatchObject({ reason: "unknown_event_key" });
    } finally {
      await setMeasure(fa2.milestoneAcId, "archived.a", 10, 7);
    }
  });
});

describe("spec-692: the per-Memex rate limit", () => {
  it("refuses a call the minute's quota cannot take, whole, as rate_limited, and stores none of it", async () => {
    tagAc(AC(21));
    __setOutcomeRateLimiterForTest(new OutcomeRateLimiter({ limit: 5 }));
    const first = await post("/api/outcome-events/batch", keyB, { events: Array.from({ length: 3 }, () => ev()) });
    expect(first.status).toBe(200);
    expect(((await first.json()) as OutcomeEventBatchResponse).accepted).toBe(3);

    // Three more cannot fit in the two left: the whole call is refused, so a sender that
    // retries a 429 loses nothing, and none of the three is stored.
    const over = Array.from({ length: 3 }, () => ev());
    const second = await post("/api/outcome-events/batch", keyB, { events: over });
    expect(second.status).toBe(429);
    expect(await second.json()).toMatchObject({ reason: "rate_limited" });
    const stored = await runWithMemexId(b.memexId, () =>
      db.select().from(outcomeEventIds).where(
        and(eq(outcomeEventIds.memexId, b.memexId), inArray(outcomeEventIds.eventId, over.map((e) => e.event_id))),
      ),
    );
    expect(stored).toHaveLength(0);

    expect((await post("/api/outcome-events/batch", keyB, { events: [ev(), ev()] })).status).toBe(200);
    const next = await post("/api/outcome-events", keyB, ev());
    expect(next.status).toBe(429);
    expect(await next.json()).toMatchObject({ reason: "rate_limited" });
    const rows = await refusalRows(b.memexId);
    expect(rows.filter((r) => r.reason === "rate_limited").reduce((s, r) => s + r.refusedCount, 0)).toBeGreaterThanOrEqual(4);
  });
});

describe("spec-692: a flood costs bounded writes and leaves test results alone", () => {
  it("stores refusals as at most one row per key, reason, event key and hour, capped per hour", async () => {
    tagAc(AC(21));
    const fresh = await seedMilestoneMemex("oeflood");
    const key = await mintOutcomeSendingKey(fresh.memexId, "flood", fresh.actor.id);
    const testDepthBefore = await runWithMemexId(a.memexId, () => getPendingDepth(a.memexId));
    const gateArrivalsBefore = emissionGate().arrivals;

    let sent = 0;
    // Six full batches: 3,000 events with 1,500 distinct made-up event keys, sent twice.
    for (let round = 0; round < 2; round++) {
      for (let k = 0; k < 3; k++) {
        const events = Array.from({ length: OUTCOME_EVENTS_MAX_BATCH }, (_, i) =>
          ev({ event_key: `made.up.${k * OUTCOME_EVENTS_MAX_BATCH + i}` }),
        );
        const res = await post("/api/outcome-events/batch", key.raw, { events });
        expect(res.status).toBe(200);
        sent += events.length;
      }
    }

    const rows = await refusalRows(fresh.memexId);
    // Every row a distinct bucket (the primary key) and no more than the cap plus the
    // keyless bucket the rest fold into.
    expect(rows.length).toBeLessThanOrEqual(OUTCOME_REFUSAL_BUCKETS_PER_HOUR_MAX + 1);
    expect(rows.reduce((s, r) => s + r.refusedCount, 0)).toBe(sent);
    expect(rows.find((r) => r.eventKey === "")?.refusedCount).toBeGreaterThan(0);

    // The test-result route's queue and gate saw none of it.
    expect(await runWithMemexId(a.memexId, () => getPendingDepth(a.memexId))).toBe(testDepthBefore);
    expect(emissionGate().arrivals).toEqual(gateArrivalsBefore);
    const pendingTests = await db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM test_events WHERE memex_id = ${fresh.memexId}::uuid`,
    );
    expect(Number(pendingTests[0]?.n ?? 0)).toBe(0);
  }, 60_000);
});

describe("spec-692: sending keys — created by a member, shown once, revocable", () => {
  it("returns the raw key from the create call only, lists metadata, and a revoked key is refused", async () => {
    tagAc(AC(4));
    const slugs = await memexSlugsById(a.memexId);
    const base = `/api/${slugs!.namespace}/${slugs!.memex}/outcome-sending-keys`;
    const bearer = signSessionToken(a.member.id);
    const authed = (path: string, init: RequestInit = {}) =>
      app.request(path, {
        ...init,
        headers: { Authorization: `Bearer ${bearer}`, Host: "memex.ai", "Content-Type": "application/json" },
      });

    const created = await authed(base, { method: "POST", body: JSON.stringify({ name: "prod sender" }) });
    expect(created.status).toBe(201);
    const made = (await created.json()) as { key: string; id: string; kind: string; prefix: string };
    expect(made.key).toMatch(/^mxk_/);
    expect(made.kind).toBe("outcome_events");

    const listed = (await (await authed(base)).json()) as Array<Record<string, unknown>>;
    const mine = listed.find((k) => k.id === made.id)!;
    expect(mine).toBeDefined();
    expect(JSON.stringify(listed)).not.toContain(made.key);
    expect(mine).not.toHaveProperty("key");
    expect(mine).not.toHaveProperty("hashedKey");

    // The test-result Emission Keys list does not show it.
    const emissionList = (await (await authed(`/api/${slugs!.namespace}/${slugs!.memex}/emission-keys`)).json()) as Array<{ id: string }>;
    expect(emissionList.map((k) => k.id)).not.toContain(made.id);

    expect((await post("/api/outcome-events", made.key, ev())).status).toBe(202);
    const revoked = await authed(`${base}/${made.id}/revoke`, { method: "POST" });
    expect(revoked.status).toBe(200);
    const refused = await post("/api/outcome-events", made.key, ev());
    expect(refused.status).toBe(401);
    expect(await refused.json()).toMatchObject({ reason: "unknown_key" });

    // Someone outside the Memex cannot list or create.
    const outsider = signSessionToken(a.outsider.id);
    const denied = await app.request(base, { headers: { Authorization: `Bearer ${outsider}`, Host: "memex.ai" } });
    expect(denied.status).not.toBe(200);
  });
});

describe("spec-692: stored counts after the drain", () => {
  it("leaves daily counts in place for the days the drain counted", async () => {
    tagAc(AC(2));
    await drainAllOutcomePending();
    const days = await runWithMemexId(a.memexId, () =>
      db.select().from(outcomeDailyCounts).where(eq(outcomeDailyCounts.behaviourId, fa.milestoneAcId)),
    );
    expect(days.length).toBeGreaterThan(0);
    for (const d of days) expect(d.eventCount).toBeGreaterThanOrEqual(d.distinctSubjects);
  });
});
