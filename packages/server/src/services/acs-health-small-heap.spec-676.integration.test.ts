// spec-676 t-2 (ac-4) — the board read against a quarter of a million rows, under a small heap.
//
// WHY. On 2026-12-10 the prod API crash-looped for 3 h 19 min on "JavaScript heap out of
// memory". One tenant held 243,411 `test_event_latest` rows (about 300 characters of
// strings each) on 3,674 criteria, and the board's AC-health read pulled all of them into
// Node: 100-190 MB of heap per read, against a ~256 MB heap. Two reads at once killed a
// fresh process. No test ran the read against a large table, and none ran anything under
// a constrained heap, so the suite stayed green throughout.
//
// WHAT THIS DOES. Seeds one Memex with 250,800 rows shaped like that tenant's, then runs
// the real read (`listDocs` with `includeAcHealth`) four times at once in a CHILD Node
// process started with `--max-old-space-size=256` (services/__test__/ac-health-heap-child.ts).
// A child is the seam because a heap limit cannot be set on the test runner itself.
//
//   • Before spec-676: the child dies with "JavaScript heap out of memory". That is the red.
//   • After: it exits 0 and reports peak growth in the LIVE heap (what the reads hold,
//     measured after a forced collection at every step of every read), for all four reads
//     together, under HEAP_GROWTH_BUDGET_MB. The child's header says why live heap and not
//     plain heapUsed.
//
// COST. The fixture is bulk-inserted with generate_series (about two seconds) into a Memex
// of its own [std-37] and removed afterwards; the child adds a few seconds of start-up.
// The in-process twin, which needs neither, is acs-health-bounded-read.spec-676.integration.test.ts.

import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents, acs, testEventLatest, memexes, namespaces } from "../db/schema.js";
import { makeTestMemex } from "./test-helpers.js";

const AC_SMALL_HEAP = "mindset-prod/memex-building-itself/specs/spec-676/acs/ac-4";

const SPECS = 300;
const ACS_PER_SPEC = 4;
const TESTS_PER_AC = 209;
const CRITERIA = SPECS * ACS_PER_SPEC;
const ROWS = CRITERIA * TESTS_PER_AC; // 250,800
const CONCURRENT_READS = 4;
const HEAP_LIMIT_MB = 256;
/** Peak heap growth allowed for all four reads together (spec-676 Testing, item 1). */
const HEAP_GROWTH_BUDGET_MB = 40;

const PACKAGE_ROOT = resolve(import.meta.dirname, "..", "..");
const CHILD = resolve(import.meta.dirname, "__test__", "ac-health-heap-child.ts");

let memexId: string;
let seededRows = 0;
let seededChars = 0;

beforeAll(async () => {
  memexId = await makeTestMemex("s676h");
  const [slugs] = await db
    .select({ memex: memexes.slug, namespace: namespaces.slug })
    .from(memexes)
    .innerJoin(namespaces, eq(memexes.namespaceId, namespaces.id))
    .where(eq(memexes.id, memexId))
    .limit(1);
  const refPrefix = `${slugs.namespace}/${slugs.memex}`;

  await db.insert(documents).values(
    Array.from({ length: SPECS }, (_, i) => ({
      memexId,
      handle: `spec-${i + 1}`,
      title: `Synthetic Spec ${i + 1}`,
      docType: "spec",
      status: "build",
    })),
  );
  await db.execute(sql`
    INSERT INTO acs (memex_id, brief_id, seq, kind, statement)
    SELECT ${memexId}::uuid, d.id, s, 'scope', 'synthetic criterion ' || s
    FROM documents d CROSS JOIN generate_series(1, ${ACS_PER_SPEC}::int) AS s
    WHERE d.memex_id = ${memexId}::uuid
  `);
  // One row per (criterion, test). The names are shaped like the ones that filled the
  // table: an absolute path with a per-session directory in it, so the same test seen
  // from another worktree is another row. The first test of each Spec's first criterion
  // is failing, so the read has a known answer: 1 failing and 3 verified per Spec.
  await db.execute(sql`
    INSERT INTO test_event_latest (subject_ref, test_identifier, latest_status, latest_run_at, run_count, memex_id)
    SELECT
      ${refPrefix}::text || '/specs/' || d.handle || '/acs/ac-' || a.seq,
      '/synthetic/home/worktrees/session-' || lpad(t::text, 6, '0') || '/'
        || repeat('packages/example/src/deeply/nested/', 5)
        || 'feature-' || a.seq || '.test.ts::the described behaviour holds for case ' || t,
      CASE WHEN a.seq = 1 AND t = 1 THEN 'fail' ELSE 'pass' END,
      now() - make_interval(secs => t),
      1,
      ${memexId}::uuid
    FROM acs a
    JOIN documents d ON d.id = a.brief_id
    CROSS JOIN generate_series(1, ${TESTS_PER_AC}::int) AS t
    WHERE a.memex_id = ${memexId}::uuid
  `);
  const [stats] = (await db.execute(sql`
    SELECT count(*)::int AS n, sum(length(subject_ref) + length(test_identifier))::bigint AS chars
    FROM test_event_latest WHERE memex_id = ${memexId}::uuid
  `)) as unknown as Array<{ n: number; chars: string }>;
  seededRows = stats.n;
  seededChars = Number(stats.chars);
}, 120_000);

