// spec-525 t-4 / spec-665 t-3 — the admission gate, mounted on the real request path.
//
// The real `app`, the real middleware chain, a real database: the mock-DB route suite
// mounts the router on a bare Hono app, so a middleware registered in `app.ts` is not in
// it at all. The pending-depth lookup is the gate's injected seam, stubbed per Memex here
// so the test does not depend on the accept-and-queue schema (`summary_pending`).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { app } from "../app.js";
import { users, memexes, memexEmissionKeys, testEvents } from "../db/schema.js";
import { createOrgWithMemexAndOwner } from "../services/__test__/seed-org.js";
import { mintEmissionKey } from "../services/emission-keys.js";
import {
  __setEmissionGateForTest,
  EMISSION_GATE_HEADER,
} from "../middleware/emission-admission.js";
import { EmissionGate } from "../services/admission/emission-gate.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-525/acs";
const AC_STILL_201 = `${SPEC}/ac-16`; // an admitted request still WRITES before it responds
const AC_MODE_MARKER = `${SPEC}/ac-20`; // the gate names its effective mode on every response
const AC_BACKLOG_MARK = "mindset-prod/memex-building-itself/specs/spec-665/acs/ac-15";

const createdUserIds: string[] = [];
const createdMemexIds: string[] = [];
const createdAcUids: string[] = [];

let acUid: string;
let emissionKey: string;
let memexId: string;
// A second Memex, to prove a refusal is scoped to the Memex over the mark.
let otherAcUid: string;
let otherEmissionKey: string;

beforeAll(async () => {
  const [u] = await db
    .insert(users)
    .values({
      email: `emit-gate-${crypto.randomUUID()}@example.com`,
      emailVerifiedAt: new Date(),
    } as typeof users.$inferInsert)
    .returning();
  createdUserIds.push(u.id);

  // [per std-37] cl-1: per-call unique slug so parallel workers cannot collide.
  const seeded = await createOrgWithMemexAndOwner({
    slug: `spec525-gate-${crypto.randomUUID().slice(0, 8)}`,
    ownerUserId: u.id,
  });
  createdMemexIds.push(seeded.memex.id);
  acUid = `${seeded.namespace.slug}/${seeded.memex.slug}/specs/spec-1/acs/ac-1`;
  createdAcUids.push(acUid);

  const minted = await mintEmissionKey(seeded.memex.id, "spec525-gate", u.id);
  emissionKey = minted.raw;
  memexId = seeded.memex.id;

  const other = await createOrgWithMemexAndOwner({
    slug: `spec665-gate-${crypto.randomUUID().slice(0, 8)}`,
    ownerUserId: u.id,
  });
  createdMemexIds.push(other.memex.id);
  otherAcUid = `${other.namespace.slug}/${other.memex.slug}/specs/spec-1/acs/ac-1`;
  createdAcUids.push(otherAcUid);
  otherEmissionKey = (await mintEmissionKey(other.memex.id, "spec665-gate", u.id)).raw;
});

afterAll(async () => {
  __setEmissionGateForTest(null);
  if (createdAcUids.length) {
    await db
      .delete(testEvents)
      .where(inArray(testEvents.subjectRef, createdAcUids))
      .catch(() => {});
  }
  if (createdMemexIds.length) {
    await db
      .delete(memexEmissionKeys)
      .where(inArray(memexEmissionKeys.memexId, createdMemexIds))
      .catch(() => {});
    await db
      .delete(memexes)
      .where(inArray(memexes.id, createdMemexIds))
      .catch(() => {});
  }
  for (const id of createdUserIds) {
    await db.delete(users).where(eq(users.id, id)).catch(() => {});
  }
});

const body = (over: Record<string, unknown> = {}) => ({
  ac_uid: acUid,
  status: "pass",
  test_identifier: `gate-${crypto.randomUUID()}`,
  duration_ms: 1,
  ...over,
});

const post = (path: string, payload: unknown, token?: string) =>
  app.request(path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(payload),
  });

/** A gate whose pending-depth lookup reports `depth` for the first Memex and 0 otherwise. */
function gateWith(mode: "shadow" | "enforcing", depth: number): EmissionGate {
  return new EmissionGate({
    mode,
    mark: 100,
    cacheMs: 0,
    depthOf: async (id) => (id === memexId ? depth : 0),
  });
}

