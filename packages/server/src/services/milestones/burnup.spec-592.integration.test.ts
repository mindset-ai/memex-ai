// spec-592 t-6 (dec-4; ac-6, ac-13) — readBurnup against a real Postgres.
//
// What this file proves:
//   - the read derives the series from the rows as they stand (nothing is stored): the
//     original plan at Start, a join, a leave with its reason, a Done-before-Start member left
//     out, a phase change before Start ignored, a pause marked with its reason;
//   - one read is three statements in one transaction, of which exactly ONE reads
//     milestone_events, and none writes (ac-13);
//   - a milestone in Plan is refused with the sentence both surfaces show; another Memex's
//     milestone is not found (std-7).
//
// Rows are inserted directly (the burn-up is their reader, not their writer), each Memex,
// milestone and Spec fresh per run (std-37).
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type postgres from "postgres";
import { tagAc } from "@memex-ai-ac/vitest";
import { boardSeedKey } from "@memex/shared";
import { db, runWithMemexId, sqlClient } from "../../db/connection.js";
import { documentTags, documents, milestoneEvents, milestones, tags, type MilestoneEventKind } from "../../db/schema.js";
import { NotFoundError, ValidationError } from "../../types/errors.js";
import { readBurnup } from "./index.js";
import { cleanupMilestoneFixtures, seedMilestoneMemex, type MilestoneFixtureMemex } from "./__test__/fixtures.js";

const AC6 = "mindset-prod/memex-building-itself/specs/spec-592/acs/ac-6";
const AC13 = "mindset-prod/memex-building-itself/specs/spec-592/acs/ac-13";

const START = new Date("2026-10-01T09:00:00Z");
const NOW = new Date("2026-10-05T12:00:00Z");
const at = (day: number, hour = 12) => new Date(Date.UTC(2026, 9, day, hour));

let fx: MilestoneFixtureMemex;
let other: MilestoneFixtureMemex;
let seq = 0;

