// spec-592 t-3 — the milestone pause outcomes reach usage_events (std-35 Recipe B).
//
// The pause service (pause.ts) emits `milestone/paused` and `milestone/unpaused` from its
// mutate(), after the transaction commits; the registry whitelists exactly those names, and
// the back-end sink mirrors them. No capture code exists at the write: the sink is detached
// and swallows its own failures, so a capture can never fail the act (std-53).
//
// Driven through the module's public entry point with the real sink subscribed. Each name
// must be produced by a real emit and land as a usage_events row whose only prop is the
// count of Specs paused with it: never the milestone's handle, never the reason.
//
// No spec-592 AC names the adoption events, so these tests carry no AC tag.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, like } from "drizzle-orm";
import { db } from "../../db/connection.js";
import { usageEvents } from "../../db/schema.js";
import { bus, type ChangeEvent } from "../bus.js";
import type { PauseCtx } from "../spec-pause.js";
import { _stopUsageBackendSink, backendEventName, startUsageBackendSink } from "../usage-backend-sink.js";
import { createMilestone, pauseMilestone, startMilestone, unpauseMilestone } from "./index.js";
import { cleanupMilestoneFixtures, linkTag, seedMilestoneMemex, seedSpec, type MilestoneFixtureMemex } from "./__test__/fixtures.js";

const OUTCOMES = ["milestone.paused", "milestone.unpaused"];
const PAUSE_REASON = "Holding for the security review";
const UNPAUSE_REASON = "The security review passed";

let fx: MilestoneFixtureMemex;
let handle: string;
const captured: ChangeEvent[] = [];
let unsubscribe: () => void = () => {};

beforeAll(async () => {
  fx = await seedMilestoneMemex("msadopt592");
  const ctx: PauseCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  unsubscribe = bus.subscribe({ memexId: fx.memexId }, (e) => captured.push(e));
  startUsageBackendSink();

  const ms = await createMilestone(ctx, fx.memexId, {
    title: "Pause adoption",
    ownerUserId: fx.actor.id,
    targetDate: "2027-02-01",
    tag: { kind: "new", value: `pause-adopt-${Date.now().toString(36)}` },
  });
  const specs = [await seedSpec(fx.memexId), await seedSpec(fx.memexId)];
  await linkTag(fx.memexId, ms.tag.id, specs.map((s) => s.id));
  await startMilestone(ctx, fx.memexId, ms.handle);
  handle = ms.handle;
  await pauseMilestone(fx.memexId, ms.handle, { reason: PAUSE_REASON, specs: specs.map((s) => s.handle) }, ctx);
  await unpauseMilestone(fx.memexId, ms.handle, { reason: UNPAUSE_REASON, specs: [specs[0]!.handle] }, ctx);
  // An unpause of a milestone not paused emits nothing, so it records nothing.
  await unpauseMilestone(fx.memexId, ms.handle, { reason: "Nothing to end" }, ctx);
});

afterAll(async () => {
  unsubscribe();
  _stopUsageBackendSink();
  await cleanupMilestoneFixtures();
});

async function pauseRows(timeoutMs = 3000) {
  const start = Date.now();
  for (;;) {
    const rows = await db
      .select()
      .from(usageEvents)
      .where(and(eq(usageEvents.memexId, fx.memexId), like(usageEvents.name, "milestone.%paused")));
    const landed = new Set(rows.map((r) => r.name));
    if (OUTCOMES.every((n) => landed.has(n)) || Date.now() - start > timeoutMs) return rows;
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe("spec-592 pause adoption events: back-end names equal the pause service's emits (std-35)", () => {
  it("each name is produced by a real emit", () => {
    const emitted = new Set(captured.filter((e) => e.entity === "milestone").map(backendEventName));
    for (const name of OUTCOMES) expect(emitted.has(name), `${name}: emitted ${[...emitted].join(", ")}`).toBe(true);
  });

  it("the sink mirrors each act once into usage_events, with the Spec count and nothing else", async () => {
    const rows = await pauseRows();
    expect(rows.map((r) => r.name).sort()).toEqual(OUTCOMES);
    const byName = new Map(rows.map((r) => [r.name, r]));
    expect(byName.get("milestone.paused")?.props).toEqual({ specCount: 2 });
    expect(byName.get("milestone.unpaused")?.props).toEqual({ specCount: 1 });
    for (const row of rows) {
      expect(row.source).toBe("backend");
      expect(row.actorUserId).toBe(fx.actor.id);
      const text = JSON.stringify(row.props);
      expect(text).not.toContain(handle);
      expect(text).not.toContain(PAUSE_REASON);
      expect(text).not.toContain(UNPAUSE_REASON);
    }
  });
});
