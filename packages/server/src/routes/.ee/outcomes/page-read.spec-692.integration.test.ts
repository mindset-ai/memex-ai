// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-4 — GET /api/:namespace/:memex/measured-outcomes/:handle through the real app
// and a real database, with events sent through the real endpoint and counted by the drain:
//   ac-20  the read returns the Outcome's measured behaviours in criterion order, each with
//          its distinct count for the window, its target and its count by day;
//   ac-22  beside each count of people, the accepted events in the window and per day: one
//          subject twelve times is 1 and 12, twelve subjects once each are 12 and 12;
//   ac-14  the allow-list is empty by default, and a Memex not on it gets the same 404 (same
//          status, same body) as a missing Outcome;
//   ac-11  on a PUBLIC Memex a signed-in non-member and an anonymous caller get that same 404.

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import type { OutcomePageRead } from "@memex/shared";
import { app } from "../../../app.js";
import { db, runWithMemexId } from "../../../db/connection.js";
import { memexEmissionKeys, memexes } from "../../../db/schema.js";
import { outcomeEvents } from "../../../db/.ee/outcomes/schema.js";
import { signSessionToken } from "../../../services/auth-jwt.js";
import { memexSlugsById } from "../../../mcp/refs.js";
import type { RequestCtx } from "../../../services/mutate.js";
import { addMilestoneAc, createMilestone } from "../../../services/milestones/index.js";
import { setBehaviourMeasure } from "../../../services/.ee/outcomes/measure.js";
import { mintOutcomeSendingKey } from "../../../services/.ee/outcomes/sending-keys.js";
import { drainAllOutcomePending } from "../../../services/.ee/outcomes/drain.js";
import { OUTCOME_PAGE_MEMEXES_ENV } from "../../../services/.ee/outcomes/page-allowlist.js";
import { cleanupMilestoneFixtures, seedMilestoneMemex, type MilestoneFixtureMemex } from "../../../services/milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-692/acs/ac-${n}`;
const H = 3_600_000;

let fx: MilestoneFixtureMemex;
let slugs: { namespace: string; memex: string };
let outcome: { handle: string };
let empty: { handle: string };
const tag = `${Date.now().toString(36)}-${process.env.VITEST_POOL_ID ?? "0"}`;
const keys = { once: `pr.once.${tag}`, twelve: `pr.twelve.${tag}`, none: `pr.none.${tag}` };
const savedAllowlist = process.env[OUTCOME_PAGE_MEMEXES_ENV];

const readUrl = (handle: string) => `/api/${slugs.namespace}/${slugs.memex}/measured-outcomes/${handle}`;
const get = (path: string, userId: string | null) =>
  app.request(path, {
    headers: { Host: "memex.ai", ...(userId ? { Authorization: `Bearer ${signSessionToken(userId)}` } : {}) },
  });
const allow = (value: string | undefined) => {
  if (value === undefined) delete process.env[OUTCOME_PAGE_MEMEXES_ENV];
  else process.env[OUTCOME_PAGE_MEMEXES_ENV] = value;
};

beforeAll(async () => {
  fx = await seedMilestoneMemex("outpage");
  slugs = (await memexSlugsById(fx.memexId))!;
  const ctx: RequestCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  const ms = await createMilestone(ctx, fx.memexId, { title: "Onboarding", ownerUserId: fx.actor.id, tag: { kind: "new", value: `outpage-${tag}` } });
  outcome = { handle: ms.handle };
  // Criterion order: ac-1 (unmeasured), ac-2 once each, ac-3 one person twelve times, ac-4 no events.
  await addMilestoneAc(ctx, fx.memexId, ms.handle, "Not measured");
  await addMilestoneAc(ctx, fx.memexId, ms.handle, "Twelve people verified email");
  await addMilestoneAc(ctx, fx.memexId, ms.handle, "One person called twelve times");
  await addMilestoneAc(ctx, fx.memexId, ms.handle, "Nobody connected yet");
  // Set in reverse order, so the read's order is the criteria's, not the measures'.
  await setBehaviourMeasure(ctx, fx.memexId, ms.handle, 4, { eventKey: keys.none, target: 5, windowDays: 7 });
  await setBehaviourMeasure(ctx, fx.memexId, ms.handle, 3, { eventKey: keys.twelve, target: 10, windowDays: 30 });
  await setBehaviourMeasure(ctx, fx.memexId, ms.handle, 2, { eventKey: keys.once, target: 24, windowDays: 30 });
  const bare = await createMilestone(ctx, fx.memexId, { title: "Nothing measured", ownerUserId: fx.actor.id, tag: { kind: "new", value: `outpage-empty-${tag}` } });
  empty = { handle: bare.handle };

  const key = (await mintOutcomeSendingKey(fx.memexId, "page-read test", fx.actor.id)).raw;
  const at = new Date(Date.now() - H).toISOString();
  const events = [
    ...Array.from({ length: 12 }, (_, i) => ({ event_id: `once-${tag}-${i}`, event_key: keys.once, subject: `person-${i}`, occurred_at: at })),
    ...Array.from({ length: 12 }, (_, i) => ({ event_id: `twelve-${tag}-${i}`, event_key: keys.twelve, subject: "person-0", occurred_at: at })),
  ];
  const res = await app.request("/api/outcome-events/batch", {
    method: "POST",
    headers: { "Content-Type": "application/json", Host: "memex.ai", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ events }),
  });
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ accepted: 24, refused: 0 });
  await drainAllOutcomePending();
}, 60_000);

afterEach(() => allow(savedAllowlist));

afterAll(async () => {
  allow(savedAllowlist);
  await runWithMemexId(fx.memexId, () => db.delete(outcomeEvents).where(eq(outcomeEvents.memexId, fx.memexId)));
  await db.delete(memexEmissionKeys).where(eq(memexEmissionKeys.memexId, fx.memexId));
  await cleanupMilestoneFixtures();
});

