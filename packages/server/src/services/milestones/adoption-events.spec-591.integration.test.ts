// spec-591 t-15 — the sign-off adoption outcomes reach usage_events (std-35 Recipe B).
//
// The stage machine (stage.ts, `changeMilestoneStage`) already emits `milestone/signed_off`,
// `milestone/done` and `milestone/reopened` from its mutate(), after the transaction
// commits; the registry whitelists exactly those names, and the back-end sink mirrors
// them. So no capture code exists at the write: the sink is detached and swallows its own
// failures, so a capture can never fail the stage move (std-53).
//
// As in spec-590's file, neither side is written down here: the whitelisted names come
// from the shared registry, the bus names from the real emits, driven through the module's
// public entry point with the real sink subscribed. Each registered sign-off name must be
// produced by a real emit and land as a usage_events row whose props are the ms-N handle
// and stage keys only, never the reopen reason.
//
// No spec-591 AC names the adoption events (s-3 lists them under Architecture), so these
// tests carry no AC tag.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, like, sql } from "drizzle-orm";
import { BACKEND_EVENT_NAMES, MILESTONE_STAGES } from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import { documents, usageEvents } from "../../db/schema.js";
import { bus, type ChangeEvent } from "../bus.js";
import type { RequestCtx } from "../mutate.js";
import { _stopUsageBackendSink, backendEventName, startUsageBackendSink } from "../usage-backend-sink.js";
import { changeMilestoneStage } from "./index.js";
import {
  markDoneThroughStageMachine,
  seedAcceptanceMilestone,
  signOffAcceptanceMilestone,
  type AcceptanceFixture,
} from "./__test__/acceptance-fixtures.js";
import { cleanupMilestoneFixtures, seedMilestoneMemex, type MilestoneFixtureMemex } from "./__test__/fixtures.js";

const SIGN_OFF_OUTCOMES = ["milestone.done", "milestone.reopened", "milestone.signed_off"];
const REOPEN_REASON = "A customer found a gap in the card flow";

let fx: MilestoneFixtureMemex;
let ms: AcceptanceFixture;
const captured: ChangeEvent[] = [];
let unsubscribe: () => void = () => {};

beforeAll(async () => {
  fx = await seedMilestoneMemex("msadopt591");
  const ctx: RequestCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  unsubscribe = bus.subscribe({ memexId: fx.memexId }, (e) => captured.push(e));
  startUsageBackendSink();

  // Every sign-off move once, through the real stage machine: Sign off, Back to In
  // progress (milestone.updated, not whitelisted), Sign off again, Mark done, Reopen.
  ms = await seedAcceptanceMilestone(fx, "adopt591");
  await signOffAcceptanceMilestone(fx, ms);
  await changeMilestoneStage(ctx, fx.memexId, ms.handle, "in_progress", "One more Spec belongs in this");
  await changeMilestoneStage(ctx, fx.memexId, ms.handle, "sign_off");
  await runWithMemexId(fx.memexId, async () => {
    await db
      .update(documents)
      .set({ status: "done", statusChangedAt: new Date() })
      .where(sql`${documents.id} = ${ms.member.id}::uuid`);
  });
  await markDoneThroughStageMachine(fx, ms);
  await changeMilestoneStage(ctx, fx.memexId, ms.handle, "sign_off", REOPEN_REASON);
});

afterAll(async () => {
  unsubscribe();
  _stopUsageBackendSink();
  await cleanupMilestoneFixtures();
});

async function signOffRows(timeoutMs = 3000) {
  const start = Date.now();
  for (;;) {
    const rows = await db
      .select()
      .from(usageEvents)
      .where(and(eq(usageEvents.memexId, fx.memexId), like(usageEvents.name, "milestone.%")));
    const landed = new Set(rows.map((r) => r.name));
    if (SIGN_OFF_OUTCOMES.every((n) => landed.has(n)) || Date.now() - start > timeoutMs) return rows;
    await new Promise((r) => setTimeout(r, 25));
  }
}

const STAGE_KEYS = new Set<string>(MILESTONE_STAGES.map((s) => s.key));

describe("spec-591 sign-off adoption events: back-end names equal the stage machine's emits (std-35)", () => {
  it("registers exactly the milestone outcomes of spec-590, spec-591 and spec-592", () => {
    const registered = BACKEND_EVENT_NAMES.filter((n) => n.startsWith("milestone."));
    expect([...registered].sort()).toEqual([
      "milestone.archived",
      "milestone.created",
      "milestone.done",
      "milestone.paused",
      "milestone.ranked",
      "milestone.reopened",
      "milestone.signed_off",
      "milestone.started",
      "milestone.unpaused",
    ]);
  });

  it("each sign-off name is produced by a real stage-machine emit", () => {
    const emitted = new Set(captured.filter((e) => e.entity === "milestone").map(backendEventName));
    for (const name of SIGN_OFF_OUTCOMES) {
      expect(emitted.has(name), `${name}: no stage move emits it (emitted: ${[...emitted].join(", ")})`).toBe(true);
    }
  });

  it("the back-end sink mirrors each one into usage_events: the handle and the stage keys, nothing else", async () => {
    const rows = await signOffRows();
    const expected: Record<string, { from: string; to: string }> = {
      "milestone.signed_off": { from: "in_progress", to: "sign_off" },
      "milestone.done": { from: "sign_off", to: "done" },
      "milestone.reopened": { from: "done", to: "sign_off" },
    };
    for (const name of SIGN_OFF_OUTCOMES) {
      const named = rows.filter((r) => r.name === name);
      expect(named.length, `${name} never reached usage_events`).toBeGreaterThan(0);
      for (const row of named) {
        expect(row.source).toBe("backend");
        expect(row.actorUserId).toBe(fx.actor.id);
        const props = (row.props ?? {}) as Record<string, unknown>;
        expect(Object.keys(props).sort()).toEqual(["from", "handle", "to"]);
        expect(props.handle).toBe(ms.handle);
        expect(STAGE_KEYS.has(String(props.from)) && STAGE_KEYS.has(String(props.to))).toBe(true);
        expect({ from: props.from, to: props.to }).toEqual(expected[name]);
        expect(JSON.stringify(props)).not.toContain(REOPEN_REASON);
      }
    }
    // Signed off twice (before and after Back to In progress): one row per move.
    expect(rows.filter((r) => r.name === "milestone.signed_off")).toHaveLength(2);
  });

  it("does not mirror Back to In progress, which emits milestone.updated", async () => {
    const back = captured.find(
      (e) => e.entity === "milestone" && (e.payload as { to?: unknown } | undefined)?.to === "in_progress",
    );
    expect(back && backendEventName(back)).toBe("milestone.updated");
    const rows = await signOffRows();
    expect(rows.map((r) => r.name)).not.toContain("milestone.updated");
  });
});
