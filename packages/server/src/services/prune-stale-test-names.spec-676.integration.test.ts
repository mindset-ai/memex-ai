// spec-676 t-4 (dec-2) — the stale-test-name prune, driven for real.
//
// Every test spawns `scripts/prune-stale-test-names.mjs` as its own process against this
// worker's database, exactly as the scheduled job and deploy.sh run it. Nothing is mocked:
// the script reads the DATABASE's clock, so fixtures are laid out relative to the real now().
//
// The rule under test: a test_event_latest row goes when its test last reported more than
// 30 days ago AND another row with the same memex_id and subject_ref reported within 30
// days. A criterion with no report at all in 30 days keeps every row.
//
// ISOLATION [per std-37]. The script works on the whole table, and this worker's clone may
// hold rows other files left behind. Files in one worker run one at a time, so nothing else
// writes here while this file runs; `beforeAll` runs the script once to clear whatever is
// already eligible, and every assertion is made on rows this file seeded, by Memex id.
// Fixtures are written straight into test_event_latest: a name silent for 45 days has no
// raw test_events rows left (3-day retention), so that IS the production shape.

import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import postgres from "postgres";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { acs, documents, memexes, namespaces, testEventLatest } from "../db/schema.js";
import { createDocDraft } from "./documents.js";
import { aggregateAcHealthForBriefs, createAc, listAcsForBriefWithVerification } from "./acs.js";
import { makeTestMemex } from "./test-helpers.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-676";
const AC16 = `${SPEC}/acs/ac-16`;
const AC17 = `${SPEC}/acs/ac-17`;
const AC18 = `${SPEC}/acs/ac-18`;

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(HERE, "../../scripts/prune-stale-test-names.mjs");
const EVENT = "test_event_latest_stale_name_prune";
// Must equal ADVISORY_LOCK_KEY in the script; the result line reports the key it used.
const LOCK_KEY = "8387229111259852389";
const PRUNER_ROLE = "test_name_pruner";
const DAY = 86_400_000;

type Counts = { total: number; byMemex: Record<string, number> };
type Result = {
  event: string;
  status: "ok" | "skipped" | "failed";
  reason?: string;
  dryRun: boolean;
  ruleDays: number;
  dbNow: string | null;
  cutoff: string | null;
  lock: { key: string; outcome: string };
  ranAs: string | null;
  batchSize: number;
  maxBatches: number;
  batches: number;
  eligible: Counts | null;
  removed: Counts;
  ceilingReached: boolean;
  runRecord: string;
  runId: string | null;
  error?: string;
};
type Run = { code: number | null; stdout: string; stderr: string; result: Result; jsonLines: string[] };

function runScript(args: string[] = [], env: Record<string, string> = {}): Promise<Run> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      env: { ...process.env, DATABASE_URL: process.env.DATABASE_URL as string, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => (stdout += c.toString()));
    child.stderr.on("data", (c) => (stderr += c.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      const jsonLines = stdout.split(/\r?\n/).filter((l) => l.trim().startsWith("{"));
      let result: Result;
      try {
        result = JSON.parse(jsonLines[jsonLines.length - 1] ?? "");
      } catch {
        reject(new Error(`no JSON result line (exit ${code}).\nstdout:\n${stdout}\nstderr:\n${stderr}`));
        return;
      }
      resolvePromise({ code, stdout, stderr, result, jsonLines });
    });
  });
}

// ── fixtures ──────────────────────────────────────────────────────────────────────────

const createdDocIds: string[] = [];
const createdMemexIds: string[] = [];
let raw: postgres.Sql;

interface Tenant {
  memexId: string;
  namespaceSlug: string;
  memexSlug: string;
}

async function makeTenant(prefix: string): Promise<Tenant> {
  const memexId = await makeTestMemex(prefix);
  createdMemexIds.push(memexId);
  const [row] = await db
    .select({ memexSlug: memexes.slug, namespaceSlug: namespaces.slug })
    .from(memexes)
    .innerJoin(namespaces, eq(memexes.namespaceId, namespaces.id))
    .where(eq(memexes.id, memexId))
    .limit(1);
  if (!row) throw new Error("could not resolve the test memex slugs");
  return { memexId, namespaceSlug: row.namespaceSlug, memexSlug: row.memexSlug };
}

