// spec-676 t-2 — the board's AC-health read scales with criteria, not with tests.
//
// WHY. On 2026-12-10 the prod API crash-looped on "JavaScript heap out of memory". The
// board's AC-health read (`aggregateAcHealthForBriefs`) pulled every `test_event_latest`
// row of the Memex into Node: 243,411 rows for one tenant, on 3,674 criteria, 100-190 MB
// of heap per read. The parity suites prove the numbers are right; nothing proved the read
// was affordable. This file is the fast, in-process proof (ac-1) and pins the shape of the
// replacement (ac-14, ac-15). Its constrained-heap twin is
// acs-health-small-heap.spec-676.integration.test.ts (ac-4).
//
// DB-backed on purpose: `acHealthRows` is a claim about rows a real query returned, and
// the statement text is captured from the driver, not reconstructed.

import { describe, it, expect, afterAll, beforeAll, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { tagAc } from "@memex-ai-ac/vitest";

// Every statement the driver sends, with its bind parameters, while `capture.on`. Wraps
// the real client (the pattern routes/spec-page-load.perf.test.ts uses) so the query under
// test is the one production runs, observed and not altered.
const capture = vi.hoisted(() => ({ on: false, seen: [] as Array<{ text: string; params: unknown[] }> }));

vi.mock("postgres", async (importOriginal) => {
  const mod = await importOriginal<{ default: typeof import("postgres") }>();
  const real = mod.default;
  const wrap = <T extends object>(target: T): T =>
    new Proxy(target, {
      get(t, prop, receiver) {
        const value = Reflect.get(t, prop, receiver);
        if (prop === "unsafe" && typeof value === "function") {
          return (text: string, params: unknown[] = [], ...rest: unknown[]) => {
            if (capture.on) capture.seen.push({ text, params });
            return (value as (...a: unknown[]) => unknown).call(t, text, params, ...rest);
          };
        }
        if (prop === "begin" && typeof value === "function") {
          return (...args: unknown[]) => {
            const cb = args[args.length - 1] as (tx: object) => unknown;
            const head = args.slice(0, -1);
            return (value as (...a: unknown[]) => unknown).call(t, ...head, (tx: object) => cb(wrap(tx)));
          };
        }
        return value;
      },
    });
  const wrapped = ((...args: Parameters<typeof real>) => wrap(real(...args))) as unknown as typeof real;
  Object.assign(wrapped, real);
  return { ...mod, default: wrapped };
});

import { eq } from "drizzle-orm";
import { db } from "../db/connection.js";
import { documents, acs, testEventLatest, memexes, namespaces } from "../db/schema.js";
import { createDocDraft, listDocs } from "./documents.js";
import { createAc } from "./acs.js";
import { makeTestMemex } from "./test-helpers.js";
import { startListTiming } from "../observability/docs-list-timing.js";

const SPEC = "mindset-prod/memex-building-itself/specs/spec-676";
const AC_ROWS_BOUND = `${SPEC}/acs/ac-1`;
const AC_QUERY_SHAPE = `${SPEC}/acs/ac-14`;
const AC_ONE_DERIVATION = `${SPEC}/acs/ac-15`;

const SPECS = 3;
const ACS_PER_SPEC = 4;
const TESTS_PER_AC = 50;
const ACTIVE_CRITERIA = SPECS * ACS_PER_SPEC;

let memexId: string;
const docIds: string[] = [];

beforeAll(async () => {
  memexId = await makeTestMemex("s676b");
  const [slugs] = await db
    .select({ memex: memexes.slug, namespace: namespaces.slug })
    .from(memexes)
    .innerJoin(namespaces, eq(memexes.namespaceId, namespaces.id))
    .where(eq(memexes.id, memexId))
    .limit(1);

  const now = Date.now();
  const rows: Array<typeof testEventLatest.$inferInsert> = [];
  for (let s = 0; s < SPECS; s++) {
    const doc = await createDocDraft(memexId, `bounded read ${s}`, "purpose", "spec");
    docIds.push(doc.id);
    for (let a = 0; a < ACS_PER_SPEC; a++) {
      const ac = await createAc({ memexId, briefId: doc.id, kind: "scope", statement: `criterion ${s}.${a}` });
      const subjectRef = `${slugs.namespace}/${slugs.memex}/specs/${doc.handle}/acs/ac-${ac.seq}`;
      for (let t = 0; t < TESTS_PER_AC; t++) {
        rows.push({
          subjectRef,
          // Shaped like the names that filled the table: a long path that differs per run.
          testIdentifier: `/synthetic/worktrees/session-${t}/packages/example/src/feature-${a}.test.ts::case ${t}`,
          // One failing test on the first criterion of each Spec, so the read has both
          // kinds of evidence to reduce.
          latestStatus: a === 0 && t === 0 ? "fail" : "pass",
          latestRunAt: new Date(now - t * 1000),
          runCount: 1,
          memexId,
        });
      }
    }
  }
  await db.insert(testEventLatest).values(rows);
}, 60_000);

afterAll(async () => {
  await db.delete(testEventLatest).where(eq(testEventLatest.memexId, memexId)).catch(() => {});
  for (const id of docIds) {
    await db.delete(acs).where(eq(acs.briefId, id)).catch(() => {});
    await db.delete(documents).where(eq(documents.id, id)).catch(() => {});
  }
});

/** The board read, with every statement it sent that touches test_event_latest. */
async function boardRead() {
  const timing = startListTiming();
  capture.seen.length = 0;
  capture.on = true;
  let docs;
  try {
    docs = await listDocs(memexId, { docType: "spec", includeAcHealth: true, timing });
  } finally {
    capture.on = false;
  }
  const latestReads = capture.seen.filter((q) => /"test_event_latest"/.test(q.text));
  return { docs, snap: timing.finish(), latestReads };
}

describe("spec-676: the board AC-health read is bounded by criteria", () => {
  it("fetches no more rows than there are active criteria on the page, with 50 tests per criterion (ac-1)", async () => {
    tagAc(AC_ROWS_BOUND);
    const { docs, snap } = await boardRead();

    // The fixture is what the claim is about: every criterion is covered by 50 tests.
    const health = docs.filter((d) => docIds.includes(d.id)).map((d) => d.acHealth);
    expect(health).toHaveLength(SPECS);
    for (const h of health) {
      expect(h).toMatchObject({ totalActive: ACS_PER_SPEC, covered: ACS_PER_SPEC, failing: 1, verified: ACS_PER_SPEC - 1 });
    }

    // Before spec-676 this was ACTIVE_CRITERIA * TESTS_PER_AC (600).
    expect(snap.counts.acHealthRows).toBeGreaterThan(0);
    expect(snap.counts.acHealthRows).toBeLessThanOrEqual(ACTIVE_CRITERIA);
    // And the bytes follow the rows: no test name crosses to Node.
    expect(snap.counts.acHealthBytes).toBeLessThan(ACTIVE_CRITERIA * 200);
  });

  it("reads test_event_latest once, grouped per criterion, with memex_id as the only bind parameter and no test_identifier (ac-14)", async () => {
    tagAc(AC_QUERY_SHAPE);
    const { latestReads } = await boardRead();

    expect(latestReads).toHaveLength(1);
    const [read] = latestReads;
    expect(read.params).toEqual([memexId]);
    expect(read.text).toMatch(/where\s+"test_event_latest"\."memex_id"\s*=\s*\$1/i);
    expect(read.text).toMatch(/group by\s+"test_event_latest"\."subject_ref"/i);
    expect(read.text).not.toMatch(/test_identifier/);
    expect(read.text).not.toMatch(/\$2/);
  });

  it("derives state through verificationStateForAc, never a second copy of the rules (ac-15)", () => {
    tagAc(AC_ONE_DERIVATION);
    // A source scan, and said so [as ac-health-bind-shape.regression.test.ts does]: the
    // behavioural half is the parity suite (acs-health-parity.spec-676.integration.test.ts),
    // which cannot tell "calls the shared helper" from "a copy that agrees today".
    const text = readFileSync(resolve(import.meta.dirname, "acs.ts"), "utf8");
    const start = text.indexOf("export async function aggregateAcHealthForBriefs");
    expect(start).toBeGreaterThan(-1);
    const after = text.indexOf("\nexport ", start + 1);
    const body = text.slice(start, after > -1 ? after : undefined);
    expect(body.length).toBeGreaterThan(1000);

    const code = body
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n");
    expect(code.match(/verificationStateForAc\(/g) ?? []).toHaveLength(1);
    // The rules live in the helper: the aggregator does not call the inner derivation
    // directly, compare against the stale threshold, or filter on statement_changed_at.
    expect(code).not.toMatch(/deriveVerificationState\(/);
    expect(code).not.toMatch(/evidenceForCurrentStatement\(/);
    expect(code).not.toMatch(/STALE_THRESHOLD_DAYS/);
    expect(code).not.toMatch(/statement_changed_at/);
    // And it never receives per-test rows to derive from.
    expect(code).not.toMatch(/testEventLatest\.testIdentifier/);
  });
});