describe("spec-692 t-4: the hidden page's read for a member, on the allow-list", () => {
  it("returns the measured behaviours in criterion order with count, target, window and count by day (ac-20)", async () => {
    tagAc(AC(20));
    allow(`other/memex, ${slugs.namespace}/${slugs.memex}`);
    const res = await get(readUrl(outcome.handle), fx.member.id);
    expect(res.status).toBe(200);
    const read = (await res.json()) as OutcomePageRead;
    expect(read.outcome).toEqual({ handle: outcome.handle, title: "Onboarding" });
    // The unmeasured criterion is not a step; the rest in criterion order.
    expect(read.behaviours.map((b) => [b.handle, b.seq, b.eventKey, b.target, b.windowDays])).toEqual([
      ["ac-2", 2, keys.once, 24, 30],
      ["ac-3", 3, keys.twelve, 10, 30],
      ["ac-4", 4, keys.none, 5, 7],
    ]);
    const [once, twelve, none] = read.behaviours;
    expect(once!.count).toBe(12);
    expect(twelve!.count).toBe(1);
    expect(none!.count).toBeNull();
    // The daily series ends today and carries today's distinct count.
    const today = new Date(Date.now() - H).toISOString().slice(0, 10);
    expect(once!.dailySeries.at(-1)?.day).toBe(new Date().toISOString().slice(0, 10));
    expect(once!.dailySeries.find((p) => p.day === today)?.count).toBe(12);
    // Each line covers its own window, the one the row names ("Last 30 days"), not the
    // longest series the store keeps (found on int, 11 Dec 2026).
    expect(once!.dailySeries).toHaveLength(30);
    expect(none!.dailySeries).toHaveLength(7);
    expect(once!.lastEventAt).not.toBeNull();
    expect(none!.lastEventAt).toBeNull();
    expect(read.health.lastEventAt).not.toBeNull();
    expect(read.health.refusalsLast24h).toBe(0);
  });

  it("gives the accepted events beside the people, in the window and per day (ac-22)", async () => {
    tagAc(AC(22));
    allow(`${slugs.namespace}/${slugs.memex}`);
    const read = (await (await get(readUrl(outcome.handle), fx.actor.id)).json()) as OutcomePageRead;
    const [once, twelve, none] = read.behaviours;
    // Twelve subjects once each: 12 people, 12 events. One subject twelve times: 1 person, 12 events.
    expect([once!.count, once!.eventCount]).toEqual([12, 12]);
    expect([twelve!.count, twelve!.eventCount]).toEqual([1, 12]);
    expect([none!.count, none!.eventCount]).toEqual([null, null]);
    const today = new Date(Date.now() - H).toISOString().slice(0, 10);
    expect(twelve!.dailySeries.find((p) => p.day === today)).toEqual({ day: today, count: 1, eventCount: 12 });
    for (const b of read.behaviours) for (const p of b.dailySeries) expect(p.eventCount).toBeGreaterThanOrEqual(p.count);
  });

  it("an Outcome with no measure is read with no steps", async () => {
    allow("*");
    const read = (await (await get(readUrl(empty.handle), fx.member.id)).json()) as OutcomePageRead;
    expect(read.behaviours).toEqual([]);
  });
});

describe("spec-692 t-4: one not-found for every refusal (std-7)", () => {
  async function notFoundBody(path: string, userId: string | null) {
    const res = await get(path, userId);
    expect(res.status).toBe(404);
    return res.text();
  }

  it("is closed by default, and a Memex off the list gets exactly a missing Outcome's 404 (ac-14)", async () => {
    tagAc(AC(14));
    allow(undefined);
    const offListBody = await notFoundBody(readUrl(outcome.handle), fx.member.id);
    allow("");
    expect(await notFoundBody(readUrl(outcome.handle), fx.member.id)).toBe(offListBody);
    allow("someone/else");
    expect(await notFoundBody(readUrl(outcome.handle), fx.member.id)).toBe(offListBody);
    allow(`${slugs.namespace}/${slugs.memex}`);
    expect(await notFoundBody(readUrl("ms-99999"), fx.member.id)).toBe(offListBody);
    expect(await notFoundBody(readUrl("not-a-handle"), fx.member.id)).toBe(offListBody);
    expect(offListBody).not.toContain(outcome.handle);
  });

  it("on a public Memex, a signed-in non-member and an anonymous caller get the same 404 and no numbers (ac-11)", async () => {
    tagAc(AC(11));
    allow(`${slugs.namespace}/${slugs.memex}`);
    const missing = await notFoundBody(readUrl("ms-99999"), fx.member.id);
    await db.update(memexes).set({ visibility: "public" }).where(eq(memexes.id, fx.memexId));
    try {
      expect(await notFoundBody(readUrl(outcome.handle), fx.outsider.id)).toBe(missing);
      expect(await notFoundBody(readUrl(outcome.handle), null)).toBe(missing);
      // The member still reads it on the same public Memex.
      expect((await get(readUrl(outcome.handle), fx.member.id)).status).toBe(200);
    } finally {
      await db.update(memexes).set({ visibility: "private" }).where(eq(memexes.id, fx.memexId));
    }
  });

  it("with Milestones switched off, a member gets the same 404", async () => {
    allow("*");
    const missing = await notFoundBody(readUrl("ms-99999"), fx.member.id);
    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, fx.memexId));
    try {
      expect(await notFoundBody(readUrl(outcome.handle), fx.member.id)).toBe(missing);
    } finally {
      await db.update(memexes).set({ milestonesEnabled: true }).where(eq(memexes.id, fx.memexId));
    }
  });
});
