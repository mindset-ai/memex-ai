// spec-590 t-11 — the milestone back-end adoption events reach usage_events (std-35).
//
// std-35 cl-9 / cl-26: a whitelist name that is not EXACTLY the bus event's
// `${entity}.${action}` captures nothing, silently. So neither side is written down here:
// the whitelisted names come from the shared registry, and the bus names come from the
// milestone service's own emits, driven through its public entry point with the real
// back-end sink subscribed. Each registered `milestone.*` name must be produced by a real
// emit, and must land as a usage_events row whose props are ids and counts only.
//
// The compile-time half: every bus-delivered back-end registry name must be a
// `${ChangeEntity}.${ChangeAction}` string, or server tsc fails on this file.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, like } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { BACKEND_EVENT_NAMES, USAGE_EVENT_REGISTRY } from "@memex/shared";
import { db } from "../../db/connection.js";
import { usageEvents } from "../../db/schema.js";
import { bus, type ChangeAction, type ChangeEntity, type ChangeEvent } from "../bus.js";
import type { RequestCtx } from "../mutate.js";
import { _stopUsageBackendSink, backendEventName, startUsageBackendSink } from "../usage-backend-sink.js";
import { archiveMilestone, createMilestone, rankMilestone, startMilestone, updateMilestone } from "./index.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  seedTag,
  type MilestoneFixtureMemex,
} from "./__test__/fixtures.js";

const AC40 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-40";

// ── Compile-time: registry back-end names are bus entity.action strings ─────────────
type BusEventName = `${ChangeEntity}.${ChangeAction}`;
type RegistryEntry = (typeof USAGE_EVENT_REGISTRY)[number];
type BusDeliveredBackendName = Exclude<Extract<RegistryEntry, { source: "backend" }>, { delivery: "direct" }>["name"];
// Fails `tsc` if a back-end registry name is not `${ChangeEntity}.${ChangeAction}`. The
// `[never]` guard stops the check passing vacuously if the extraction ever matches nothing.
type AllBusNames<N> = [N] extends [never] ? false : [N] extends [BusEventName] ? true : false;
const everyBackendNameIsABusName: AllBusNames<BusDeliveredBackendName> = true;

// The milestone back-end names, read from the registry (never restated here).
const REGISTERED_MILESTONE_OUTCOMES = BACKEND_EVENT_NAMES.filter((n) => n.startsWith("milestone."));

const TITLE = "Adoption events fixture";

let fx: MilestoneFixtureMemex;
let ctx: RequestCtx;
const captured: ChangeEvent[] = [];
let unsubscribe: () => void = () => {};

beforeAll(async () => {
  fx = await seedMilestoneMemex("msadopt");
  ctx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  unsubscribe = bus.subscribe({ memexId: fx.memexId }, (e) => captured.push(e));
  startUsageBackendSink();

  // Drive every milestone outcome once, through the service's public interface.
  const tagId = await seedTag(fx.memexId, "adoption-first");
  const spec = await seedSpec(fx.memexId);
  await linkTag(fx.memexId, tagId, [spec.id]);
  const first = await createMilestone(ctx, fx.memexId, {
    title: TITLE,
    ownerUserId: fx.actor.id,
    targetDate: "2026-12-01",
    tag: { kind: "existing", tagId },
  });
  await startMilestone(ctx, fx.memexId, first.handle);
  const second = await createMilestone(ctx, fx.memexId, {
    title: `${TITLE} two`,
    ownerUserId: fx.actor.id,
    tag: { kind: "new", value: "adoption-second" },
  });
  await rankMilestone(ctx, fx.memexId, second.handle, { top: true });
  // Not an adoption event: emitted on the bus, never whitelisted.
  await updateMilestone(ctx, fx.memexId, second.handle, { title: `${TITLE} renamed` });
  await archiveMilestone(ctx, fx.memexId, first.handle);
});

afterAll(async () => {
  unsubscribe();
  _stopUsageBackendSink();
  await cleanupMilestoneFixtures();
});

async function milestoneRows(timeoutMs = 3000) {
  const start = Date.now();
  for (;;) {
    const rows = await db
      .select()
      .from(usageEvents)
      .where(and(eq(usageEvents.memexId, fx.memexId), like(usageEvents.name, "milestone.%")));
    const landed = new Set(rows.map((r) => r.name));
    const all = REGISTERED_MILESTONE_OUTCOMES.every((n) => landed.has(n));
    if (all || Date.now() - start > timeoutMs) return rows;
    await new Promise((r) => setTimeout(r, 25));
  }
}

// An id (a UUID or an `ms-N` handle) or a count: what std-35 cl-5 lets a prop carry.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isIdOrCount = (v: unknown) =>
  (typeof v === "number" && Number.isInteger(v)) || (typeof v === "string" && (UUID_RE.test(v) || /^ms-\d+$/.test(v)));

describe("spec-590 milestone adoption events: back-end names equal the bus emits (std-35)", () => {
  it("every bus-delivered back-end registry name is a ChangeEntity.ChangeAction (compile-time)", () => {
    tagAc(AC40);
    expect(everyBackendNameIsABusName).toBe(true);
  });

  it("registers exactly the four milestone outcomes the Spec names", () => {
    tagAc(AC40);
    expect([...REGISTERED_MILESTONE_OUTCOMES].sort()).toEqual(
      ["milestone.archived", "milestone.created", "milestone.ranked", "milestone.started"],
    );
  });

  it("each registered milestone name is produced by a real milestone service emit", () => {
    tagAc(AC40);
    const emitted = new Set(captured.filter((e) => e.entity === "milestone").map(backendEventName));
    for (const name of REGISTERED_MILESTONE_OUTCOMES) {
      expect(emitted.has(name), `${name}: no milestone service write emits it (emitted: ${[...emitted].join(", ")})`).toBe(
        true,
      );
    }
  });

  it("the back-end sink mirrors each one into usage_events, with ids and counts only", async () => {
    tagAc(AC40);
    const rows = await milestoneRows();
    for (const name of REGISTERED_MILESTONE_OUTCOMES) {
      const row = rows.find((r) => r.name === name);
      expect(row, `${name} never reached usage_events`).toBeDefined();
      expect(row!.source).toBe("backend");
      expect(row!.actorUserId).toBe(fx.actor.id);
      const props = (row!.props ?? {}) as Record<string, unknown>;
      for (const [key, value] of Object.entries(props)) {
        expect(isIdOrCount(value), `${name} props.${key} = ${JSON.stringify(value)} is not an id or a count`).toBe(true);
      }
      expect(JSON.stringify(props)).not.toContain(TITLE);
    }
    const created = rows.find((r) => r.name === "milestone.created");
    expect((created!.props as Record<string, unknown>).joinedSpecCount).toBe(1);
  });

  it("does not mirror a milestone action that is not on the whitelist (milestone.updated)", async () => {
    tagAc(AC40);
    const emitted = captured.filter((e) => e.entity === "milestone").map(backendEventName);
    expect(emitted).toContain("milestone.updated");
    const rows = await milestoneRows();
    expect(rows.map((r) => r.name)).not.toContain("milestone.updated");
  });
});
