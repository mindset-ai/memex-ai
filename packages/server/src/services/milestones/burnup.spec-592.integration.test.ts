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

interface Captured {
  query: string;
  params: unknown[];
}

// Captures what reaches Postgres, text and parameters (phase-history.spec-592's counter,
// spec-593's pending-reasons-index capture): every statement leaves postgres-js as
// sqlClient.unsafe or inside sqlClient.begin; the RLS seam's set_config and the transaction's
// own begin are plumbing, not the read's work.
async function capture<T>(fn: () => Promise<T>): Promise<{ result: T; statements: Captured[] }> {
  const statements: Captured[] = [];
  const plumbing = /^\s*(SELECT set_config\(|begin\b)/i;
  const record = (args: unknown[]) => {
    if (!plumbing.test(String(args[0]))) statements.push({ query: String(args[0]), params: (args[1] as unknown[]) ?? [] });
  };
  type Unsafe = (...args: unknown[]) => unknown;
  type Tx = postgres.TransactionSql;
  const originalBegin = sqlClient.begin.bind(sqlClient) as unknown as (cb: (tx: Tx) => unknown) => Promise<unknown>;
  const originalUnsafe = sqlClient.unsafe.bind(sqlClient) as Unsafe;
  const begin = vi.spyOn(sqlClient, "begin").mockImplementation(((cb: (tx: Tx) => unknown) =>
    originalBegin(async (tx) => {
      const txUnsafe = tx.unsafe.bind(tx) as Unsafe;
      tx.unsafe = ((...args: unknown[]) => {
        record(args);
        return txUnsafe(...args);
      }) as never;
      return cb(tx);
    })) as never);
  const unsafe = vi.spyOn(sqlClient, "unsafe").mockImplementation(((...args: unknown[]) => {
    record(args);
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

const RANGE_IDX = "milestone_events_milestone_id_created_at_idx";
/** The one index each table's scans must use; any other index of that table is a competitor. */
const TARGETS: ReadonlyArray<{ prefix: string; target: string }> = [
  { prefix: "milestone_events_", target: RANGE_IDX },
  { prefix: "documents_", target: "documents_pkey" },
];
const competitor = (name: string) => TARGETS.some((t) => name.startsWith(t.prefix) && name !== t.target);

/**
 * EXPLAIN a captured statement with its own parameters, in a transaction that rolls back, with
 * enable_seqscan off (spec-593's recipe: on near-empty test tables the planner's choice between
 * equally cheap paths is noise). Each competing milestone_events or documents index the planner
 * reaches for is dropped, inside that same transaction, until it must use the target (the
 * (milestone_id, created_at) range; documents_pkey) or fall back to a scan. The DDL never commits.
 */
async function explain(stmt: Captured): Promise<string> {
  let plan = "";
  await sqlClient
    .begin(async (tx) => {
      await tx.unsafe("SET LOCAL enable_seqscan = off");
      for (let i = 0; i < 8; i++) {
        const rows = (await tx.unsafe(`EXPLAIN ${stmt.query}`, stmt.params as never[])) as unknown as Array<Record<string, string>>;
        plan = rows.map((r) => Object.values(r)[0]).join("\n");
        const other = [...plan.matchAll(/Index (?:Only )?Scan using (\S+)|Bitmap Index Scan on (\S+)/g)]
          .map((m) => (m[1] ?? m[2])!)
          .find(competitor);
        if (!other) break;
        // A unique constraint's index goes with its constraint (and, rolled back, comes back).
        const [owner] = (await tx.unsafe(
          `SELECT conname, conrelid::regclass::text AS tbl FROM pg_constraint WHERE conindid = $1::regclass`,
          [other],
        )) as unknown as Array<{ conname: string; tbl: string }>;
        await tx.unsafe(owner ? `ALTER TABLE ${owner.tbl} DROP CONSTRAINT "${owner.conname}" CASCADE` : `DROP INDEX "${other}"`);
      }
      throw new Error("rollback");
    })
    .catch((err: Error) => {
      if (err.message !== "rollback") throw err;
    });
  return plan;
}

interface ScanNode {
  line: string;
  /** The index the node uses; null when it is not an index scan. */
  index: string | null;
  /** The node's own `Index Cond:` line ("" when it has none). */
  cond: string;
}

/** Every scan node on `table` in a plan (a bitmap scan names its index on its child node). */
function scansOn(plan: string, table: string): ScanNode[] {
  const lines = plan.split("\n");
  const onTable = new RegExp(`Scan.* on ${table}(\\s|$)`);
  return lines.flatMap((line, at): ScanNode[] => {
    if (!onTable.test(line)) return [];
    const node = line.includes("Bitmap Heap Scan") ? lines.findIndex((l, i) => i > at && l.includes("Bitmap Index Scan on ")) : at;
    const target = lines[node] ?? line;
    const name = /Index (?:Only )?Scan using (\S+)|Bitmap Index Scan on (\S+)/.exec(target);
    const next = lines.findIndex((l, i) => i > node && l.includes("->"));
    const own = lines.slice(node + 1, next < 0 ? undefined : next);
    return [{ line, index: name ? (name[1] ?? name[2] ?? null) : null, cond: own.find((l) => l.includes("Index Cond:"))?.trim() ?? "" }];
  });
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
    const { statements } = await capture(() => readBurnup(fx.memexId, ms, { now: NOW }));
    expect(statements).toHaveLength(3);
    expect(statements.filter((s) => /\bmilestone_events\b/i.test(s.query))).toHaveLength(1);
    expect(statements.every((s) => /^\s*select\b/i.test(s.query))).toBe(true);
  });

  it("EXPLAIN: the events read probes (milestone_id, created_at); the Specs read probes by key, never Memex-wide", async () => {
    tagAc(AC13);
    const ms = await richMilestone();
    const { statements } = await capture(() => readBurnup(fx.memexId, ms, { now: NOW }));

    const events = statements.find((s) => /from "milestone_events"/i.test(s.query))!;
    const eventsPlan = await explain(events);
    const eventScans = scansOn(eventsPlan, "milestone_events");
    expect(eventScans.length, eventsPlan).toBeGreaterThan(0);
    for (const scan of eventScans) {
      expect(scan.index, eventsPlan).toBe(RANGE_IDX);
      expect(scan.cond, eventsPlan).toMatch(/milestone_id = /);
    }

    const specs = statements.find((s) => /from "documents" where/i.test(s.query) && /"doc_type"/.test(s.query))!;
    const specsPlan = await explain(specs);
    expect(specsPlan).not.toMatch(/Seq Scan/);
    const docScans = scansOn(specsPlan, "documents");
    expect(docScans.length, specsPlan).toBeGreaterThan(0);
    for (const scan of docScans) expect(scan.index, specsPlan).toBe("documents_pkey");
    expect(specsPlan).toContain("document_tags_memex_tag_idx");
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

// spec-603 t-8 (spec-592 issue-3): the Specs read binds ONE id array, so its statement text
// is the same whatever the milestone's size — one pg_stat_statements fingerprint, not one
// per size (the fragmentation spec-520 issue-10 removed).
describe("readBurnup — one statement shape whatever the size (spec-603)", () => {
  it("a 2-Spec and a 5-Spec milestone read their Specs with the same statement text", async () => {
    tagAc("mindset-prod/memex-building-itself/specs/spec-603/acs/ac-6");
    const small = await seed(fx.memexId, {
      specs: { a: { status: "build" }, b: { status: "build" } },
      planned: ["a", "b"],
      members: ["a", "b"],
    });
    const big = await seed(fx.memexId, {
      specs: { a: { status: "build" }, b: { status: "build" }, c: { status: "build" }, d: { status: "build" }, e: { status: "build" } },
      planned: ["a", "b", "c", "d", "e"],
      members: ["a", "b", "c", "d", "e"],
    });
    const specsRead = (s: Captured[]) => s.filter((q) => /= ANY\(/.test(q.query) && /"documents"/.test(q.query) && /"title"/.test(q.query));
    const one = specsRead((await capture(() => readBurnup(fx.memexId, small, { now: NOW }))).statements);
    const two = specsRead((await capture(() => readBurnup(fx.memexId, big, { now: NOW }))).statements);
    expect(one).toHaveLength(1);
    expect(two).toHaveLength(1);
    expect(two[0]!.query).toBe(one[0]!.query);
  });
});
