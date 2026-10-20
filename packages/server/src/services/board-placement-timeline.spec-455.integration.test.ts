// spec-455 t-4 — "bus yes, feed no", end to end.
//
// The real placeSpecs runs with the real activity sink subscribed to the bus. The
// placement must reach the bus (the live board follows it) yet leave no
// activity_log row, so Pulse history, the hourly count and the agent's ACTIVITY
// footer (all of which read activity_log) never show it. A plain document event
// emitted afterwards is the control: it proves the sink was live and writing.

import { describe, it, expect, afterAll } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { activityLog, documents, memexes, users } from "../db/schema.js";
import { makeTestMemex } from "./test-helpers.js";
import { upsertUserByEmail } from "./users.js";
import { bus, type ChangeEvent } from "./bus.js";
import { placeSpecs } from "./board-placement.js";
import { persistEvent, startActivityLogSink, _stopActivityLogSink } from "./activity-log.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-455/acs/ac-${n}`;

const memexIds: string[] = [];
const userIds: string[] = [];

afterAll(async () => {
  _stopActivityLogSink();
  if (memexIds.length > 0) {
    await db.delete(activityLog).where(inArray(activityLog.memexId, memexIds)).catch(() => {});
    await db.delete(documents).where(inArray(documents.memexId, memexIds)).catch(() => {});
    await db.delete(memexes).where(inArray(memexes.id, memexIds)).catch(() => {});
  }
  if (userIds.length > 0) {
    await db.delete(users).where(inArray(users.id, userIds)).catch(() => {});
  }
});

async function activityEntities(memexId: string): Promise<string[]> {
  const rows = await db
    .select({ entity: activityLog.entity })
    .from(activityLog)
    .where(eq(activityLog.memexId, memexId));
  return rows.map((r) => r.entity);
}

/** Poll until the control row lands; the sink persists on a detached promise. */
async function waitForEntity(memexId: string, entity: string, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if ((await activityEntities(memexId)).includes(entity)) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  // Without the control row, "no placement row" would prove nothing: the sink
  // may simply not have been writing. Fail loudly instead of passing vacuously.
  throw new Error(
    `waitForEntity: no '${entity}' activity_log row for memex ${memexId} after ${timeoutMs}ms; ` +
      "the activity sink did not persist the control event, so the placement cannot be judged",
  );
}

describe("spec-455 ac-19 / ac-9: a placement never reaches the activity timeline", () => {
  it("placeSpecs emits on the bus but writes no activity_log row", async () => {
    tagAc(AC(19));
    tagAc(AC(9));
    const memexId = await makeTestMemex("s455tl");
    memexIds.push(memexId);
    const tail = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const user = await upsertUserByEmail(`s455-timeline-${tail}@example.com`);
    userIds.push(user.id);
    await db.insert(documents).values(
      ["spec-1", "spec-2", "spec-3"].map((handle, i) => ({
        memexId,
        handle,
        title: `timeline fixture ${handle}`,
        docType: "spec",
        boardKey: `V00${i + 1}V`,
      })),
    );

    const seen: ChangeEvent[] = [];
    const unsubscribe = bus.subscribe({ memexId }, (e) => seen.push(e));
    startActivityLogSink();
    try {
      await placeSpecs({ actorUserId: user.id, channel: "rest_ui" }, memexId, ["spec-3"], {
        top: true,
      });
      bus.emit({ memexId, entity: "document", action: "updated", channel: "rest_ui", actorUserId: user.id });
      await waitForEntity(memexId, "document");
    } finally {
      unsubscribe();
      _stopActivityLogSink();
    }

    // Bus yes: the live board hears the placement.
    const placement = seen.find((e) => e.entity === "spec_placement");
    expect(placement, "placeSpecs must emit a spec_placement event").toBeDefined();
    // Feed no: the sink wrote the control row and nothing for the placement.
    expect(await activityEntities(memexId)).toEqual(["document"]);
    // And deterministically, the sink's persist step refuses that exact event.
    expect(await persistEvent(placement as ChangeEvent)).toBeNull();
    expect(await activityEntities(memexId)).toEqual(["document"]);
  });
});