/** A Spec with one active criterion; returns the criterion's canonical ref. */
async function makeCriterion(t: Tenant): Promise<{ briefId: string; ref: string }> {
  const doc = await createDocDraft(t.memexId, "Stale test names", "purpose", "spec");
  createdDocIds.push(doc.id);
  const ac = await createAc({ memexId: t.memexId, briefId: doc.id, kind: "scope", statement: "it works" });
  return { briefId: doc.id, ref: `${t.namespaceSlug}/${t.memexSlug}/specs/${doc.handle}/acs/ac-${ac.seq}` };
}

/** One test_event_latest row whose test last reported `ageDays` ago. */
async function latestRow(
  t: Tenant,
  ref: string,
  name: string,
  status: "pass" | "fail" | "error",
  ageDays: number,
): Promise<void> {
  await db.insert(testEventLatest).values({
    subjectRef: ref,
    testIdentifier: name,
    memexId: t.memexId,
    latestStatus: status,
    latestRunAt: new Date(Date.now() - ageDays * DAY),
    runCount: 1,
    latestMetadata: {},
  });
}

async function namesFor(ref: string): Promise<string[]> {
  const rows = await db
    .select({ name: testEventLatest.testIdentifier })
    .from(testEventLatest)
    .where(eq(testEventLatest.subjectRef, ref));
  return rows.map((r) => r.name).sort();
}

beforeAll(async () => {
  raw = postgres(process.env.DATABASE_URL as string, { max: 3, onnotice: () => {} });
  // Clear whatever earlier files in this worker left eligible, so counts below are ours.
  for (let i = 0; i < 20; i++) {
    const { result } = await runScript();
    if (result.status !== "ok") throw new Error(`the clearing run did not succeed: ${JSON.stringify(result)}`);
    if (!result.ceilingReached) break;
  }
}, 120_000);

afterAll(async () => {
  if (createdMemexIds.length) {
    await db.delete(testEventLatest).where(inArray(testEventLatest.memexId, createdMemexIds)).catch(() => {});
  }
  for (const id of createdDocIds) {
    await db.delete(acs).where(eq(acs.briefId, id)).catch(() => {});
    await db.delete(documents).where(eq(documents.id, id)).catch(() => {});
  }
  await raw?.end({ timeout: 5 });
});

// ── the rule ──────────────────────────────────────────────────────────────────────────

describe("spec-676 ac-18: a criterion held red by a silent test name clears", () => {
  it("reads failing on the board and the AC tab before the prune, verified on both after, and the old row is gone", async () => {
    tagAc(AC18);
    tagAc(AC16);
    const t = await makeTenant("p18");
    const c = await makeCriterion(t);
    await latestRow(t, c.ref, "old/renamed.test.ts::it worked once", "fail", 45);
    await latestRow(t, c.ref, "current.test.ts::it works", "pass", 0);

    const boardBefore = (await aggregateAcHealthForBriefs(t.memexId, [c.briefId])).get(c.briefId)!;
    const tabBefore = await listAcsForBriefWithVerification(t.memexId, c.briefId);
    expect(boardBefore.failing).toBe(1);
    expect(boardBefore.verified).toBe(0);
    expect(tabBefore.map((r) => r.verificationState)).toEqual(["failing"]);

    const run = await runScript();
    expect(run.code).toBe(0);
    expect(run.result.status).toBe("ok");
    expect(run.result.removed.byMemex[t.memexId]).toBe(1);

    const boardAfter = (await aggregateAcHealthForBriefs(t.memexId, [c.briefId])).get(c.briefId)!;
    const tabAfter = await listAcsForBriefWithVerification(t.memexId, c.briefId);
    expect(boardAfter.failing).toBe(0);
    expect(boardAfter.verified).toBe(1);
    expect(tabAfter.map((r) => r.verificationState)).toEqual(["verified"]);
    expect(await namesFor(c.ref)).toEqual(["current.test.ts::it works"]);
  }, 60_000);
});

