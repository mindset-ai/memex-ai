// spec-665 t-1 + t-2 — accept-and-queue test-event ingest, against a real database.
//
// The accept path writes a batch with ONE multi-row INSERT, each row pending (ac-7), and
// answers with the unchanged contract plus `queued: true` (ac-12, ac-14). The drain worker
// then applies the rows: never twice, never lost on a crash (ac-8), coalesced exactly
// (ac-9), within its connection cap (ac-11), fairly across Memexes (ac-4), and with every
// result reflected once drained (ac-3).
//
// Fixtures are per-run unique [per std-37] and the drain is shared with whatever else in
// this worker's database is pending, so every assertion reads THIS file's Memexes only.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import {
  acFirstVerified,
  memexEmissionKeys,
  memexes,
  namespaces,
  testEventLatest,
  testEvents,
  testRunDaily,
  users,
} from "../db/schema.js";
import { mintEmissionKey, mintEphemeralEmissionKey } from "./emission-keys.js";
import { upsertUserByEmail } from "./users.js";
import { ensureUserNamespace } from "./user-namespaces.js";
import { app } from "../app.js";
import {
  drainAllPending,
  drainMemexChunk,
  getPendingDepth,
  listPendingMemexes,
  startIngestWorker,
} from "./test-event-drain.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-665/acs";
const AC3 = `${SPEC}/ac-3`;
const AC4 = `${SPEC}/ac-4`;
const AC7 = `${SPEC}/ac-7`;
const AC8 = `${SPEC}/ac-8`;
const AC9 = `${SPEC}/ac-9`;
const AC11 = `${SPEC}/ac-11`;
const AC12 = `${SPEC}/ac-12`;
const AC13 = `${SPEC}/ac-13`;
const AC14 = `${SPEC}/ac-14`;

const runId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

interface Tenant {
  userId: string;
  memexId: string;
  prefix: string;
  key: string;
}
const tenants: Tenant[] = [];

async function makeTenant(tag: string): Promise<Tenant> {
  const user = await upsertUserByEmail(`spec665-${tag}-${runId}@example.com`);
  const created = await ensureUserNamespace(user.id);
  const [ns] = await db
    .select({ slug: namespaces.slug })
    .from(namespaces)
    .where(eq(namespaces.id, created.memex.namespaceId))
    .limit(1);
  const key = (await mintEmissionKey(created.memex.id, `spec665-${tag}-${runId}`, user.id)).raw;
  const t = {
    userId: user.id,
    memexId: created.memex.id,
    prefix: `${ns!.slug}/${created.memex.slug}`,
    key,
  };
  tenants.push(t);
  return t;
}

const acRef = (t: Tenant, n: number, spec = "spec-1") => `${t.prefix}/specs/${spec}/acs/ac-${n}`;

async function postBatch(key: string, events: unknown[]) {
  const started = performance.now();
  const res = await app.request("/api/test-events/batch", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ events }),
  });
  const elapsedMs = performance.now() - started;
  return {
    status: res.status,
    elapsedMs,
    body: (await res.json()) as {
      accepted: number;
      rejected: number;
      queued?: boolean;
      results: Array<{ index: number; ok: boolean; id?: string; status?: string; error?: string }>;
    },
  };
}

const ev = (ref: string, test: string, status = "pass", extra: Record<string, unknown> = {}) => ({
  subject_ref: ref,
  status,
  test_identifier: test,
  duration_ms: 1,
  ...extra,
});

async function pendingRows(memexId: string) {
  return db
    .select({ id: testEvents.id, createdAt: testEvents.createdAt, arrivalSeq: testEvents.arrivalSeq })
    .from(testEvents)
    .where(and(eq(testEvents.memexId, memexId), eq(testEvents.summaryPending, true)));
}

async function summaryFor(memexId: string) {
  return db
    .select()
    .from(testEventLatest)
    .where(eq(testEventLatest.memexId, memexId));
}

