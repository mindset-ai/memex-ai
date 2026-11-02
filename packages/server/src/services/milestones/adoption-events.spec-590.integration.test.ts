// spec-590 t-11 — the milestone back-end adoption events reach usage_events (std-35).
//
// std-35 cl-9 / cl-26: a whitelist name that is not EXACTLY the bus event's
// `${entity}.${action}` captures nothing, silently. So neither side is written down here:
// the whitelisted names come from the shared registry, and the bus names come from the
// milestone service's own emits, driven through its public entry point with the real
// back-end sink subscribed. Each registered `milestone.*` name must be produced by a real
// emit, and must land as a usage_events row whose props are ids and counts only.
//
// The build-time half (every bus-delivered registry name is a ChangeEntity.ChangeAction)
// lives in usage-backend-sink.ts, so the production build fails on a misspelt name. It
// cannot tell which actions an entity really emits; this file closes that for milestone.*.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, like } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { BACKEND_EVENT_NAMES } from "@memex/shared";
import { db } from "../../db/connection.js";
import { usageEvents } from "../../db/schema.js";
import { bus, type ChangeEvent } from "../bus.js";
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
const AC57 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-57";

// spec-591 t-15: the sign-off outcomes are driven through the stage machine, and pinned,
// by adoption-events.spec-591.integration.test.ts; spec-592 t-3's pause outcomes by
// adoption-events.spec-592.integration.test.ts. This file drives spec-590's writes only,
// so it leaves those out and stays exact about the rest.
const LATER_SPEC_OUTCOMES = new Set([
  "milestone.signed_off",
  "milestone.done",
  "milestone.reopened",
  "milestone.paused",
  "milestone.unpaused",
]);

// The milestone back-end names, read from the registry (never restated here).
const REGISTERED_MILESTONE_OUTCOMES = BACKEND_EVENT_NAMES.filter(
  (n) => n.startsWith("milestone.") && !LATER_SPEC_OUTCOMES.has(n),
);

const TITLE = "Adoption events fixture";

let fx: MilestoneFixtureMemex;
let ctx: RequestCtx;
// ms-1 binds a tag one Spec already carries; ms-2 binds a new tag no Spec carries.
let first: { handle: string };
let second: { handle: string };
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
  first = await createMilestone(ctx, fx.memexId, {
    title: TITLE,
    ownerUserId: fx.actor.id,
    targetDate: "2026-12-01",
    tag: { kind: "existing", tagId },
  });
  await startMilestone(ctx, fx.memexId, first.handle);
  second = await createMilestone(ctx, fx.memexId, {
    title: `${TITLE} two`,
    ownerUserId: fx.actor.id,
    tag: { kind: "new", value: "adoption-second" },
  });
  await rankMilestone(ctx, fx.memexId, second.handle, { top: true });
  // Not an adoption event: emitted on the bus, never whitelisted.
  await updateMilestone(ctx, fx.memexId, second.handle, { title: `${TITLE} renamed` });
  await archiveMilestone(ctx, fx.memexId, first.handle, "Archived in a test");
});

afterAll(async () => {
  unsubscribe();
  _stopUsageBackendSink();
  await cleanupMilestoneFixtures();
});

type UsageRow = typeof usageEvents.$inferSelect;

const createdHandle = (r: UsageRow) => ((r.props ?? {}) as Record<string, unknown>).handle;

// The sink writes detached, so poll until every registered name has landed AND each
// milestone created here has its own milestone.created row: one created row alone would
// satisfy a name-only check while the other milestone's write is still in flight.
async function milestoneRows(timeoutMs = 3000): Promise<UsageRow[]> {
  const start = Date.now();
  for (;;) {
    const rows = await db
      .select()
      .from(usageEvents)
      .where(and(eq(usageEvents.memexId, fx.memexId), like(usageEvents.name, "milestone.%")));
    const landed = new Set(rows.map((r) => r.name));
    const createdFor = new Set(rows.filter((r) => r.name === "milestone.created").map(createdHandle));
    const all =
      REGISTERED_MILESTONE_OUTCOMES.every((n) => landed.has(n)) &&
      [first.handle, second.handle].every((h) => createdFor.has(h));
    if (all || Date.now() - start > timeoutMs) return rows;
    await new Promise((r) => setTimeout(r, 25));
  }
}

/**
 * The milestone.created props for ONE milestone, picked by its handle (std-37: filter by
 * the test's own ids). Two milestones are created above, and the rows come back in no
 * guaranteed order, so "the first milestone.created row" may be either of them (t-38).
 */
function createdRowFor(rows: readonly UsageRow[], handle: string): Record<string, unknown> {
  const row = rows.find((r) => r.name === "milestone.created" && createdHandle(r) === handle);
  expect(row, `milestone.created for ${handle} never reached usage_events`).toBeDefined();
  return (row!.props ?? {}) as Record<string, unknown>;
}

// An id (a UUID or an `ms-N` handle) or a count: what std-35 cl-5 lets a prop carry.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isIdOrCount = (v: unknown) =>
  (typeof v === "number" && Number.isInteger(v)) || (typeof v === "string" && (UUID_RE.test(v) || /^ms-\d+$/.test(v)));

describe("spec-590 milestone adoption events: back-end names equal the bus emits (std-35)", () => {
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
    tagAc(AC57);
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
    // Each milestone's own count: ms-1 joined the one Spec carrying its tag, ms-2 none.
    expect(createdRowFor(rows, first.handle).joinedSpecCount).toBe(1);
    expect(createdRowFor(rows, second.handle).joinedSpecCount).toBe(0);
  });

  // spec-590 t-38 (issue-9): two milestones are created here, so two milestone.created rows
  // land, and a read with no ORDER BY may return them in either order (CI saw ms-2's first).
  // So the lookup is checked against both orders of the same rows, without relying on any
  // query plan or page layout: a lookup that takes the first milestone.created row reads
  // ms-2's 0 for ms-1 in one of the two, the "expected +0 to be 1" CI saw.
  it("reads each milestone's own milestone.created count, whatever order usage_events returns rows in", async () => {
    tagAc(AC57);
    tagAc(AC40);
    const rows = await milestoneRows();
    for (const ordered of [rows, [...rows].reverse()]) {
      expect(createdRowFor(ordered, first.handle).joinedSpecCount).toBe(1);
      expect(createdRowFor(ordered, second.handle).joinedSpecCount).toBe(0);
    }
  });

  it("does not mirror a milestone action that is not on the whitelist (milestone.updated)", async () => {
    tagAc(AC40);
    const emitted = captured.filter((e) => e.entity === "milestone").map(backendEventName);
    expect(emitted).toContain("milestone.updated");
    const rows = await milestoneRows();
    expect(rows.map((r) => r.name)).not.toContain("milestone.updated");
  });
});