describe("spec-676 ac-16: what the prune removes, and what it leaves", () => {
  it("leaves every row of a criterion that has had no report in 30 days", async () => {
    tagAc(AC16);
    const t = await makeTenant("p16b");
    const c = await makeCriterion(t);
    await latestRow(t, c.ref, "a.test.ts::one", "fail", 45);
    await latestRow(t, c.ref, "a.test.ts::two", "pass", 45);
    await latestRow(t, c.ref, "a.test.ts::three", "pass", 31);

    const run = await runScript();
    expect(run.result.status).toBe("ok");
    expect(run.result.removed.byMemex[t.memexId]).toBeUndefined();
    expect(await namesFor(c.ref)).toEqual(["a.test.ts::one", "a.test.ts::three", "a.test.ts::two"]);
  }, 60_000);

  it("leaves a row 29 days old even when a sibling is fresh, and removes the 31-day one beside it", async () => {
    tagAc(AC16);
    const t = await makeTenant("p16c");
    const c = await makeCriterion(t);
    await latestRow(t, c.ref, "b.test.ts::29 days", "fail", 29);
    await latestRow(t, c.ref, "b.test.ts::31 days", "fail", 31);
    await latestRow(t, c.ref, "b.test.ts::today", "pass", 0);

    const run = await runScript();
    expect(run.result.status).toBe("ok");
    expect(run.result.removed.byMemex[t.memexId]).toBe(1);
    expect(await namesFor(c.ref)).toEqual(["b.test.ts::29 days", "b.test.ts::today"]);
  }, 60_000);

  it("is per (memex_id, subject_ref): a fresh row on another criterion or in another Memex frees nothing", async () => {
    tagAc(AC16);
    const a = await makeTenant("p16da");
    const b = await makeTenant("p16db");
    const dormant = await makeCriterion(a);
    const otherInA = await makeCriterion(a);
    const inB = await makeCriterion(b);
    await latestRow(a, dormant.ref, "c.test.ts::old", "fail", 45);
    // Fresh, same Memex, different criterion.
    await latestRow(a, otherInA.ref, "c.test.ts::fresh", "pass", 0);
    // Fresh, different Memex, different criterion.
    await latestRow(b, inB.ref, "c.test.ts::fresh", "pass", 0);
    // Fresh, different Memex, the SAME subject_ref string. The primary key allows it (the
    // test name differs), and only the memex_id half of the rule tells the two apart.
    await latestRow(b, dormant.ref, "c.test.ts::fresh under another memex", "pass", 0);

    const run = await runScript();
    expect(run.result.status).toBe("ok");
    expect(run.result.removed.byMemex[a.memexId]).toBeUndefined();
    expect(run.result.removed.byMemex[b.memexId]).toBeUndefined();
    expect(await namesFor(dormant.ref)).toEqual(["c.test.ts::fresh under another memex", "c.test.ts::old"]);
  }, 60_000);

  it("deletes in bounded batches, stops at the per-run ceiling, and the next run finishes the job", async () => {
    tagAc(AC16);
    const t = await makeTenant("p16e");
    const c = await makeCriterion(t);
    for (let i = 0; i < 25; i++) await latestRow(t, c.ref, `worktree-${i}/d.test.ts::it works`, "fail", 40 + i);
    await latestRow(t, c.ref, "d.test.ts::it works", "pass", 0);

    // Batches of 10, at most 2 a run: 20 go, 5 are left for the next run.
    const capped = await runScript([], { PRUNE_BATCH_SIZE: "10", PRUNE_MAX_BATCHES: "2" });
    expect(capped.code).toBe(0);
    expect(capped.result.status).toBe("ok");
    expect(capped.result.batchSize).toBe(10);
    expect(capped.result.maxBatches).toBe(2);
    expect(capped.result.batches).toBe(2);
    expect(capped.result.eligible).toEqual({ total: 25, byMemex: { [t.memexId]: 25 } });
    expect(capped.result.removed).toEqual({ total: 20, byMemex: { [t.memexId]: 20 } });
    expect(capped.result.ceilingReached).toBe(true);
    expect(await namesFor(c.ref)).toHaveLength(6);

    // No ceiling in the way: the remaining 5 go in one short batch.
    const rest = await runScript([], { PRUNE_BATCH_SIZE: "10" });
    expect(rest.result.status).toBe("ok");
    expect(rest.result.removed).toEqual({ total: 5, byMemex: { [t.memexId]: 5 } });
    expect(rest.result.batches).toBe(1);
    expect(rest.result.ceilingReached).toBe(false);
    expect(await namesFor(c.ref)).toEqual(["d.test.ts::it works"]);

    // Idempotent: a run right after a clean one removes nothing.
    const again = await runScript();
    expect(again.result.status).toBe("ok");
    expect(again.result.removed).toEqual({ total: 0, byMemex: {} });
  }, 120_000);

  it("more candidates than one batch are all removed across batches when the ceiling allows", async () => {
    tagAc(AC16);
    const t = await makeTenant("p16e2");
    const c = await makeCriterion(t);
    for (let i = 0; i < 23; i++) await latestRow(t, c.ref, `wt-${i}/e.test.ts::it works`, "error", 60);
    await latestRow(t, c.ref, "e.test.ts::it works", "pass", 1);

    const run = await runScript([], { PRUNE_BATCH_SIZE: "10" });
    expect(run.result.status).toBe("ok");
    expect(run.result.batches).toBe(3);
    expect(run.result.removed).toEqual({ total: 23, byMemex: { [t.memexId]: 23 } });
    expect(run.result.ceilingReached).toBe(false);
    expect(await namesFor(c.ref)).toEqual(["e.test.ts::it works"]);
  }, 60_000);

  it("the batch size and the ceiling can be lowered from the environment, never raised", async () => {
    tagAc(AC16);
    const run = await runScript(["--dry-run"], { PRUNE_BATCH_SIZE: "999999999", PRUNE_MAX_BATCHES: "999999999" });
    expect(run.result.batchSize).toBe(5000);
    expect(run.result.maxBatches).toBe(20);
    expect(run.result.ruleDays).toBe(30);
  }, 60_000);

  it("never waits on a row an emission holds: a locked stale row is skipped, the rest go", async () => {
    tagAc(AC16);
    const t = await makeTenant("p16s");
    const c = await makeCriterion(t);
    await latestRow(t, c.ref, "f.test.ts::held", "fail", 45);
    await latestRow(t, c.ref, "f.test.ts::free", "fail", 45);
    await latestRow(t, c.ref, "f.test.ts::today", "pass", 0);

    const holder = await raw.reserve();
    try {
      await holder`BEGIN`;
      await holder`SELECT 1 FROM test_event_latest WHERE subject_ref = ${c.ref} AND test_identifier = 'f.test.ts::held' FOR UPDATE`;
      const started = Date.now();
      const run = await runScript();
      expect(run.result.status).toBe("ok");
      expect(run.result.removed.byMemex[t.memexId]).toBe(1);
      // The script's lock_timeout is 3 s; it must not have sat behind the held row at all.
      expect(Date.now() - started).toBeLessThan(15_000);
      expect(await namesFor(c.ref)).toEqual(["f.test.ts::held", "f.test.ts::today"]);
    } finally {
      await holder`ROLLBACK`;
      holder.release();
    }
    // With the row released, the next run takes it.
    const next = await runScript();
    expect(next.result.removed.byMemex[t.memexId]).toBe(1);
    expect(await namesFor(c.ref)).toEqual(["f.test.ts::today"]);
  }, 60_000);
});