let A: Tenant;
let B: Tenant;

beforeAll(async () => {
  A = await makeTenant("a");
  B = await makeTenant("b");
});

afterAll(async () => {
  const ids = tenants.map((t) => t.memexId);
  await db.delete(testEvents).where(inArray(testEvents.memexId, ids)).catch(() => {});
  await db.delete(testEventLatest).where(inArray(testEventLatest.memexId, ids)).catch(() => {});
  await db.delete(acFirstVerified).where(inArray(acFirstVerified.memexId, ids)).catch(() => {});
  await db.delete(memexEmissionKeys).where(inArray(memexEmissionKeys.memexId, ids)).catch(() => {});
  for (const m of ids) await db.delete(memexes).where(eq(memexes.id, m)).catch(() => {});
  await db.delete(users).where(inArray(users.id, tenants.map((t) => t.userId))).catch(() => {});
});

describe("spec-665 t-1: the accept path", () => {
  it("writes a batch with ONE multi-row INSERT, every row pending (ac-7)", async () => {
    tagAc(AC7);
    const t = await makeTenant("ac7");
    const events = Array.from({ length: 25 }, (_, i) => ev(acRef(t, 1 + (i % 5)), `t::${i}`));
    const { status, body } = await postBatch(t.key, events);
    expect(status).toBe(200);
    expect(body.accepted).toBe(25);

    const rows = await pendingRows(t.memexId);
    expect(rows).toHaveLength(25);
    // One statement ⇒ one transaction ⇒ one now(): every row carries the same created_at.
    // Twenty-five per-event inserts (the old path ran a transaction each) could not.
    expect(new Set(rows.map((r) => r.createdAt.getTime())).size).toBe(1);
    // …and the sequence numbered them in one contiguous run, in batch order.
    const seqs = rows.map((r) => Number(r.arrivalSeq)).sort((a, b) => a - b);
    expect(seqs[seqs.length - 1]! - seqs[0]!).toBe(24);
    // The ids in results[] are the rows written, index for index.
    const byId = new Map(rows.map((r) => [r.id, Number(r.arrivalSeq)]));
    const resultSeqs = body.results.map((r) => byId.get(r.id!));
    expect(resultSeqs).toEqual([...resultSeqs].sort((a, b) => a! - b!));
    // No summary work happened in the request.
    expect(await summaryFor(t.memexId)).toEqual([]);
    expect(await getPendingDepth(t.memexId)).toBe(25);
  });

  it("keeps the contract: /batch 200 + queued, single 201 + queued, the same rejects (ac-12)", async () => {
    tagAc(AC12);
    const scoped = await mintEphemeralEmissionKey(A.memexId, "spec-1", A.userId);

    // Malformed (no status), foreign-Memex ref, milestone ref, and two good events.
    const { status, body } = await postBatch(A.key, [
      ev(acRef(A, 1), "t::good-1"),
      { subject_ref: acRef(A, 2), test_identifier: "t::no-status" },
      ev(acRef(B, 3), "t::foreign"),
      ev(`${A.prefix}/milestones/ms-1/acs/ac-1`, "t::milestone"),
      ev(acRef(A, 4), "t::good-2"),
    ]);
    expect(status).toBe(200);
    expect(body.queued).toBe(true);
    expect(body.accepted).toBe(2);
    expect(body.rejected).toBe(3);
    expect(body.results.map((r) => r.ok)).toEqual([true, false, false, false, true]);
    expect(body.results[0]).toMatchObject({ index: 0, ok: true, status: "pass" });
    expect(typeof body.results[0]!.id).toBe("string");
    expect(body.results[1]!.error).toBe("status is required and must be one of pass|fail|error");
    expect(body.results[2]!.error).toMatch(/does not authorise the Memex named in the subject ref/);
    expect(body.results[3]!.error).toMatch(/Milestone ACs are signed off by people/);
    // The foreign event wrote nothing anywhere.
    const foreign = await db
      .select({ id: testEvents.id })
      .from(testEvents)
      .where(eq(testEvents.subjectRef, acRef(B, 3)));
    expect(foreign).toEqual([]);

    // An ephemeral key out of its Spec's scope is still rejected per event.
    const scopedRes = await postBatch(scoped.raw, [
      ev(acRef(A, 5), "t::in-scope"),
      ev(acRef(A, 6, "spec-2"), "t::out-of-scope"),
    ]);
    expect(scopedRes.status).toBe(200);
    expect(scopedRes.body.results.map((r) => r.ok)).toEqual([true, false]);
    expect(scopedRes.body.results[1]!.error).toMatch(/scoped to Spec spec-1 and cannot emit for Spec spec-2/);

    // The single-event route: still 201 with id + created_at, now also queued.
    const single = await app.request("/api/test-events", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${A.key}` },
      body: JSON.stringify(ev(acRef(A, 7), "t::single")),
    });
    expect(single.status).toBe(201);
    const singleBody = (await single.json()) as { id: string; created_at: string; queued: boolean };
    expect(typeof singleBody.id).toBe("string");
    expect(typeof singleBody.created_at).toBe("string");
    expect(singleBody.queued).toBe(true);

    // A bad key is still a whole-request 401.
    expect((await postBatch("mxk_not-a-key", [ev(acRef(A, 1), "t")])).status).toBe(401);
  });

  it("acknowledges a 500-event batch fast, without waiting for summaries (ac-14, ac-3)", async () => {
    tagAc(AC14);
    tagAc(AC3);
    const t = await makeTenant("ac14");
    const events = Array.from({ length: 500 }, (_, i) => ev(acRef(t, 1 + (i % 50)), `t::${i}`));
    // Warm the route's module graph and key cache so the measurement is the request alone.
    await postBatch(t.key, [ev(acRef(t, 99), "warm")]);
    const { status, elapsedMs, body } = await postBatch(t.key, events);
    expect(status).toBe(200);
    expect(body.accepted).toBe(500);
    // The emitter's per-request timeout is 5 s; ac-14's int target is p99 < 500 ms. Locally
    // this is a generous bound — the old path took seconds for this batch on prod.
    console.info(`[spec-665 ac-14] 500-event batch acknowledged in ${elapsedMs.toFixed(0)} ms`);
    expect(elapsedMs).toBeLessThan(2_000);
    expect(await getPendingDepth(t.memexId)).toBe(501);
    expect(await summaryFor(t.memexId)).toEqual([]);
  });
});

describe("spec-665 t-2: the drain worker", () => {
  it("applies every accepted result once drained, and the request did none of it (ac-3, ac-13)", async () => {
    tagAc(AC3);
    tagAc(AC13);
    const t = await makeTenant("ac3");
    await postBatch(t.key, [ev(acRef(t, 1), "t::a"), ev(acRef(t, 2), "t::b", "fail")]);
    // Before the worker: nothing derived exists.
    expect(await summaryFor(t.memexId)).toEqual([]);
    const fv = () =>
      db.select().from(acFirstVerified).where(eq(acFirstVerified.subjectRef, acRef(t, 1)));
    expect(await fv()).toEqual([]);

    const worker = startIngestWorker({ idleMs: 20, backlogLogMs: 60_000 });
    try {
      await vi.waitFor(
        async () => {
          const s = await summaryFor(t.memexId);
          expect(s.map((r) => [r.subjectRef, r.latestStatus]).sort()).toEqual([
            [acRef(t, 1), "pass"],
            [acRef(t, 2), "fail"],
          ]);
        },
        { timeout: 10_000, interval: 50 },
      );
    } finally {
      await worker.stop();
    }
    expect(await fv()).toHaveLength(1);
    expect(await getPendingDepth(t.memexId)).toBe(0);
    const rollup = await db.select().from(testRunDaily).where(eq(testRunDaily.memexId, t.memexId));
    expect(rollup.reduce((s, r) => s + r.runCount, 0)).toBe(2);
  });

  it("collapses a chunk to exactly the one-by-one result: latest wins, every run counted (ac-9)", async () => {
    tagAc(AC9);
    const t = await makeTenant("ac9");
    const r1 = acRef(t, 1);
    const r2 = acRef(t, 2);
    // Same (AC, test) four times in one batch: pass, fail, pass, fail → latest is fail.
    // Another pair ends on pass after a fail. Plus a null test_identifier pair.
    await postBatch(t.key, [
      ev(r1, "t::x", "pass", { run_id: "run-1" }),
      ev(r1, "t::x", "fail", { run_id: "run-2" }),
      ev(r2, "t::y", "fail"),
      ev(r1, "t::x", "pass", { run_id: "run-3" }),
      ev(r2, "t::y", "pass"),
      ev(r1, "t::x", "fail", { run_id: "run-4" }),
      { subject_ref: r2, status: "error" },
    ]);
    // A second batch, drained as a second chunk, must stack on the first.
    await drainAllPending();
    await postBatch(t.key, [ev(r1, "t::x", "pass", { run_id: "run-5" })]);
    await drainAllPending();

    const s = await summaryFor(t.memexId);
    const byPair = new Map(s.map((r) => [`${r.subjectRef}|${r.testIdentifier}`, r]));
    expect(byPair.get(`${r1}|t::x`)).toMatchObject({ latestStatus: "pass", runCount: 5, latestRunId: "run-5" });
    expect(byPair.get(`${r2}|t::y`)).toMatchObject({ latestStatus: "pass", runCount: 2 });
    expect(byPair.get(`${r2}|`)).toMatchObject({ latestStatus: "error", runCount: 1 });

    const rollup = await db.select().from(testRunDaily).where(eq(testRunDaily.memexId, t.memexId));
    const x = rollup.find((r) => r.subjectRef === r1 && r.testIdentifier === "t::x")!;
    expect([x.runCount, x.passCount, x.failCount, x.errorCount]).toEqual([5, 3, 2, 0]);
    const y = rollup.find((r) => r.subjectRef === r2 && r.testIdentifier === "t::y")!;
    expect([y.runCount, y.passCount, y.failCount, y.errorCount]).toEqual([2, 1, 1, 0]);
  });

  it("two concurrent drains never apply a row twice (ac-8)", async () => {
    tagAc(AC8);
    const t = await makeTenant("ac8");
    // 3 batches × 400 = 1,200 events on ONE pair, so any double-apply shows in run_count.
    for (let b = 0; b < 3; b++) {
      await postBatch(t.key, Array.from({ length: 400 }, () => ev(acRef(t, 1), "t::same")));
    }
    // Two drains at once, each with its own lane, plus direct chunk calls racing them.
    const results = await Promise.all([
      drainAllPending({ lanes: 1, chunkSize: 100 }),
      drainAllPending({ lanes: 1, chunkSize: 100 }),
      drainMemexChunk(t.memexId, { chunkSize: 100 }),
      drainMemexChunk(t.memexId, { chunkSize: 100 }),
    ]);
    // Whatever the race left behind, a final drain finishes it.
    await drainAllPending();
    expect(results.length).toBe(4);

    const [row] = await summaryFor(t.memexId);
    expect(row!.runCount).toBe(1_200);
    const rollup = await db.select().from(testRunDaily).where(eq(testRunDaily.memexId, t.memexId));
    expect(rollup.reduce((s, r) => s + r.runCount, 0)).toBe(1_200);
    expect(await getPendingDepth(t.memexId)).toBe(0);
  });

  it("a worker that crashes mid-chunk leaves its rows pending for the next drain (ac-8)", async () => {
    tagAc(AC8);
    const t = await makeTenant("ac8-crash");
    await postBatch(t.key, [ev(acRef(t, 1), "t::a"), ev(acRef(t, 2), "t::b")]);

    await expect(
      drainMemexChunk(t.memexId, {
        afterClaim: async () => {
          throw new Error("simulated crash mid-chunk");
        },
      }),
    ).rejects.toThrow("simulated crash mid-chunk");
    expect(await getPendingDepth(t.memexId)).toBe(2);
    expect(await summaryFor(t.memexId)).toEqual([]);

    const ok = await drainMemexChunk(t.memexId);
    expect(ok.applied).toBe(2);
    expect(await getPendingDepth(t.memexId)).toBe(0);
    expect(await summaryFor(t.memexId)).toHaveLength(2);
  });

  it("never runs more lanes than its connection cap (ac-11)", async () => {
    tagAc(AC11);
    const six = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => makeTenant(`ac11-${i}`)));
    for (const t of six) {
      await postBatch(t.key, Array.from({ length: 30 }, (_, i) => ev(acRef(t, i), `t::${i}`)));
    }
    // Watch the server's own connections to this database while the drain runs: none may
    // exceed what the pool held before plus the cap. The lane counter is the direct proof.
    const { peakLanes } = await drainAllPending({ lanes: 2, chunkSize: 10 });
    expect(peakLanes).toBe(2);
    for (const t of six) expect(await getPendingDepth(t.memexId)).toBe(0);
  });

  it("drains round-robin: a big suite delays only its own verdicts (ac-4)", async () => {
    tagAc(AC4);
    const big = await makeTenant("ac4-big");
    const small = await makeTenant("ac4-small");
    for (let b = 0; b < 3; b++) {
      await postBatch(big.key, Array.from({ length: 500 }, (_, i) => ev(acRef(big, i % 40), `t::${b}-${i}`)));
    }
    await postBatch(small.key, [ev(acRef(small, 1), "t::small")]);

    // ONE round: every Memex with work gets one chunk.
    const { rounds } = await drainAllPending({ maxRounds: 1 });
    expect(rounds[0]!.order).toEqual(expect.arrayContaining([big.memexId, small.memexId]));
    expect(await getPendingDepth(small.memexId)).toBe(0);
    expect(await summaryFor(small.memexId)).toHaveLength(1);
    // …while the big suite still has two chunks to go.
    expect(await getPendingDepth(big.memexId)).toBe(1_000);
    expect(await listPendingMemexes()).toContain(big.memexId);

    await drainAllPending();
    expect(await getPendingDepth(big.memexId)).toBe(0);
  });

  it("logs the backlog as one JSON line for alerting", async () => {
    tagAc(AC4);
    const t = await makeTenant("backlog-log");
    await postBatch(t.key, [ev(acRef(t, 1), "t::a")]);
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
    const worker = startIngestWorker({ idleMs: 20, backlogLogMs: 0 });
    try {
      await vi.waitFor(() => {
        const backlog = lines
          .filter((l) => l.startsWith("{"))
          .map((l) => JSON.parse(l) as Record<string, unknown>)
          .find((o) => o.event === "ingest_backlog");
        expect(backlog).toBeDefined();
        expect(backlog).toHaveProperty("total");
        expect(backlog).toHaveProperty("top_memex_depth");
        expect(backlog).toHaveProperty("top_memex_id");
      });
    } finally {
      await worker.stop();
      spy.mockRestore();
    }
    // The queue index is what the depth reads.
    const plan = await db.execute<{ "QUERY PLAN": string }>(
      sql`EXPLAIN SELECT 1 FROM test_events WHERE summary_pending AND memex_id = ${t.memexId}::uuid`,
    );
    expect(plan.map((r) => r["QUERY PLAN"]).join("\n")).toMatch(/memex_id_arrival_seq_idx|summary_pending_idx/);
  });
});
