// spec-632: the "first verified criterion" rung is earned by an acceptance criterion. A Standard
// clause reports through the same ingestion route and must not claim it.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { and, eq } from "drizzle-orm";
import { db } from "../db/connection.js";
import { memexes, usageEvents, users } from "../db/schema.js";
import { mintEmissionKey } from "../services/emission-keys.js";
import { makeTestMemexWithDevAdmin } from "../services/test-helpers.js";
import { tagAc } from "@memex-ai-ac/vitest";
import { testEventsRouter } from "./test-events.js";
import { drainAllPending } from "../services/test-event-drain.js";

const app = new Hono();
app.route("/api/test-events", testEventsRouter);

let memexId: string;
let slug: string;
let ownerId: string;
let key: string;

const post = (subjectRef: string) =>
  app.request("/api/test-events", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ subject_ref: subjectRef, test_id: "journey::rung", status: "pass" }),
  });

const rungEvents = () =>
  db
    .select()
    .from(usageEvents)
    .where(and(eq(usageEvents.actorUserId, ownerId), eq(usageEvents.name, "activation.first_ac_verified")));

beforeAll(async () => {
  const made = await makeTestMemexWithDevAdmin("s632-rung");
  memexId = made.memexId;
  slug = made.slug;
  const [owner] = await db
    .insert(users)
    .values({
      email: `s632-rung-${crypto.randomUUID()}@example.com`,
      emailVerifiedAt: new Date(),
    } as typeof users.$inferInsert)
    .returning();
  ownerId = owner.id;
  key = (await mintEmissionKey(memexId, "s632-rung", ownerId)).raw;
});

afterAll(async () => {
  await db.delete(memexes).where(eq(memexes.id, memexId)).catch(() => {});
  await db.delete(users).where(eq(users.id, ownerId)).catch(() => {});
});

describe("activation.first_ac_verified from ingestion", () => {
  it("ignores a Standard clause and fires for the first acceptance criterion", async () => {
    // spec-665 ac-13: the rung now fires from the drain worker; the route only queues.
    tagAc("mindset-prod/memex-building-itself/specs/spec-665/acs/ac-13");
    expect((await post(`${slug}/main/standards/std-1/clauses/cl-1`)).status).toBeLessThan(300);
    await drainAllPending();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(await rungEvents()).toHaveLength(0);

    expect((await post(`${slug}/main/specs/spec-1/acs/ac-1`)).status).toBeLessThan(300);
    await drainAllPending();
    await vi.waitFor(async () => expect(await rungEvents()).toHaveLength(1), { timeout: 4000 });
  });
});
