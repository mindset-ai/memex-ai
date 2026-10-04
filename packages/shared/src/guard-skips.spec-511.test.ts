// spec-511 t-4 (dec-5, ac-15): the vitest twin of `make check-guard-skips`.
//
// `make check` runs in no CI job and `.husky/pre-push` does not run it, so the
// offline lane alone would never see a PR. This suite is offline and a required
// CI job, and drives the SAME function [per std-2's twin-guard pattern].
//
// The scan is proven against fixtures first: a scan proven only against the real
// tree is indistinguishable from a scan that searches nothing.
import { tagAc } from '@memex-ai-ac/vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { GUARD_FILES, findGuardSkips } from '../../../scripts/ci/check-guard-skips.mjs';

const AC_GUARD_SKIPS = 'mindset-prod/memex-building-itself/specs/spec-511/acs/ac-15';
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

let fixtureRoot: string | undefined;

function fixture(files: Record<string, string>): string {
  fixtureRoot = mkdtempSync(join(tmpdir(), 'guard-skips-'));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(fixtureRoot, path)), { recursive: true });
    writeFileSync(join(fixtureRoot, path), body);
  }
  return fixtureRoot;
}

afterEach(() => {
  if (fixtureRoot) rmSync(fixtureRoot, { recursive: true, force: true });
  fixtureRoot = undefined;
});

describe('tool-surface guards cannot be skipped (spec-511 ac-15)', () => {
  it('a clean guard passes: a skip named in a comment or a string is not a call', () => {
    tagAc(AC_GUARD_SKIPS);
    const root = fixture({
      'g.test.ts': [
        '// the old guard was it.skip-ed',
        "it('counts', () => {});",
        '/* describe.skip( */',
        "const text = 'it.skip(\\'x\\')';",
        "it('options off', { skip: false }, () => {});",
      ].join('\n'),
    });
    expect(findGuardSkips(root, ['g.test.ts'])).toEqual([]);
  });

  it('a "/*" inside a string does not hide the real skip after it', () => {
    tagAc(AC_GUARD_SKIPS);
    // #771 review: a regex comment-stripper read this string as an opening block
    // comment and swallowed every test below it.
    const root = fixture({
      'g.test.ts': ['const OPEN = "/*";', "it('a', () => {});", "it.skip('b', () => {});"].join('\n'),
    });
    expect(findGuardSkips(root, ['g.test.ts'])).toEqual([expect.stringContaining('g.test.ts:3: `it.skip`')]);
  });

  it.each([
    ["it.skip('x', () => {})", 'it.skip'],
    ["describe.skip('x', () => {})", 'describe.skip'],
    ["it.todo('x')", 'it.todo'],
    ["test.only('x', () => {})", 'test.only'],
    ["describe.skipIf(!db)('x', () => {})", 'describe.skipIf'],
    ["xit('x', () => {})", 'xit('],
    ["xdescribe('x', () => {})", 'xdescribe('],
    ["it.fails('x', () => {})", 'it.fails'],
    ["test.concurrent.skip('x', () => {})", 'test.concurrent.skip'],
    ["it('x', { skip: true }, () => {})", '{ skip }'],
    ["it('x', { only: true }, () => {})", '{ only }'],
    ["it('x', (ctx) => { ctx.skip(); })", 'ctx.skip'],
  ])('flags %s, naming the file and line', (code, marker) => {
    tagAc(AC_GUARD_SKIPS);
    const root = fixture({ 'g.test.ts': `import x from 'y';\n${code}\n` });

    const findings = findGuardSkips(root, ['g.test.ts']);

    expect(findings).toHaveLength(1);
    expect(findings[0]).toContain('g.test.ts:2:');
    expect(findings[0]).toContain(marker);
  });

  it('a listed guard that no longer exists fails instead of dropping out', () => {
    tagAc(AC_GUARD_SKIPS);
    const root = fixture({});
    const findings = findGuardSkips(root, ['renamed.test.ts']);
    expect(findings).toEqual([expect.stringContaining('renamed.test.ts: guard file is missing')]);
  });

  it('the real guards carry no marker, and the count guard is among them', () => {
    tagAc(AC_GUARD_SKIPS);
    expect(GUARD_FILES).toContain('packages/shared/src/tool-ceiling.spec-511.test.ts');
    // This file is the only lane CI runs, so it guards itself too.
    expect(GUARD_FILES).toContain('packages/shared/src/guard-skips.spec-511.test.ts');
    expect(findGuardSkips(REPO_ROOT)).toEqual([]);
  });

  it('make check and the CI shared job both run the same script', () => {
    tagAc(AC_GUARD_SKIPS);
    const makefile = readFileSync(join(REPO_ROOT, 'Makefile'), 'utf8');
    expect(makefile).toMatch(/^check:.*\bcheck-guard-skips\b/m);
    expect(makefile).toContain('node scripts/ci/check-guard-skips.mjs');
    // The plain CI step is what an it.skip in THIS file cannot silence.
    const workflow = readFileSync(join(REPO_ROOT, '.github/workflows/test.yml'), 'utf8');
    // Bound the slice at the NEXT job header, whatever it is called: a missing
    // end index would run to end-of-file and accept a step moved to a later job.
    const start = workflow.indexOf('\n  shared:');
    expect(start, 'the shared job is missing from test.yml').toBeGreaterThan(-1);
    const next = workflow.slice(start + 1).search(/\n  [a-z][\w-]*:\n/);
    const sharedJob = next === -1 ? workflow.slice(start) : workflow.slice(start, start + 1 + next);
    expect(sharedJob).toContain('run: node scripts/ci/check-guard-skips.mjs');
  });
});