// ── the record, the log line, dry-run ─────────────────────────────────────────────────

describe("spec-676 ac-17: every run is recorded, and a dry run changes nothing", () => {
  it("dry-run reports the counts a real run then removes, deletes nothing and writes no record", async () => {
    tagAc(AC17);
    const a = await makeTenant("p17fa");
    const b = await makeTenant("p17fb");
    const ca = await makeCriterion(a);
    const cb = await makeCriterion(b);
    for (const n of ["one", "two"]) await latestRow(a, ca.ref, `g.test.ts::${n}`, "fail", 50);
    await latestRow(a, ca.ref, "g.test.ts::today", "pass", 0);
    for (const n of ["one", "two", "three"]) await latestRow(b, cb.ref, `g.test.ts::${n}`, "pass", 90);
    await latestRow(b, cb.ref, "g.test.ts::today", "pass", 2);

    const [{ n: recordsBefore }] = await raw`SELECT count(*)::int AS n FROM test_name_prune_runs`;

    const dry = await runScript(["--dry-run"]);
    expect(dry.code).toBe(0);
    expect(dry.result.status).toBe("ok");
    expect(dry.result.dryRun).toBe(true);
    expect(dry.result.eligible).toEqual({ total: 5, byMemex: { [a.memexId]: 2, [b.memexId]: 3 } });
    expect(dry.result.removed).toEqual({ total: 0, byMemex: {} });
    expect(dry.result.runRecord).toBe("dry_run");
    expect(dry.result.lock.outcome).toBe("not_needed");
    expect(await namesFor(ca.ref)).toHaveLength(3);
    expect(await namesFor(cb.ref)).toHaveLength(4);
    const [{ n: recordsAfterDry }] = await raw`SELECT count(*)::int AS n FROM test_name_prune_runs`;
    expect(recordsAfterDry).toBe(recordsBefore);

    const real = await runScript();
    expect(real.result.dryRun).toBe(false);
    // The same per-Memex counts the dry run reported.
    expect(real.result.removed).toEqual(dry.result.eligible);
    expect(real.result.eligible).toEqual(dry.result.eligible);
    expect(await namesFor(ca.ref)).toEqual(["g.test.ts::today"]);
    expect(await namesFor(cb.ref)).toEqual(["g.test.ts::today"]);
  }, 60_000);

  it("PRUNE_DRY_RUN=1 is a dry run too, and an argument the script does not know deletes nothing", async () => {
    tagAc(AC17);
    const t = await makeTenant("p17d");
    const c = await makeCriterion(t);
    await latestRow(t, c.ref, "k.test.ts::old", "fail", 45);
    await latestRow(t, c.ref, "k.test.ts::today", "pass", 0);

    const viaEnv = await runScript([], { PRUNE_DRY_RUN: "1" });
    expect(viaEnv.result).toMatchObject({ status: "ok", dryRun: true, runRecord: "dry_run" });
    expect(viaEnv.result.eligible!.byMemex[t.memexId]).toBe(1);
    expect(await namesFor(c.ref)).toHaveLength(2);

    // A mistyped flag must never fall through to a real run.
    const typo = await runScript(["--dryrun"]);
    expect(typo.code).toBe(1);
    expect(typo.result).toMatchObject({ status: "failed", reason: "unknown_argument", runRecord: "not_written" });
    expect(typo.result.removed.total).toBe(0);
    expect(await namesFor(c.ref)).toHaveLength(2);

    await runScript(); // leave nothing eligible behind
    expect(await namesFor(c.ref)).toEqual(["k.test.ts::today"]);
  }, 60_000);

  it("a real run writes one durable record and one structured log line, both with per-Memex counts and the rule", async () => {
    tagAc(AC17);
    const a = await makeTenant("p17ga");
    const b = await makeTenant("p17gb");
    const ca = await makeCriterion(a);
    const cb = await makeCriterion(b);
    for (const n of ["one", "two"]) await latestRow(a, ca.ref, `h.test.ts::${n}`, "fail", 50);
    await latestRow(a, ca.ref, "h.test.ts::today", "pass", 0);
    for (const n of ["one", "two", "three"]) await latestRow(b, cb.ref, `h.test.ts::${n}`, "pass", 90);
    await latestRow(b, cb.ref, "h.test.ts::today", "pass", 2);

    const before = Date.now();
    const run = await runScript();
    expect(run.code).toBe(0);

    // ONE structured line, with an event name of its own.
    expect(run.jsonLines).toHaveLength(1);
    expect(run.result.event).toBe(EVENT);
    expect(run.result.status).toBe("ok");
    expect(run.result.ruleDays).toBe(30);
    expect(run.result.removed).toEqual({ total: 5, byMemex: { [a.memexId]: 2, [b.memexId]: 3 } });
    expect(run.result.runRecord).toBe("written");
    expect(run.result.lock).toEqual({ key: LOCK_KEY, outcome: "acquired" });
    // It ran as the narrow role, not as the login that connected.
    expect(run.result.ranAs).toBe(PRUNER_ROLE);
    // The cutoff is the database's clock minus the rule, to the microsecond.
    expect(Date.parse(run.result.dbNow!) - Date.parse(run.result.cutoff!)).toBe(30 * DAY);
    // Ids only [per std-31]: no namespace slug, Spec handle or test name reaches the line.
    expect(run.stdout).not.toContain(a.namespaceSlug);
    expect(run.stdout).not.toContain(b.namespaceSlug);
    expect(run.stdout).not.toContain("h.test.ts");

    // The durable record: when, the rule, and rows removed per Memex.
    const [rec] = await raw`
      SELECT status, rule_days, removed_total, removed_by_memex, eligible_total, eligible_by_memex, batches, batch_size,
             max_batches, ceiling_reached, ran_as, error,
             (extract(epoch FROM started_at) * 1000)::float8 AS started_ms,
             (extract(epoch FROM finished_at) * 1000)::float8 AS finished_ms,
             (extract(epoch FROM cutoff) * 1000)::float8 AS cutoff_ms
      FROM test_name_prune_runs WHERE id = ${run.result.runId}`;
    expect(rec).toBeDefined();
    expect(rec.status).toBe("ok");
    expect(rec.rule_days).toBe(30);
    expect(rec.removed_total).toBe(5);
    expect(rec.removed_by_memex).toEqual({ [a.memexId]: 2, [b.memexId]: 3 });
    expect(rec.eligible_total).toBe(5);
    expect(rec.eligible_by_memex).toEqual({ [a.memexId]: 2, [b.memexId]: 3 });
    expect(rec.batches).toBe(1);
    expect(rec.batch_size).toBe(5000);
    expect(rec.max_batches).toBe(20);
    expect(rec.ceiling_reached).toBe(false);
    expect(rec.ran_as).toBe(PRUNER_ROLE);
    expect(rec.error).toBeNull();
    expect(Number(rec.started_ms)).toBeGreaterThan(before - 60_000);
    expect(Number(rec.finished_ms)).toBeGreaterThanOrEqual(Number(rec.started_ms));
    expect(Math.round(Number(rec.started_ms) - Number(rec.cutoff_ms))).toBe(30 * DAY);
  }, 60_000);

  it("a run that removes nothing still leaves a record", async () => {
    tagAc(AC17);
    const run = await runScript();
    expect(run.result.status).toBe("ok");
    expect(run.result.removed).toEqual({ total: 0, byMemex: {} });
    expect(run.result.runRecord).toBe("written");
    const [rec] = await raw`SELECT status, removed_total, removed_by_memex FROM test_name_prune_runs WHERE id = ${run.result.runId}`;
    expect(rec).toMatchObject({ status: "ok", removed_total: 0, removed_by_memex: {} });
  }, 60_000);

  it("the record of a run stopped at the ceiling says so, with what it removed", async () => {
    tagAc(AC17);
    const t = await makeTenant("p17c");
    const c = await makeCriterion(t);
    for (let i = 0; i < 7; i++) await latestRow(t, c.ref, `wt-${i}/i.test.ts::it works`, "fail", 45);
    await latestRow(t, c.ref, "i.test.ts::it works", "pass", 0);

    const run = await runScript([], { PRUNE_BATCH_SIZE: "3", PRUNE_MAX_BATCHES: "1" });
    expect(run.result.ceilingReached).toBe(true);
    const [rec] = await raw`SELECT status, removed_total, removed_by_memex, eligible_total, ceiling_reached FROM test_name_prune_runs WHERE id = ${run.result.runId}`;
    expect(rec).toMatchObject({
      status: "ok",
      removed_total: 3,
      removed_by_memex: { [t.memexId]: 3 },
      eligible_total: 7,
      ceiling_reached: true,
    });
    await runScript(); // leave nothing eligible behind for the tests below
  }, 60_000);
});

