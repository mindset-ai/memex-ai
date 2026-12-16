// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-4 — an agent reads an Outcome's measured numbers with get({ ref, view:
// 'measures' }), through createMcpServer's registered handlers, against events sent through
// the real endpoint and counted by the drain:
//   ac-8   the agent gets the same count, events, target, counts by day, last event time and
//          recent refusals the page's read returns, and a non-member sees none of them;
//   ac-11  on a PUBLIC Memex a signed-in non-member gets no counts, event keys or refusals
//          from MCP, and the existing milestone reads show a measure's definition read-only
//          (the event key to members only, no numbers to anyone);
//   ac-1   the web half of "shown read-only": the existing reads carry the definition and no
//          write.
//   std-54 a view on `get`, not a tool.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { toolManifest, type OutcomePageRead } from "@memex/shared";
import { app } from "../../../app.js";
import { db, runWithMemexId } from "../../../db/connection.js";
import { memexEmissionKeys, memexes } from "../../../db/schema.js";
import { outcomeEvents } from "../../../db/.ee/outcomes/schema.js";
import { createMcpServer } from "../../../mcp/tools.js";
import { memexSlugsById } from "../../../mcp/refs.js";
import { signSessionToken } from "../../auth-jwt.js";
import type { RequestCtx } from "../../mutate.js";
import { addMilestoneAc, createMilestone } from "../../milestones/index.js";
import { cleanupMilestoneFixtures, seedMilestoneMemex, type MilestoneFixtureMemex } from "../../milestones/__test__/fixtures.js";
import { setBehaviourMeasure } from "./measure.js";
import { mintOutcomeSendingKey } from "./sending-keys.js";
import { drainAllOutcomePending } from "./drain.js";
import { OUTCOME_PAGE_MEMEXES_ENV } from "./page-allowlist.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-692/acs/ac-${n}`;
const H = 3_600_000;

interface ToolResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
}
type Registry = Record<string, { handler: (a: Record<string, unknown>, e: unknown) => Promise<ToolResult> }>;
const get = async (userId: string, args: Record<string, unknown>) => {
  const r = await (createMcpServer(userId) as unknown as { _registeredTools: Registry })._registeredTools.get.handler(args, {});
  return { ...r, text: r.content.map((c) => c.text).join("\n") };
};

let fx: MilestoneFixtureMemex;
let slugs: { namespace: string; memex: string };
let msRef: string;
let handle: string;
const tag = `${Date.now().toString(36)}-${process.env.VITEST_POOL_ID ?? "0"}`;
const keys = { a: `ov.a.${tag}`, b: `ov.b.${tag}` };
const typo = `ov.typo.${tag}`;

beforeAll(async () => {
  fx = await seedMilestoneMemex("outview");
  slugs = (await memexSlugsById(fx.memexId))!;
  const ctx: RequestCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  const ms = await createMilestone(ctx, fx.memexId, { title: "Onboarding", ownerUserId: fx.actor.id, tag: { kind: "new", value: `outview-${tag}` } });
  handle = ms.handle;
  msRef = `${slugs.namespace}/${slugs.memex}/milestones/${ms.handle}`;
  await addMilestoneAc(ctx, fx.memexId, ms.handle, "People sign up");
  await addMilestoneAc(ctx, fx.memexId, ms.handle, "People connect an agent");
  await setBehaviourMeasure(ctx, fx.memexId, ms.handle, 1, { eventKey: keys.a, target: 10, windowDays: 30 });
  await setBehaviourMeasure(ctx, fx.memexId, ms.handle, 2, { eventKey: keys.b, target: 4, windowDays: 7 });
  const key = (await mintOutcomeSendingKey(fx.memexId, "view test", fx.actor.id)).raw;
  const at = new Date(Date.now() - H).toISOString();
  const events = [
    { event_id: `v-${tag}-1`, event_key: keys.a, subject: "p1", occurred_at: at },
    { event_id: `v-${tag}-2`, event_key: keys.a, subject: "p1", occurred_at: at },
    { event_id: `v-${tag}-3`, event_key: keys.a, subject: "p2", occurred_at: at },
    // A key no measure uses: refused, and the refusal is read back.
    { event_id: `v-${tag}-4`, event_key: typo, subject: "p3", occurred_at: at },
  ];
  const res = await app.request("/api/outcome-events/batch", {
    method: "POST",
    headers: { "Content-Type": "application/json", Host: "memex.ai", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ events }),
  });
  expect(await res.json()).toMatchObject({ accepted: 3, refused: 1 });
  await drainAllOutcomePending();
}, 60_000);

afterAll(async () => {
  await runWithMemexId(fx.memexId, () => db.delete(outcomeEvents).where(eq(outcomeEvents.memexId, fx.memexId)));
  await db.delete(memexEmissionKeys).where(eq(memexEmissionKeys.memexId, fx.memexId));
  await cleanupMilestoneFixtures();
});