afterAll(async () => {
  await db.delete(testEventLatest).where(eq(testEventLatest.memexId, memexId)).catch(() => {});
  await db.delete(acs).where(eq(acs.memexId, memexId)).catch(() => {});
  await db.delete(documents).where(eq(documents.memexId, memexId)).catch(() => {});
}, 120_000);

interface ChildRun {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

function runChild(): Promise<ChildRun> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    AC_HEALTH_HEAP_MEMEX_ID: memexId,
    AC_HEALTH_HEAP_READS: String(CONCURRENT_READS),
  };
  // The heap limit under test is the one on the command line; nothing inherited from the
  // runner may raise it.
  delete env.NODE_OPTIONS;
  const child = spawn(
    process.execPath,
    [`--max-old-space-size=${HEAP_LIMIT_MB}`, "--expose-gc", "--import", "tsx", CHILD],
    { cwd: PACKAGE_ROOT, env, stdio: ["ignore", "pipe", "pipe"] },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (b) => (stdout += b));
  child.stderr.on("data", (b) => (stderr += b));
  return new Promise((resolveRun, reject) => {
    child.on("error", reject);
    child.on("close", (code, signal) => resolveRun({ code, signal, stdout, stderr }));
  });
}

describe("spec-676: four board AC-health reads at once under a 256 MB heap", () => {
  it(`survives ${ROWS.toLocaleString("en")} test_event_latest rows with under ${HEAP_GROWTH_BUDGET_MB} MB of heap growth (ac-4)`, async () => {
    tagAc(AC_SMALL_HEAP);
    // The fixture is the size the claim is about: a quarter of a million rows, about
    // 300 characters of strings each.
    expect(seededRows).toBe(ROWS);
    expect(seededRows).toBeGreaterThanOrEqual(250_000);
    expect(seededChars / seededRows).toBeGreaterThan(280);

    const startedAt = performance.now();
    const run = await runChild();
    const childMs = Math.round(performance.now() - startedAt);
    // Before spec-676: `FATAL ERROR: … JavaScript heap out of memory`, killed by SIGABRT.
    // One compact comparison, so a red run prints the verdict and not V8's native stack.
    const fatal = run.stderr.split(/\r?\n/).filter((l) => /FATAL ERROR|heap out of memory/.test(l));
    const lastLines = run.stderr.split(/\r?\n/).filter((l) => l.trim()).slice(-5);
    expect({
      heapOutOfMemory: /JavaScript heap out of memory/.test(run.stderr),
      code: run.code,
      signal: run.signal,
      stderr: run.code === 0 ? [] : fatal.length > 0 ? fatal : lastLines,
    }).toEqual({ heapOutOfMemory: false, code: 0, signal: null, stderr: [] });

    const lines = run.stdout.split(/\r?\n/).filter((l) => l.trim().startsWith("{"));
    expect(lines, `child stdout:\n${run.stdout}`).toHaveLength(1);
    const report = JSON.parse(lines[0]!) as {
      reads: number;
      heapLimitMb: number;
      baselineMb: number;
      livePeakMb: number;
      growthMb: number;
      rawPeakMb: number;
      elapsedMs: number;
      results: Array<{
        specs: number;
        totalActive: number;
        covered: number;
        failing: number;
        verified: number;
        acHealthRows: number;
      }>;
    };
    // Reported so a run's log carries the measurement, not only the verdict.
    console.log(
      `[spec-676 ac-4] heap limit ${report.heapLimitMb} MB, baseline ${report.baselineMb} MB, ` +
        `live peak ${report.livePeakMb} MB, live growth ${report.growthMb} MB for ${report.reads} concurrent reads ` +
        `(raw heapUsed peak ${report.rawPeakMb} MB incl. uncollected garbage; ` +
        `${report.elapsedMs} ms of reads, ${childMs} ms child wall time, ` +
        `${report.results[0]?.acHealthRows} rows per read)`,
    );

    // The child really ran under the small heap. V8 reports the old-space cap plus its
    // young generation (448 MB on Node 24 for a 256 MB cap); uncapped it would be gigabytes.
    expect(report.heapLimitMb).toBeGreaterThanOrEqual(HEAP_LIMIT_MB);
    expect(report.heapLimitMb).toBeLessThan(HEAP_LIMIT_MB * 2);
    // And it really did the work: every read saw every Spec and every criterion, with the
    // answer the fixture was built to give. A read that returned nothing would use no heap.
    expect(report.results).toHaveLength(CONCURRENT_READS);
    for (const read of report.results) {
      expect(read).toMatchObject({
        specs: SPECS,
        totalActive: CRITERIA,
        covered: CRITERIA,
        failing: SPECS,
        verified: CRITERIA - SPECS,
      });
    }

    expect(report.growthMb).toBeLessThan(HEAP_GROWTH_BUDGET_MB);
  }, 180_000);
});