// ── one run at a time, and a narrow role ──────────────────────────────────────────────

describe("spec-676 t-4: the run's guard rails", () => {
  it("stands down without deleting when another session holds the prune lock", async () => {
    tagAc(AC16);
    const t = await makeTenant("p16l");
    const c = await makeCriterion(t);
    await latestRow(t, c.ref, "j.test.ts::old", "fail", 45);
    await latestRow(t, c.ref, "j.test.ts::today", "pass", 0);

    const holder = await raw.reserve();
    try {
      await holder.unsafe(`SELECT pg_advisory_lock(${LOCK_KEY})`);
      const run = await runScript();
      expect(run.code).toBe(0);
      expect(run.result.status).toBe("skipped");
      expect(run.result.lock.outcome).toBe("held_elsewhere");
      expect(run.result.removed.total).toBe(0);
      expect(run.result.runRecord).toBe("not_written");
      expect(await namesFor(c.ref)).toHaveLength(2);
    } finally {
      await holder.unsafe(`SELECT pg_advisory_unlock(${LOCK_KEY})`);
      holder.release();
    }
    const run = await runScript();
    expect(run.result.removed.byMemex[t.memexId]).toBe(1);
  }, 60_000);

  it("the role the job acts as can read and delete summary rows and write the run record, and nothing else", async () => {
    tagAc(AC16);
    const conn = await raw.reserve();
    const denied = async (statement: string) => {
      await conn`SAVEPOINT s`;
      let code: string | undefined;
      try {
        await conn.unsafe(statement);
      } catch (err) {
        code = (err as { code?: string }).code;
      }
      await conn`ROLLBACK TO SAVEPOINT s`;
      return code;
    };
    try {
      await conn`BEGIN`;
      await conn.unsafe(`SET LOCAL ROLE ${PRUNER_ROLE}`);
      // What it needs.
      await conn`SELECT 1 FROM test_event_latest LIMIT 1`;
      await conn`DELETE FROM test_event_latest WHERE false`;
      await conn`SELECT 1 FROM test_name_prune_runs LIMIT 1`;
      // What it must not have (42501 = insufficient_privilege).
      expect(await denied(`UPDATE test_event_latest SET latest_status = 'pass' WHERE false`)).toBe("42501");
      expect(await denied(`INSERT INTO test_event_latest (subject_ref, latest_status, latest_run_at, memex_id) VALUES ('x', 'pass', now(), gen_random_uuid())`)).toBe("42501");
      expect(await denied(`TRUNCATE test_event_latest`)).toBe("42501");
      expect(await denied(`DELETE FROM test_name_prune_runs`)).toBe("42501");
      expect(await denied(`SELECT 1 FROM documents LIMIT 1`)).toBe("42501");
      expect(await denied(`SELECT 1 FROM test_events LIMIT 1`)).toBe("42501");
      expect(await denied(`DELETE FROM acs WHERE false`)).toBe("42501");
      expect(await denied(`CREATE TABLE public.spec676_probe (x int)`)).toBe("42501");
    } finally {
      await conn`ROLLBACK`;
      conn.release();
    }
    const [role] = await raw`
      SELECT rolcanlogin, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb,
             (SELECT count(*)::int FROM pg_class c WHERE c.relowner = r.oid) AS owned,
             (SELECT count(*)::int FROM pg_auth_members m WHERE m.member = r.oid) AS member_of
      FROM pg_roles r WHERE rolname = ${PRUNER_ROLE}`;
    expect(role).toMatchObject({
      rolcanlogin: false,
      rolsuper: false,
      rolbypassrls: false,
      rolcreaterole: false,
      rolcreatedb: false,
      owned: 0,
      member_of: 0,
    });
  }, 60_000);

  it("the request-path role cannot rewrite the run record, and is not a member of the prune role [per std-36]", async () => {
    tagAc(AC17);
    const [row] = await raw`
      SELECT has_table_privilege('memex_app', 'public.test_name_prune_runs', 'SELECT') AS can_read,
             has_table_privilege('memex_app', 'public.test_name_prune_runs', 'INSERT') AS can_insert,
             has_table_privilege('memex_app', 'public.test_name_prune_runs', 'UPDATE') AS can_update,
             has_table_privilege('memex_app', 'public.test_name_prune_runs', 'DELETE') AS can_delete,
             pg_has_role('memex_app', ${PRUNER_ROLE}, 'MEMBER') AS is_member`;
    expect(row).toEqual({ can_read: true, can_insert: false, can_update: false, can_delete: false, is_member: false });
  });
});
