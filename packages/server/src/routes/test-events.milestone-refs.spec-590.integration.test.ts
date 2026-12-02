// spec-590 dec-10 (ac-26) — test-event ingestion refuses a milestone ref.
//
// A milestone AC is business acceptance: people sign it off on the milestone page
// (spec-591), no test proves it. Ingestion used to take any subject_ref inside the key's
// Memex, so a test tagged to `<ns>/<mx>/milestones/ms-N/acs/ac-M` was stored, and the
// Insights AC donut (acVerification rolls up test_event_latest by `<ns>/<mx>/` prefix)
// and the created-vs-verified chart (ac_first_verified) counted it: a milestone AC on the
// AC charts, which ac-26 forbids. The refusal is per event, so a batch keeps its good
// events, and it names the remedy.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { app } from "../app.js";
import { db } from "../db/connection.js";
import { acFirstVerified, memexEmissionKeys, testEventLatest, testEvents } from "../db/schema.js";
import { memexSlugsById } from "../mcp/refs.js";
import { mintEmissionKey, mintEphemeralEmissionKey } from "../services/emission-keys.js";
import { acVerification } from "../services/analytics.js";
import { addMilestoneAc, createMilestone } from "../services/milestones/index.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  seedSpec,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";

import { DRAINED, runIngestWorkerDuringSuite } from "../services/__test__/ingest-worker.js";

const AC_26 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-26";
const REMEDY = /signed off by people/;

// spec-665: accepted events reach the donut once the drain worker applies them.
runIngestWorkerDuringSuite();

let fx: MilestoneFixtureMemex;
let key: string;
let scopedKey: string;
let msRef: string;
let msAcRef: string;
let specAcRef: string;
const refs: string[] = [];

interface BatchBody {
  accepted: number;
  rejected: number;
  results: Array<{ index: number; ok: boolean; error?: string }>;
}

async function post(path: string, bearer: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await app.request(`/api/test-events${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const ev = (ref: string, id: string) => ({ subject_ref: ref, status: "pass", test_identifier: id, duration_ms: 1 });

async function storedFor(ref: string) {
  return {
    events: await db.select({ id: testEvents.id }).from(testEvents).where(eq(testEvents.subjectRef, ref)),
    latest: await db.select().from(testEventLatest).where(eq(testEventLatest.subjectRef, ref)),
    firstVerified: await db.select().from(acFirstVerified).where(eq(acFirstVerified.subjectRef, ref)),
  };
}
const NOTHING = { events: [], latest: [], firstVerified: [] };

beforeAll(async () => {
  fx = await seedMilestoneMemex("s590te");
  const slugs = (await memexSlugsById(fx.memexId))!;
  const base = `${slugs.namespace}/${slugs.memex}`;
  const ctx = { actorUserId: fx.actor.id, channel: "rest_ui" as const };
  const ms = await createMilestone(ctx, fx.memexId, {
    title: "Emission milestone",
    ownerUserId: fx.actor.id,
    tag: { kind: "new", value: "emission-milestone" },
  });
  const ac = await addMilestoneAc(ctx, fx.memexId, ms.handle, "Customers can buy the bundle");
  const spec = await seedSpec(fx.memexId);
  msRef = `${base}/milestones/${ms.handle}`;
  msAcRef = `${msRef}/acs/${ac.handle}`;
  specAcRef = `${base}/specs/${spec.handle}/acs/ac-1`;
  refs.push(msRef, msAcRef, specAcRef);
  key = (await mintEmissionKey(fx.memexId, `s590te-${Date.now()}`, fx.actor.id)).raw;
  scopedKey = (await mintEphemeralEmissionKey(fx.memexId, spec.handle, fx.actor.id)).raw;
});

afterAll(async () => {
  await db.delete(testEvents).where(inArray(testEvents.subjectRef, refs)).catch(() => {});
  await db.delete(testEventLatest).where(inArray(testEventLatest.subjectRef, refs)).catch(() => {});
  await db.delete(acFirstVerified).where(inArray(acFirstVerified.subjectRef, refs)).catch(() => {});
  await db.delete(memexEmissionKeys).where(eq(memexEmissionKeys.memexId, fx.memexId)).catch(() => {});
  await cleanupMilestoneFixtures();
});

describe("spec-590 ac-26: test events refuse milestone refs", () => {
  it("POST /api/test-events refuses a milestone AC ref with an actionable 400 and stores nothing", async () => {
    tagAc(AC_26);
    const before = await acVerification(fx.memexId);
    for (const ref of [msAcRef, msRef]) {
      const res = await post("", key, ev(ref, "t::single"));
      expect(res.status, ref).toBe(400);
      expect(String(res.body.message), ref).toMatch(REMEDY);
      expect(await storedFor(ref), ref).toEqual(NOTHING);
    }
    expect(await acVerification(fx.memexId)).toEqual(before);
  });

  it("the milestones segment is matched whatever its case, since ingestion does not enforce the grammar's case", async () => {
    tagAc(AC_26);
    for (const segment of ["Milestones", "MILESTONES"]) {
      const ref = msAcRef.replace("/milestones/", `/${segment}/`);
      refs.push(ref);
      const res = await post("", key, ev(ref, `t::case-${segment}`));
      expect(res.status, ref).toBe(400);
      expect(String(res.body.message), ref).toMatch(REMEDY);
      expect(await storedFor(ref), ref).toEqual(NOTHING);
    }
  });

  it("POST /batch refuses the milestone events one by one and lands their neighbours", async () => {
    tagAc(AC_26);
    const before = await acVerification(fx.memexId);
    const res = await post("/batch", key, {
      events: [ev(specAcRef, "t::spec"), ev(msAcRef, "t::ms-ac"), ev(msRef, "t::ms")],
    });
    expect(res.status).toBe(200);
    const body = res.body as unknown as BatchBody;
    expect(body.results.map((r) => r.ok)).toEqual([true, false, false]);
    expect(body.results[1]!.error).toMatch(REMEDY);
    expect(body.results[2]!.error).toMatch(REMEDY);
    expect([body.accepted, body.rejected]).toEqual([1, 2]);
    expect(await storedFor(msAcRef)).toEqual(NOTHING);
    expect(await storedFor(msRef)).toEqual(NOTHING);
    // Only the Spec AC's pass reaches the donut.
    await vi.waitFor(async () => {
      const after = await acVerification(fx.memexId);
      expect(after.verified).toBe(before.verified + 1);
      expect(after.failing).toBe(before.failing);
    }, DRAINED);
  });

  it("a Spec-scoped agent key gets the same milestone remedy, not a scope mismatch naming an empty Spec", async () => {
    tagAc(AC_26);
    const res = await post("", scopedKey, ev(msAcRef, "t::scoped"));
    expect(res.status).toBe(400);
    expect(String(res.body.message)).toMatch(REMEDY);
    expect(await storedFor(msAcRef)).toEqual(NOTHING);
  });
});
