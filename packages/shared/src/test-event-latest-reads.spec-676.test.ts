// spec-676 t-2 (ac-5): the vitest twin of `make check-test-event-latest-reads`.
//
// On 2026-12-10 the Specs board read every `test_event_latest` row of a tenant into Node
// (243,411 rows, 100-190 MB of heap a read) and the prod API crash-looped. The read is now
// one row per criterion. This guard fails when any server read returns per-test rows of
// that table scoped by `memex_id` only. `make check` runs in no CI job, so this suite,
// offline and a required CI job, drives the SAME function [per std-2's twin-guard pattern].
//
// Each form is proven on a fixture first, including the two ways a scan goes green without
// looking: a reader it was told to expect and cannot find, and a reader nobody listed.
import { tagAc } from '@memex-ai-ac/vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { KNOWN_READERS, findTenantWideTestReads } from '../../../scripts/ci/check-test-event-latest-reads.mjs';

const AC = 'mindset-prod/memex-building-itself/specs/spec-676/acs/ac-5';
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SRC = 'packages/server/src';

let root: string | undefined;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

function repo(files: Record<string, string>): string {
  root = mkdtempSync(join(tmpdir(), 'latest-reads-'));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

/** The read that took prod down, as it was written. */
const TENANT_WIDE = `
export async function boardHealth(memexId: string) {
  // .where(eq(testEventLatest.subjectRef, ref)) in a comment narrows nothing
  return db
    .select({
      subjectRef: testEventLatest.subjectRef,
      testIdentifier: testEventLatest.testIdentifier,
      latestStatus: testEventLatest.latestStatus,
    })
    .from(testEventLatest)
    .where(eq(testEventLatest.memexId, memexId));
}`;

const tripped = (findings: string[]) =>
  findings.filter((f) => f.includes('scoped by memex_id only')).map((f) => f.split(':')[0]);

describe('check-test-event-latest-reads: a tenant-wide per-test read is caught, naming the file', () => {
  it('the query-builder form, a select of every column, an unfiltered read, and raw SQL', () => {
    tagAc(AC);
    const out = findTenantWideTestReads(
      repo({
        [`${SRC}/services/a.ts`]: TENANT_WIDE,
        [`${SRC}/services/b.ts`]:
          'export const everyColumn = async (memexId: string) =>\n  db.select().from(testEventLatest).where(and(eq(testEventLatest.memexId, memexId)));',
        [`${SRC}/services/c.ts`]:
          'export function unfiltered() {\n  return db.select({ t: testEventLatest.testIdentifier }).from(testEventLatest);\n}',
        [`${SRC}/services/d.ts`]:
          'export function raw(memexId: string) {\n  return db.execute(sql`SELECT subject_ref, test_identifier, latest_status FROM test_event_latest WHERE memex_id = ${memexId}`);\n}',
        [`${SRC}/routes/e.ts`]:
          'export function joined(memexId: string) {\n  return db.select({ t: testEventLatest.testIdentifier }).from(testEventLatest)\n    .innerJoin(memexes, eq(memexes.id, testEventLatest.memexId)).where(eq(memexes.id, memexId));\n}',
      }),
      [],
    );
    expect(tripped(out.findings).sort()).toEqual(
      ['routes/e.ts', 'services/a.ts', 'services/b.ts', 'services/c.ts', 'services/d.ts'].map((f) => `${SRC}/${f}`),
    );
    expect(out.findings.find((f) => f.startsWith(`${SRC}/services/a.ts:`))).toContain('boardHealth reads per-test rows');
  });

  it('reads scoped to named criteria, per-criterion aggregates, writes and tests are allowed', () => {
    tagAc(AC);
    const known = [
      `${SRC}/services/a.ts#oneCriterion`,
      `${SRC}/services/b.ts#refList`,
      `${SRC}/services/c.ts#perCriterion`,
      `${SRC}/services/d.ts#newest`,
      `${SRC}/services/e.ts#rawScoped (raw)`,
      `${SRC}/services/f.ts#rawAggregate (raw)`,
    ];
    const out = findTenantWideTestReads(
      repo({
        [`${SRC}/services/a.ts`]:
          'export function oneCriterion(memexId: string, ref: string) {\n  return db.select({ t: testEventLatest.testIdentifier }).from(testEventLatest)\n    .where(and(eq(testEventLatest.memexId, memexId), eq(testEventLatest.subjectRef, ref)));\n}',
        [`${SRC}/services/b.ts`]:
          'export function refList(memexId: string, refs: string[]) {\n  return db.select({ t: testEventLatest.testIdentifier }).from(testEventLatest)\n    .where(and(eq(testEventLatest.memexId, memexId), sql`${testEventLatest.subjectRef} = ANY(${sql.param(refs)}::text[])`));\n}',
        // The shape spec-676 moved the board read to: tenant-wide, but one row per criterion.
        [`${SRC}/services/c.ts`]:
          'export function perCriterion(memexId: string) {\n  return db.select({ ref: testEventLatest.subjectRef, n: sql<number>`count(*)::int` }).from(testEventLatest)\n    .where(eq(testEventLatest.memexId, memexId)).groupBy(testEventLatest.subjectRef);\n}',
        [`${SRC}/services/d.ts`]:
          'export function newest(memexId: string) {\n  return db.select({ at: testEventLatest.latestRunAt }).from(testEventLatest)\n    .where(eq(testEventLatest.memexId, memexId)).limit(1);\n}',
        [`${SRC}/services/e.ts`]:
          'export function rawScoped(ref: string) {\n  return db.execute(sql`WITH s AS (SELECT test_identifier AS tid FROM test_event_latest WHERE subject_ref = ${ref}) SELECT tid FROM s`);\n}',
        [`${SRC}/services/f.ts`]:
          'export function rawAggregate(memexId: string) {\n  return db.execute(sql`SELECT subject_ref, count(*) FROM test_event_latest WHERE memex_id = ${memexId} GROUP BY subject_ref`);\n}',
        // Writes are not reads.
        [`${SRC}/services/g.ts`]:
          'export function prune(memexId: string) {\n  return Promise.all([\n    db.delete(testEventLatest).where(eq(testEventLatest.memexId, memexId)),\n    db.execute(sql`DELETE FROM test_event_latest WHERE memex_id = ${memexId}`),\n  ]);\n}',
        // Tests and other packages are out of scope.
        [`${SRC}/services/h.test.ts`]: TENANT_WIDE,
        'packages/extractor/src/i.ts': TENANT_WIDE,
      }),
      known,
    );
    expect(out.findings).toEqual([]);
    expect(out.readers.sort()).toEqual([...known].sort());
  });
});

describe('check-test-event-latest-reads proves it looked', () => {
  it('fails when a reader it expects is not found, so a rename cannot turn it green', () => {
    tagAc(AC);
    // The table object was renamed in the source: the scan sees no read at all.
    const out = findTenantWideTestReads(
      repo({ [`${SRC}/services/a.ts`]: TENANT_WIDE.replaceAll('testEventLatest', 'latestByTest') }),
      [`${SRC}/services/a.ts#boardHealth`],
    );
    expect(out.readers).toEqual([]);
    expect(out.findings).toHaveLength(1);
    expect(out.findings[0]).toContain(`${SRC}/services/a.ts#boardHealth: listed in KNOWN_READERS but not found`);
  });

  it('fails on a reader nobody listed, so the inventory cannot fall behind the code', () => {
    tagAc(AC);
    const out = findTenantWideTestReads(
      repo({
        [`${SRC}/services/a.ts`]:
          'export function fresh(ref: string) {\n  return db.select({ s: testEventLatest.latestStatus }).from(testEventLatest).where(eq(testEventLatest.subjectRef, ref));\n}',
      }),
      [],
    );
    expect(out.findings).toHaveLength(1);
    expect(out.findings[0]).toContain(`add "${SRC}/services/a.ts#fresh"`);
  });
});

describe('check-test-event-latest-reads on the real tree', () => {
  it('finds every known reader, the board read among them, and none is tenant-wide per test', () => {
    tagAc(AC);
    const out = findTenantWideTestReads(REPO_ROOT);
    expect(out.scanned).toBeGreaterThan(300);
    expect(KNOWN_READERS).toContain(`${SRC}/services/acs.ts#aggregateAcHealthForBriefs`);
    expect(KNOWN_READERS.length).toBeGreaterThanOrEqual(11);
    expect([...out.readers].sort()).toEqual([...KNOWN_READERS].sort());
    expect(out.findings).toEqual([]);
  });
});