beforeAll(async () => {
  fx = await seedMilestoneMemex("s592bu");
  other = await seedMilestoneMemex("s592bo");
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

interface Seeded {
  id: string;
  handle: string;
  specs: Record<string, { id: string; handle: string }>;
}

/** A milestone with Specs `a`..; `planned` are its original plan, `members` carry its tag. */
async function seed(
  memexId: string,
  opts: {
    specs: Record<string, { status: string; changedAt?: Date }>;
    planned: string[];
    members: string[];
    started?: boolean;
  },
): Promise<Seeded> {
  seq += 1;
  const n = seq;
  return runWithMemexId(memexId, async () => {
    const [ms] = await db
      .insert(documents)
      .values({ memexId, handle: `ms-${n}`, title: `Burn-up ${n}`, docType: "milestone" })
      .returning({ id: documents.id, handle: documents.handle });
    const [tag] = await db
      .insert(tags)
      .values({ memexId, scope: "milestone", value: `burnup-${Date.now().toString(36)}-${n}` })
      .returning({ id: tags.id });
    const specs: Seeded["specs"] = {};
    for (const [key, s] of Object.entries(opts.specs)) {
      seq += 1;
      const [row] = await db
        .insert(documents)
        .values({
          memexId,
          handle: `spec-${seq}`,
          title: `Burn-up Spec ${key}`,
          docType: "spec",
          status: s.status,
          boardKey: boardSeedKey(seq),
          statusChangedAt: s.changedAt ?? START,
        })
        .returning({ id: documents.id, handle: documents.handle });
      specs[key] = row!;
    }
    const started = opts.started !== false;
    await db.insert(milestones).values({
      documentId: ms!.id,
      memexId,
      tagId: tag!.id,
      targetDate: "2026-10-30",
      rankKey: `V${n}`,
      stage: started ? "in_progress" : "plan",
      startedAt: started ? START : null,
      originalPlan: started
        ? { targetDate: "2026-10-20", specs: opts.planned.map((k) => specs[k]!), acs: [] }
        : null,
    });
    if (opts.members.length > 0) {
      await db.insert(documentTags).values(opts.members.map((k) => ({ memexId, docId: specs[k]!.id, tagId: tag!.id })));
    }
    return { id: ms!.id, handle: ms!.handle, specs };
  });
}

async function events(
  memexId: string,
  ms: Seeded,
  rows: Array<{ kind: MilestoneEventKind; at: Date; spec?: string; from?: unknown; to?: unknown; reason?: string }>,
): Promise<void> {
  await runWithMemexId(memexId, () =>
    db.insert(milestoneEvents).values(
      rows.map((r) => ({
        memexId,
        milestoneId: ms.id,
        milestoneHandle: ms.handle,
        kind: r.kind,
        specId: r.spec ? ms.specs[r.spec]!.id : null,
        specHandle: r.spec ? ms.specs[r.spec]!.handle : null,
        fromValue: r.from ?? null,
        toValue: r.to ?? null,
        reason: r.reason ?? null,
        actorUserId: fx.actor.id,
        actorName: fx.actor.name,
        channel: "rest_ui",
        createdAt: r.at,
      })),
    ),
  );
}

/** A milestone with every rule the read feeds: plan, join, leave, Done before Start, a pause. */
async function richMilestone(): Promise<Seeded> {
  const ms = await seed(fx.memexId, {
    specs: {
      a: { status: "verify" },
      b: { status: "build" },
      c: { status: "done", changedAt: new Date("2026-09-20T00:00:00Z") },
      d: { status: "build" },
    },
    planned: ["a", "b"],
    members: ["a", "c", "d"],
  });
  await events(fx.memexId, ms, [
    { kind: "created", at: new Date("2026-09-15T00:00:00Z") },
    { kind: "spec_phase_changed", at: new Date("2026-09-25T00:00:00Z"), spec: "a", from: { phase: "draft" }, to: { phase: "build" } },
    { kind: "spec_joined", at: at(2), spec: "d", reason: "Needed for launch" },
    { kind: "paused", at: at(2, 15), reason: "Waiting on review" },
    { kind: "spec_phase_changed", at: at(3), spec: "a", from: { phase: "build" }, to: { phase: "verify" } },
    { kind: "unpaused", at: at(3, 15), reason: "Review done" },
    { kind: "spec_left", at: at(4), spec: "b", reason: "Moved out", from: { title: "Burn-up Spec b", status: "build" } },
  ]);
  return ms;
}

// Records what reaches Postgres (phase-history.spec-592's counter): every statement leaves
// postgres-js as sqlClient.unsafe or inside sqlClient.begin; the RLS seam's set_config and
// the transaction's own begin are plumbing, not the read's work.
async function recordStatements<T>(fn: () => Promise<T>): Promise<{ result: T; statements: string[] }> {
  const statements: string[] = [];
  const plumbing = /^\s*(SELECT set_config\(|begin\b)/i;
  type Unsafe = (...args: unknown[]) => unknown;
  type Tx = postgres.TransactionSql;
  const originalBegin = sqlClient.begin.bind(sqlClient) as unknown as (cb: (tx: Tx) => unknown) => Promise<unknown>;
  const originalUnsafe = sqlClient.unsafe.bind(sqlClient) as Unsafe;
  const begin = vi.spyOn(sqlClient, "begin").mockImplementation(((cb: (tx: Tx) => unknown) =>
    originalBegin(async (tx) => {
      const txUnsafe = tx.unsafe.bind(tx) as Unsafe;
      tx.unsafe = ((...args: unknown[]) => {
        if (!plumbing.test(String(args[0]))) statements.push(String(args[0]));
        return txUnsafe(...args);
      }) as never;
      return cb(tx);
    })) as never);
  const unsafe = vi.spyOn(sqlClient, "unsafe").mockImplementation(((...args: unknown[]) => {
    if (!plumbing.test(String(args[0]))) statements.push(String(args[0]));
    return originalUnsafe(...args);
  }) as never);
  try {
    return { result: await fn(), statements };
  } finally {
    // std-37 cl-5: restore what the test replaced.
    begin.mockRestore();
    unsafe.mockRestore();
  }
}

describe("spec-592 t-6: readBurnup", () => {
  it("derives the series from the rows: plan, join, leave, Done before Start, a pause", async () => {
    tagAc(AC6);
    tagAc(AC13);
    const ms = await richMilestone();
    const b = await readBurnup(fx.memexId, ms, { now: NOW });
    expect(b.points).toEqual([
      { date: "2026-10-01", inScope: 2, reachedVerify: 0, done: 0 },
      { date: "2026-10-02", inScope: 3, reachedVerify: 0, done: 0 },
      { date: "2026-10-03", inScope: 3, reachedVerify: 1, done: 0 },
      { date: "2026-10-04", inScope: 2, reachedVerify: 1, done: 0 },
      { date: "2026-10-05", inScope: 2, reachedVerify: 1, done: 0 },
    ]);
    expect(b.originalPlan).toEqual({ date: "2026-10-01", specCount: 2, targetDate: "2026-10-20" });
    expect(b.range).toEqual({ start: "2026-10-01", end: "2026-10-30", today: "2026-10-05" });
    expect(b.drops).toEqual([
      expect.objectContaining({ date: "2026-10-04", count: 1, specs: [expect.objectContaining({ handle: ms.specs.b!.handle, reason: "Moved out" })] }),
    ]);
    expect(b.pauses).toEqual([expect.objectContaining({ fromDate: "2026-10-02", toDate: "2026-10-03", reason: "Waiting on review", unpauseReason: "Review done" })]);
    expect(b.specTimelines.map((t) => t.handle)).not.toContain(ms.specs.c!.handle);
  });

  it("is derived on each read, never stored: a later row changes the next read", async () => {
    tagAc(AC13);
    const ms = await richMilestone();
    expect((await readBurnup(fx.memexId, ms, { now: NOW })).current.done).toBe(0);
    await events(fx.memexId, ms, [
      { kind: "spec_phase_changed", at: at(5, 9), spec: "a", from: { phase: "verify" }, to: { phase: "done" } },
    ]);
    expect((await readBurnup(fx.memexId, ms, { now: NOW })).current).toEqual({ inScope: 2, reachedVerify: 1, done: 1 });
  });

  it("one read is three statements, ONE of them on milestone_events, and none writes", async () => {
    tagAc(AC13);
    const ms = await richMilestone();
    const { statements } = await recordStatements(() => readBurnup(fx.memexId, ms, { now: NOW }));
    expect(statements).toHaveLength(3);
    expect(statements.filter((s) => /\bmilestone_events\b/i.test(s))).toHaveLength(1);
    expect(statements.every((s) => /^\s*select\b/i.test(s))).toBe(true);
  });

  it("refuses a milestone in Plan with the sentence both surfaces show", async () => {
    tagAc(AC13);
    const ms = await seed(fx.memexId, { specs: { a: { status: "build" } }, planned: [], members: ["a"], started: false });
    const read = readBurnup(fx.memexId, ms, { now: NOW });
    await expect(read).rejects.toBeInstanceOf(ValidationError);
    await expect(readBurnup(fx.memexId, ms, { now: NOW })).rejects.toThrow(`${ms.handle} has not started: its burn-up begins when it starts.`);
  });

  it("another Memex's milestone is not found here (std-7)", async () => {
    tagAc(AC13);
    const foreign = await seed(other.memexId, { specs: { a: { status: "build" } }, planned: ["a"], members: ["a"] });
    await expect(readBurnup(fx.memexId, foreign, { now: NOW })).rejects.toBeInstanceOf(NotFoundError);
    expect((await readBurnup(other.memexId, foreign, { now: NOW })).current.inScope).toBe(1);
  });
});