describe("spec-692 t-4: get(view: 'measures') on an Outcome", () => {
  it("gives a member the same numbers the page's read returns (ac-8)", async () => {
    tagAc(AC(8));
    const view = await get(fx.member.id, { ref: msRef, view: "measures" });
    expect(view.isError, view.text).toBeFalsy();
    expect(view.text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);

    const saved = process.env[OUTCOME_PAGE_MEMEXES_ENV];
    process.env[OUTCOME_PAGE_MEMEXES_ENV] = `${slugs.namespace}/${slugs.memex}`;
    let read: OutcomePageRead;
    try {
      const res = await app.request(`/api/${slugs.namespace}/${slugs.memex}/measured-outcomes/${handle}`, {
        headers: { Host: "memex.ai", Authorization: `Bearer ${signSessionToken(fx.member.id)}` },
      });
      read = (await res.json()) as OutcomePageRead;
    } finally {
      if (saved === undefined) delete process.env[OUTCOME_PAGE_MEMEXES_ENV];
      else process.env[OUTCOME_PAGE_MEMEXES_ENV] = saved;
    }
    const [a, b] = read.behaviours;
    expect([a!.count, a!.eventCount, b!.count]).toEqual([2, 3, null]);
    // Count, events, window and target, in the page's numbers, per behaviour by its ref.
    expect(view.text).toContain(`- ref: ${msRef}/acs/ac-1 "People sign up" · event ${keys.a} · 2 people · 3 events in the last 30 days · target 10 people (20%) · last event ${a!.lastEventAt!.slice(0, 16)}Z`);
    expect(view.text).toContain(`- ref: ${msRef}/acs/ac-2 "People connect an agent" · event ${keys.b} · No events yet · target 4 people in 7 days`);
    // Counts by day: the day with events, as people/events.
    const day = a!.dailySeries.find((p) => p.count > 0)!;
    expect(view.text).toContain(`${day.day} ${day.count}/${day.eventCount}`);
    // Last event time and recent refusals, as the page's health line.
    expect(view.text).toContain(`last event received ${read.health.lastEventAt!.slice(0, 16)}Z`);
    expect(read.health.recentRefusals.some((r) => r.eventKey === typo)).toBe(true);
    expect(view.text).toContain(`unknown_event_key · event ${typo}`);
    expect(view.text).toContain(`${read.health.refusalsLast24h} event`);
  });

  it("gives a non-member of a public Memex no counts, event keys or refusals (ac-8, ac-11)", async () => {
    tagAc(AC(8));
    tagAc(AC(11));
    await db.update(memexes).set({ visibility: "public" }).where(eq(memexes.id, fx.memexId));
    try {
      const view = await get(fx.outsider.id, { ref: msRef, view: "measures" });
      expect(view.isError, view.text).toBeFalsy();
      expect(view.text).toContain("shown to members of this Memex only");
      for (const secret of [keys.a, keys.b, typo, "people", "events", "refus"]) {
        expect(view.text.replace("refusals are shown", "")).not.toContain(secret);
      }

      // The existing reads: the definition, read-only, with no event key and no number.
      const content = await get(fx.outsider.id, { ref: msRef });
      expect(content.text).toContain("measured: target 10 people in 30 days");
      const acView = await get(fx.outsider.id, { ref: `${msRef}/acs/ac-1` });
      expect(acView.text).toContain("Measure: target 10 people in 30 days (its event and counts are shown to members only)");
      for (const t of [content.text, acView.text]) {
        expect(t).not.toContain(keys.a);
        expect(t).not.toContain(typo);
      }
    } finally {
      await db.update(memexes).set({ visibility: "private" }).where(eq(memexes.id, fx.memexId));
    }
  });

  it("the existing milestone reads show a member the measure's definition with its event key, read-only (ac-1)", async () => {
    tagAc(AC(1));
    const content = await get(fx.member.id, { ref: msRef });
    expect(content.text).toContain(`measured: ${keys.a}, target 10 people in 30 days`);
    const acView = await get(fx.member.id, { ref: `${msRef}/acs/ac-1` });
    expect(acView.text).toContain(`Measure: event ${keys.a} · target 10 people in 30 days · last set`);
    // A definition, not the numbers: those are the measures view's.
    expect(acView.text).not.toMatch(/\d+ people · \d+ events/);
  });

  it("is a view on the existing get tool, not a tool (std-54)", () => {
    const entry = toolManifest.find((t) => t.name === "get")!;
    expect(entry.verbs.measures).toEqual({ homePhase: null, readOnly: true, destructive: false });
    expect(toolManifest.some((t) => t.name === "measures")).toBe(false);
  });
});
