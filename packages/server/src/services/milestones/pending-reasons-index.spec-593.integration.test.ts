// spec-593 t-1 (ac-27; std-39 cl-5, cl-18, cl-24) — what still needs a reason costs no
// statement per milestone, and every statement that reads it rides the two indexes.
//
// THE REAL STATEMENTS, NOT HAND COPIES. Unlike acs-proposals-index.spec-578, which explains
// a hand copy of its query, this file captures each statement as it leaves postgres-js
// (the spy reads.spec-590's statement counter uses), then EXPLAINs exactly that text with
// exactly its parameters. A change to pending-reasons.ts's SQL is therefore pinned here
// without exporting anything for the test (std-51).
//
// PER ALIAS. Each scan node is asserted by its own alias (scanOf): pr_e must be the
// (milestone_id, created_at) range probe with BOTH columns in its Index Cond, and pr_o the
// spec_id probe on pr_e.spec_id. pauseEventSql's own probe rides the same range index, so
// a match on index names anywhere in the plan would pass however pr_e were read.
//
// TINY TABLES. On a near-empty test table the planner's choice between equally cheap
// paths is noise, so, as spec-578's probe does, the question is sharpened: inside a
// transaction that is rolled back, with enable_seqscan off, any OTHER milestone_events index
// the planner picks is dropped until it must use the target indexes or fall back to a
// sequential scan. The DDL never commits (and each vitest worker has its own database).
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type postgres from "postgres";
import { tagAc } from "@memex-ai-ac/vitest";
import { sqlClient } from "../../db/connection.js";
import type { RequestCtx } from "../mutate.js";
import { applyTagString, removeTagFromDoc } from "../tags.js";
import { createMilestone, getMilestone, getMilestoneList, startMilestone } from "./index.js";
import { readPendingForSpec, readPendingReasons } from "./pending-reasons.js";
import { cleanupMilestoneFixtures, linkTag, seedMilestoneMemex, seedSpec, type FixtureSpec, type MilestoneFixtureMemex } from "./__test__/fixtures.js";

const AC27 = "mindset-prod/memex-building-itself/specs/spec-593/acs/ac-27";
const RANGE_IDX = "milestone_events_milestone_id_created_at_idx";
const SPEC_IDX = "milestone_events_spec_id_idx";
const MEMEX_TIME_IDX = "milestone_events_memex_id_created_at_idx";

let fx: MilestoneFixtureMemex;
let ctx: RequestCtx;
let seq = 0;

interface Ms {
  id: string;
  handle: string;
  tagId: string;
  tagString: string;
}

async function startedMilestone(members: readonly FixtureSpec[]): Promise<Ms> {
  seq += 1;
  const ms = await createMilestone(ctx, fx.memexId, {
    title: `Index ${seq}`,
    ownerUserId: fx.actor.id,
    targetDate: "2027-03-01",
    tag: { kind: "new", value: `pr-index-${seq}-${Date.now().toString(36)}` },
  });
  await linkTag(fx.memexId, ms.tag.id, members.map((s) => s.id));
  await startMilestone(ctx, fx.memexId, ms.handle);
  return { id: ms.id, handle: ms.handle, tagId: ms.tag.id, tagString: `${ms.tag.scope}::${ms.tag.value}` };
}

/** Three started milestones with pending changes (a plain leave, and a move from A to B). */
let a: Ms;
let b: Ms;
let c: Ms;
let quiet: Ms;
let mover: FixtureSpec;