describe("spec-665 ac-15: a Memex over its backlog mark is refused; other Memexes are not", () => {
  it("enforcing: POST / and POST /batch for the Memex over the mark get 429, and nothing is written", async () => {
    tagAc(AC_BACKLOG_MARK);
    __setEmissionGateForTest(gateWith("enforcing", 101));
    try {
      const before = await db.select().from(testEvents).where(eq(testEvents.subjectRef, acUid));
      const single = await post("/api/test-events", body(), emissionKey);
      expect(single.status).toBe(429);
      const batch = await post("/api/test-events/batch", { events: [body(), body()] }, emissionKey);
      expect(batch.status).toBe(429);
      const after = await db.select().from(testEvents).where(eq(testEvents.subjectRef, acUid));
      expect(after.length).toBe(before.length);
    } finally {
      __setEmissionGateForTest(null);
    }
  });

  it("enforcing: a different Memex is accepted at the same moment", async () => {
    tagAc(AC_BACKLOG_MARK);
    __setEmissionGateForTest(gateWith("enforcing", 101));
    try {
      const single = await post("/api/test-events", body({ ac_uid: otherAcUid }), otherEmissionKey);
      expect(single.status).toBe(201);
      const batch = await post(
        "/api/test-events/batch",
        { events: [body({ ac_uid: otherAcUid })] },
        otherEmissionKey,
      );
      expect(batch.status).toBe(200);
      expect(((await batch.json()) as { accepted: number }).accepted).toBe(1);
    } finally {
      __setEmissionGateForTest(null);
    }
  });

  it("shadow: the Memex over the mark is accepted, and the would-shed is logged", async () => {
    tagAc(AC_BACKLOG_MARK);
    const gate = gateWith("shadow", 5_000);
    __setEmissionGateForTest(gate);
    try {
      const res = await post("/api/test-events", body(), emissionKey);
      expect(res.status).toBe(201);
      expect(gate.wouldShed.requests).toBe(1);
      expect(gate.wouldShed.eventsByCause.backlog_mark).toBe(1);
    } finally {
      __setEmissionGateForTest(null);
    }
  });

  it("an unauthenticated request is a 401, never a backlog refusal — the gate needs a verified Memex", async () => {
    tagAc(AC_BACKLOG_MARK);
    __setEmissionGateForTest(gateWith("enforcing", 101));
    try {
      const res = await post("/api/test-events", body(), "mxk_not_a_real_key");
      expect(res.status).toBe(401);
      expect(res.headers.get(EMISSION_GATE_HEADER)).toBe("enforcing");
    } finally {
      __setEmissionGateForTest(null);
    }
  });
});

describe("spec-525 ac-16: an admitted request still WRITES before it responds", () => {
  it("201 still means persisted — the row id in the response is readable from the database", async () => {
    tagAc(AC_STILL_201);
    __setEmissionGateForTest(gateWith("shadow", 0));
    try {
      const res = await post("/api/test-events", body(), emissionKey);
      expect(res.status).toBe(201);
      const json = (await res.json()) as { id?: string };
      expect(json.id).toBeTruthy();
      const [row] = await db
        .select()
        .from(testEvents)
        .where(eq(testEvents.id, json.id as string));
      expect(row).toBeDefined();
      expect(row.subjectRef).toBe(acUid);
    } finally {
      __setEmissionGateForTest(null);
    }
  });
});

// spec-525 t-9 / dec-5 / ac-20 — the marker header, which is the smoke suite's only
// evidence that the gate is mounted AND in the mode the environment intended.
//
// Both failures it guards are invisible from outside without it: a middleware that
// never registered behaves exactly as before (no error, no log, no protection), and a
// shadow gate returns 200 to everything just as an enforcing one does until it is under
// load. This is the same class of defect flat-api-mounts.ts exists for.
describe("spec-525 ac-20: the gate names its effective mode on every response", () => {
  it("an ADMITTED response carries the marker — the case a healthy deployment's smoke reaches", async () => {
    tagAc(AC_MODE_MARKER);
    __setEmissionGateForTest(gateWith("shadow", 0));
    try {
      const res = await post("/api/test-events", body(), emissionKey);
      expect(res.status).toBe(201);
      // Presence IS the proof the middleware ran: nothing else in the stack emits it.
      expect(res.headers.get(EMISSION_GATE_HEADER)).toBe("shadow");
    } finally {
      __setEmissionGateForTest(null);
    }
  });

  it("a REFUSED response carries it too, so an operator can see WHY they were refused", async () => {
    tagAc(AC_MODE_MARKER);
    __setEmissionGateForTest(gateWith("enforcing", 101)); // enforcing, over the mark
    try {
      const res = await post("/api/test-events", body(), emissionKey);
      expect(res.status).toBe(429);
      expect(res.headers.get(EMISSION_GATE_HEADER)).toBe("enforcing");
    } finally {
      __setEmissionGateForTest(null);
    }
  });

  it("the marker follows the MODE, not the outcome — this is what makes the smoke assertion meaningful", async () => {
    tagAc(AC_MODE_MARKER);
    // The sharper failure t-9 guards is a wiring mistake that ships the wrong mode. If
    // the header reported the outcome (admitted/refused) instead of the mode, a shadow
    // gate and an enforcing-but-unloaded gate would look identical — exactly the
    // ambiguity this criterion removes.
    __setEmissionGateForTest(gateWith("enforcing", 0));
    try {
      const res = await post("/api/test-events", body(), emissionKey);
      expect(res.status).toBe(201); // admitted — under the mark
      expect(res.headers.get(EMISSION_GATE_HEADER)).toBe("enforcing"); // …and says so
    } finally {
      __setEmissionGateForTest(null);
    }
  });

  it("carries the mode and NOTHING else — no credential, no hash, no counts", async () => {
    tagAc(AC_MODE_MARKER);
    __setEmissionGateForTest(gateWith("shadow", 0));
    try {
      const res = await post("/api/test-events", body(), emissionKey);
      expect(res.headers.get(EMISSION_GATE_HEADER)).toMatch(/^(shadow|enforcing)$/);
      expect(res.headers.get(EMISSION_GATE_HEADER)).not.toContain(emissionKey);
    } finally {
      __setEmissionGateForTest(null);
    }
  });
});