beforeAll(async () => {
  fx = await seedMilestoneMemex("s593pridx");
  ctx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  const specs = await Promise.all(Array.from({ length: 7 }, () => seedSpec(fx.memexId)));
  mover = specs[0];
  a = await startedMilestone([mover, specs[1]]);
  b = await startedMilestone([specs[2]]);
  c = await startedMilestone([specs[3], specs[4]]);
  quiet = await startedMilestone([specs[5], specs[6]]);
  await applyTagString(ctx, fx.memexId, mover.id, b.tagString, fx.actor.id); // A → B: a move
  await removeTagFromDoc(ctx, fx.memexId, specs[3].id, c.tagId); // a plain leave on C
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

interface Captured {
  query: string;
  params: unknown[];
}

/**
 * Runs `fn` and captures every statement that reaches Postgres (reads.spec-590's counter:
 * each leaves postgres-js as sqlClient.unsafe or inside sqlClient.begin; the RLS seam's
 * set_config and the transaction's own begin are plumbing, not the read's work).
 */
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

/** The captured statements that read what still needs a reason (scopeRowsSql's alias). */
const pendingStatements = (all: Captured[]) => all.filter((s) => s.query.includes("pr_e"));

interface Probe {
  /** milestone_events indexes the final plan uses. */
  used: Set<string>;
  seqScan: boolean;
  plan: string;
}

/**
 * EXPLAIN the captured statement with enable_seqscan off, dropping (in a transaction that
 * rolls back) each non-target milestone_events index the planner reaches for, until the plan
 * uses every target or nothing more can be dropped. `without` drops indexes up front, to ask
 * whether a path exists at all when the planner would otherwise prefer a cheaper one.
 */
async function probe(
  stmt: Captured,
  targets: readonly string[],
  { without = [] }: { without?: readonly string[] } = {},
): Promise<Probe> {
  let out: Probe = { used: new Set(), seqScan: true, plan: "" };
  await sqlClient
    .begin(async (tx) => {
      await tx.unsafe("SET LOCAL enable_seqscan = off");
      for (const name of without) await tx.unsafe(`DROP INDEX "${name}"`);
      for (let i = 0; i < 8; i++) {
        // Not HTML: this EXPLAINs a statement captured from our own service, with its own bound params.
        // nosemgrep: javascript.express.security.injection.raw-html-format.raw-html-format
        const rows = (await tx.unsafe(`EXPLAIN ${stmt.query}`, stmt.params as never[])) as unknown as Array<Record<string, string>>;
        const plan = rows.map((r) => Object.values(r)[0]).join("\n");
        const used = new Set(
          [...plan.matchAll(/Index (?:Only )?Scan using (\S+)|Bitmap Index Scan on (\S+)/g)]
            .map((m) => m[1] ?? m[2])
            .filter((name) => name.startsWith("milestone_events_")),
        );
        out = { used, seqScan: /Seq Scan on milestone_events\b/.test(plan), plan };
        const extra = [...used].find((name) => !targets.includes(name));
        if (out.seqScan || targets.every((t) => used.has(t)) || !extra) break;
        await tx.unsafe(`DROP INDEX "${extra}"`);
      }
      throw new Error("rollback");
    })
    .catch((err: Error) => {
      if (err.message !== "rollback") throw err;
    });
  return out;
}

interface Scan {
  /** The index the alias's scan node uses (null: no such node, or not an index scan). */
  index: string | null;
  /** That node's own `Index Cond:` line ("" when it has none). */
  cond: string;
}

/**
 * The scan node for `<table> <alias>` in an EXPLAIN plan. Asserting PER ALIAS matters:
 * pauseEventSql's own probe (alias `e`) rides the same (milestone_id, created_at) index, so
 * matching index names anywhere in the plan would pass however pr_e were read.
 */
function scanOf(plan: string, table: string, alias: string): Scan {
  const lines = plan.split("\n");
  const at = lines.findIndex((l) => l.includes(` on ${table} ${alias} `));
  if (at < 0) return { index: null, cond: "" };
  // A bitmap scan names its index, and carries its Index Cond, on its child node.
  const node = lines[at].includes("Bitmap Heap Scan") ? lines.findIndex((l, i) => i > at && l.includes("Bitmap Index Scan on ")) : at;
  if (node < 0) return { index: null, cond: "" };
  const name = /Index (?:Only )?Scan using (\S+)|Bitmap Index Scan on (\S+)/.exec(lines[node]);
  const next = lines.findIndex((l, i) => i > node && l.includes("->"));
  const own = lines.slice(node + 1, next < 0 ? undefined : next);
  return { index: name ? (name[1] ?? name[2]) : null, cond: own.find((l) => l.includes("Index Cond:"))?.trim() ?? "" };
}

/**
 * What every statement carrying scopeRowsSql must do, alias by alias: pr_e is the range probe
 * of (milestone_id, created_at) on BOTH columns; pr_o (the move pairing) probes spec_id; pr_om
 * (did the milestone it left start?) is an index probe of milestones; pr_h (the pairing once a
 * hard delete has nulled spec_id) is an index probe on the exact instant. And no Seq Scan on
 * milestone_events anywhere.
 */
async function expectScopeRowsIndexed(
  stmt: Captured,
  targets: readonly string[] = [RANGE_IDX, SPEC_IDX],
  { oneSpec = false }: { oneSpec?: boolean } = {},
) {
  const { plan, seqScan } = await probe(stmt, targets);
  expect(seqScan, plan).toBe(false);
  const e = scanOf(plan, "milestone_events", "pr_e");
  if (oneSpec && e.index === SPEC_IDX) {
    // With one Spec named, the planner may read pr_e by that Spec's id instead (CI's
    // Postgres does): bounded to the one Spec's rows, so narrower than the range, never wider.
    expect(e.cond, plan).toMatch(/^Index Cond: \(spec_id = '[0-9a-f-]+'::uuid\)$/);
  } else {
    expect(e.index, plan).toBe(RANGE_IDX);
    expect(e.cond, plan).toMatch(/\(milestone_id = [\w.]+document_id\)/);
    expect(e.cond, plan).toMatch(/\(created_at > [\w.]+started_at\)/);
  }
  const o = scanOf(plan, "milestone_events", "pr_o");
  expect(o.index, plan).toBe(SPEC_IDX);
  expect(o.cond, plan).toBe("Index Cond: (spec_id = pr_e.spec_id)");
  // pr_om (had the other milestone started?) is an index probe of milestones. Which index is
  // the planner's call on a handful of rows: CI's Postgres has taken the key on one run and
  // the Memex's own (memex_id, rank_key) index on the next, matching document_id as a join
  // filter. Either is bounded by the Memex; what must never happen is a scan of the table.
  const om = scanOf(plan, "milestones", "pr_om");
  expect(om.index, plan).toMatch(/^milestones_/);
  expect(plan, plan).toMatch(/document_id = pr_o\.milestone_id/);
  expect(plan, plan).not.toMatch(/Seq Scan on milestones pr_om\b/);
  const h = scanOf(plan, "milestone_events", "pr_h");
  expect(h.index, plan).not.toBeNull();
  expect(h.cond, plan).toContain("created_at = pr_e.created_at");
  return plan;
}

describe("spec-593 ac-27: counting what needs a reason is batched, never one read per milestone", () => {
  it("the Milestones list is still ONE statement, with every milestone's count from it", async () => {
    tagAc(AC27);
    const counted = await capture(() => getMilestoneList(fx.memexId, {}));
    expect(counted.statements).toHaveLength(1);
    const count = (ms: Ms) => counted.result.items.find((i) => i.id === ms.id)!.pendingReasonCount;
    expect([count(a), count(b), count(c), count(quiet)]).toEqual([1, 0, 1, 0]);
  });

  it("the batch read is one statement for any number of milestones", async () => {
    tagAc(AC27);
    const one = await capture(() => readPendingReasons(fx.memexId, [a.id]));
    const four = await capture(() => readPendingReasons(fx.memexId, [a.id, b.id, c.id, quiet.id]));
    expect(one.statements).toHaveLength(1);
    expect(four.statements).toHaveLength(1);
    expect([...four.result.entries()].map(([id, p]) => [id, p.length]).sort()).toEqual(
      [[a.id, 1], [b.id, 0], [c.id, 1], [quiet.id, 0]].sort(),
    );
    const forSpec = await capture(() => readPendingForSpec(fx.memexId, mover.id));
    expect(forSpec.statements).toHaveLength(1);
    expect(forSpec.result.map((p) => p.milestoneHandle)).toEqual([a.handle]);
  });

  it("the list ships only what its count needs; the milestone read carries who and how", async () => {
    tagAc(AC27);
    const [list] = pendingStatements((await capture(() => getMilestoneList(fx.memexId, {}))).statements);
    const [head] = pendingStatements((await capture(() => getMilestone(fx.memexId, a.id))).statements);
    for (const field of ["'id'", "'kind'", "'specId'", "'specHandle'", "'hasReason'", "'moveJoin'", "'createdAt'"]) {
      expect(list.query).toContain(field);
    }
    expect(list.query).not.toContain("'actorName'");
    expect(list.query).not.toContain("'channel'");
    expect(head.query).toContain("'actorName'");
    expect(head.query).toContain("'channel'");
  });

  it("a milestone read with pending changes costs the statements one without does", async () => {
    tagAc(AC27);
    const pending = await capture(() => getMilestone(fx.memexId, a.id));
    const none = await capture(() => getMilestone(fx.memexId, quiet.id));
    expect(pending.result!.pendingReasonCount).toBe(1);
    expect(none.result!.pendingReasonCount).toBe(0);
    expect(pending.statements.length).toBe(none.statements.length);
    expect(pendingStatements(pending.statements)).toHaveLength(1);
  });
});

describe("spec-593 ac-27: EXPLAIN on the real statements", () => {
  it("the list's statement probes the (milestone_id, created_at) range and the spec_id pairing, with no Seq Scan on milestone_events", async () => {
    tagAc(AC27);
    const { statements } = await capture(() => getMilestoneList(fx.memexId, {}));
    const [stmt] = pendingStatements(statements);
    expect(stmt).toBeDefined();
    await expectScopeRowsIndexed(stmt);
  });

  it("the batch read's statement rides both indexes too", async () => {
    tagAc(AC27);
    const { statements } = await capture(() => readPendingReasons(fx.memexId, [a.id, b.id, c.id]));
    await expectScopeRowsIndexed(pendingStatements(statements)[0]);
  });

  it("the milestone read's head statement rides both indexes too", async () => {
    tagAc(AC27);
    const { statements } = await capture(() => getMilestone(fx.memexId, b.id));
    await expectScopeRowsIndexed(pendingStatements(statements)[0]);
  });

  it("the one-Spec read finds its milestones through spec_id, and reads each like the others", async () => {
    tagAc(AC27);
    const { statements } = await capture(() => readPendingForSpec(fx.memexId, mover.id));
    const [stmt] = pendingStatements(statements);
    const plan = await expectScopeRowsIndexed(stmt, undefined, { oneSpec: true });
    expect([RANGE_IDX, SPEC_IDX], plan).toContain(scanOf(plan, "milestone_events", "ps").index);
    // With fresh statistics on these tiny tables the planner may walk this Memex's few
    // milestones and filter on the Spec, which is the cheaper plan here. So the Spec's own path
    // is proven directly: without the two time indexes the read must probe spec_id, which is
    // what keeps it bounded by that Spec once a Memex has many milestones.
    const bySpec = (await probe(stmt, [SPEC_IDX], { without: [RANGE_IDX, MEMEX_TIME_IDX] })).plan;
    const specProbes = [scanOf(bySpec, "milestone_events", "ps"), scanOf(bySpec, "milestone_events", "pr_e")];
    expect(
      specProbes.some((s) => s.index === SPEC_IDX && /^Index Cond: \(spec_id = /.test(s.cond)),
      bySpec,
    ).toBe(true);
  });
});
