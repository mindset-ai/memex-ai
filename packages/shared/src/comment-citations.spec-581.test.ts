// spec-581: the vitest twin of `make check-comment-citations`.
//
// A comment that cites a file must point at a file that exists. `make check` runs
// in no CI job and `.husky/pre-push` does not run it, so this suite (offline, in
// the required `shared` job) drives the SAME function [per std-2's twin-guard
// pattern], and the plain CI step beside check-guard-skips is the second lane.
//
// Every rule is proven against fixtures first: a scan proven only against the
// real tree is indistinguishable from a scan that searches nothing.
import { tagAc } from '@memex-ai-ac/vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { findDanglingCitations, summarize } from '../../../scripts/ci/check-comment-citations.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-581/acs/ac-${n}`;

let fixtureRoot: string | undefined;

/** Writes the files and returns the root plus the tracked-file list the scan sees. */
function fixture(files: Record<string, string>): { root: string; files: string[] } {
  fixtureRoot = mkdtempSync(join(tmpdir(), 'comment-citations-'));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(fixtureRoot, path)), { recursive: true });
    writeFileSync(join(fixtureRoot, path), body);
  }
  return { root: fixtureRoot, files: Object.keys(files) };
}

/** Scan a fixture with an empty allow-list unless one is given. */
function scan(files: Record<string, string>, allowList: unknown[] = []) {
  const f = fixture(files);
  return findDanglingCitations(f.root, { files: f.files, allowList });
}

afterEach(() => {
  if (fixtureRoot) rmSync(fixtureRoot, { recursive: true, force: true });
  fixtureRoot = undefined;
});

describe('dangling citations fail (spec-581 dec-3)', () => {
  it('a cited path that matches no tracked file is reported with file, line and path', () => {
    tagAc(AC(8));
    const { findings } = scan({
      'packages/a/src/x.ts': ['const one = 1;', '// covered by packages/a/src/gone.test.ts', 'export {};'].join('\n'),
    });
    expect(findings).toEqual([expect.stringMatching(/packages\/a\/src\/x\.ts:2: .*gone\.test\.ts.*dangling/)]);
  });

  it('a bare basename that exists nowhere is dangling', () => {
    tagAc(AC(8));
    const { findings } = scan({ 'a.ts': '// see nowhere.regression.test.ts\n' });
    expect(findings).toEqual([expect.stringContaining('nowhere.regression.test.ts')]);
  });

  it.each([
    ['the last line of a block', 'function f() {\n  run();\n  // see gone-a.ts\n}\n'],
    ['between } and else', 'if (x) {\n  a();\n} /* see gone-a.ts */ else {\n  b();\n}\n'],
    ['an empty body', 'function f() {\n  // see gone-a.ts\n}\n'],
    ['the end of the file', 'export const x = 1;\n// see gone-a.ts\n'],
    ['inside an object literal', 'const o = {\n  a: 1,\n  // see gone-a.ts\n};\n'],
    ['inside JSX', 'const v = (\n  <div>\n    {/* see gone-a.ts */}\n  </div>\n);\n'],
  ])('a comment at %s is read', (_label, code) => {
    tagAc(AC(8));
    const { findings } = scan({ 'a.tsx': code });
    expect(findings).toEqual([expect.stringContaining('gone-a.ts')]);
  });

  it('reports the line of the citation inside a multi-line block comment', () => {
    tagAc(AC(8));
    const { findings } = scan({ 'a.ts': ['/**', ' * first line', ' * see gone.md', ' */', 'export {};'].join('\n') });
    expect(findings).toEqual([expect.stringContaining('a.ts:3:')]);
  });
});

describe('accepted citation forms resolve (spec-581 dec-3, ac-9)', () => {
  it.each([
    ['a `.js` specifier for a `.ts` file', 'packages/a/src/h/acs.ts', '// mirrors ./shared.js', 'packages/a/src/h/shared.ts'],
    ['a `.js` specifier for a `.tsx` file', 'packages/a/src/x.ts', '// see ./View.js', 'packages/a/src/View.tsx'],
    ['an @memex/<pkg>/ alias', 'packages/b/src/x.ts', '// mirrors @memex/a/scaffold.ts', 'packages/a/src/scaffold.ts'],
    ['a repo-root path', 'packages/b/src/x.ts', '// see packages/a/src/deep/thing.ts', 'packages/a/src/deep/thing.ts'],
    ['a path relative to the citing directory', 'packages/a/src/d/x.ts', '// see ../e/y.ts', 'packages/a/src/e/y.ts'],
    ['a path relative to the package src/', 'packages/a/src/d/x.ts', '// see services/issues.js', 'packages/a/src/services/issues.ts'],
    ['a path relative to the package root', 'packages/a/src/d/x.ts', '// see scripts/run.mjs', 'packages/a/scripts/run.mjs'],
    ['a path suffix found anywhere', 'x.ts', '// see handlers/acs.ts', 'packages/a/src/agent/handlers/acs.ts'],
  ])('%s', (_label, citing, comment, target) => {
    tagAc(AC(9));
    const { findings, checked } = scan({ [citing]: `${comment}\nexport {};\n`, [target]: 'export {};\n' });
    expect(findings).toEqual([]);
    expect(checked).toBe(1);
  });

  it('a bare basename that matches several files resolves (no ambiguity rule)', () => {
    tagAc(AC(9));
    const { findings, checked } = scan({
      'x.ts': '// see acs.ts\n',
      'packages/a/src/routes/acs.ts': '',
      'packages/a/src/services/acs.ts': '',
    });
    expect(findings).toEqual([]);
    expect(checked).toBe(1);
  });
});

describe('tokens that are not citations are skipped (spec-581 dec-3, ac-10)', () => {
  it.each([
    ['a URL', '// https://example.com/docs/missing.md'],
    ['an angle placeholder', '// agent/phases/<phase>/missing.md'],
    ['a brace placeholder', '// {a,b}/missing.ts'],
    ['a glob', '// **/*.test.ts'],
    ['a bare extension', '// every .d.ts and .regression.test.ts file'],
    ['a method call', '// returns res.json() unchanged'],
    ['an absolute path', '// reads ~/.claude/missing.json and /.memex/checkout.json'],
    ['an elided path', '// packages/ui/.../missing.ts'],
    ['a node_modules path', '// node_modules/postgres/src/index.js'],
    ['a dist path', '// dist/routes/test-events.js'],
    ['an a.ts/b.ts alternation list', '// schema.ts/roles.ts'],
    ['a declared external name', '// writes SKILL.md and settings.json'],
    ['a declared external path', '// writes .vscode/mcp.json and .github/copilot-instructions.md'],
    ['a SKILL.md variant', '// a non-SKILL.md file, a reusable-SKILL.md, a Skill.md'],
    ['a library named like a file', '// the way Node.js does it, via postgres.js, pixi.js, PIXI.js and Stripe.js'],
    ['the extension written as a noun', '// The d.ts carries the inferred types'],
  ])('%s', (_label, comment) => {
    tagAc(AC(10));
    // The second line's citation keeps the count above zero, so a skipped token is the
    // only way this can come back clean.
    const { findings, checked } = scan({ 'a.ts': `${comment}\n// see real.ts\n`, 'real.ts': '' });
    expect(findings).toEqual([]);
    expect(checked).toBe(1);
  });

  it('path-shaped text in a string literal is not a comment', () => {
    tagAc(AC(10));
    const { findings } = scan({
      'a.ts': ["const s = '// see missing.ts';", 'const t = "/* missing.md */";', '// see real.ts'].join('\n'),
      'real.ts': '',
    });
    expect(findings).toEqual([]);
  });

  it('a regex literal containing // does not open a comment', () => {
    tagAc(AC(10));
    const { findings } = scan({ 'a.ts': ['const r = /https?:\\/\\/x/; // see real.ts', 'export {};'].join('\n'), 'real.ts': '' });
    expect(findings).toEqual([]);
  });
});

describe('retired files (spec-581 dec-2, ac-7)', () => {
  it('a citation whose target exists only as .ORPHAN fails with its own message', () => {
    tagAc(AC(7));
    const { findings } = scan({ 'a.ts': '// read from phases/build/mcp-footer.md\n', 'phases/build/mcp-footer.md.ORPHAN': '' });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toContain('retired (.ORPHAN)');
    expect(findings[0]).not.toContain('dangling');
  });
});

describe('deliberate history markers (spec-581 dec-5)', () => {
  it.each(['(retired)', '(deleted)'])('a missing path followed by %s is history, not a finding', (marker) => {
    tagAc(AC(14));
    const { findings } = scan({ 'a.ts': `// the \`old-footer.md\` ${marker} files this module used to read\n// see real.ts\n`, 'real.ts': '' });
    expect(findings).toEqual([]);
  });

  it('an .ORPHAN target may carry the marker', () => {
    tagAc(AC(14));
    const { findings } = scan({ 'a.ts': '// mcp-footer.md (retired)\n// see real.ts\n', 'mcp-footer.md.ORPHAN': '', 'real.ts': '' });
    expect(findings).toEqual([]);
  });

  it('a marked path that still exists as a live file fails: the marker cannot lie', () => {
    tagAc(AC(15));
    const { findings } = scan({ 'a.ts': '// alive.ts (deleted)\n', 'alive.ts': '' });
    expect(findings).toEqual([expect.stringMatching(/a\.ts:1: .*alive\.ts.*marked \(deleted\) but exists/)]);
  });
});

describe('the allow-list is reasoned and shrink-only (spec-581 dec-1)', () => {
  it('an entry with a reason suppresses its dangling citation', () => {
    tagAc(AC(5));
    const { findings } = scan({ 'a.ts': '// see example.sh\n' }, [{ file: 'a.ts', cited: 'example.sh', reason: 'names a file in a fixture' }]);
    expect(findings).toEqual([]);
  });

  it.each([[{ file: 'a.ts', cited: 'example.sh' }], [{ file: 'a.ts', cited: 'example.sh', reason: '  ' }]])(
    'an entry without a reason is a finding naming it',
    (entry) => {
      tagAc(AC(5));
      const { findings } = scan({ 'a.ts': '// see example.sh\n' }, [entry]);
      expect(findings).toEqual([expect.stringMatching(/allow-list.*a\.ts.*example\.sh.*reason/)]);
    },
  );

  it('an entry whose citation now resolves is stale', () => {
    tagAc(AC(6));
    const { findings } = scan({ 'a.ts': '// see example.sh\n', 'example.sh': '' }, [
      { file: 'a.ts', cited: 'example.sh', reason: 'was a fixture name' },
    ]);
    expect(findings).toEqual([expect.stringMatching(/allow-list.*a\.ts.*example\.sh.*stale/)]);
  });

  it('an entry whose citing comment is gone is stale', () => {
    tagAc(AC(6));
    const { findings } = scan({ 'a.ts': '// see real.ts\n', 'real.ts': '' }, [
      { file: 'a.ts', cited: 'example.sh', reason: 'was a fixture name' },
    ]);
    expect(findings).toEqual([expect.stringMatching(/allow-list.*a\.ts.*example\.sh.*stale/)]);
  });
});

describe('the real tree (spec-581 t-2)', () => {
  it('every citation in the repository resolves or is a reasoned exception, offline and fast', () => {
    tagAc(AC(3));
    tagAc(AC(4));
    tagAc(AC(13));
    const started = performance.now();
    const { findings, checked } = findDanglingCitations(REPO_ROOT);
    const seconds = (performance.now() - started) / 1000;

    expect(findings).toEqual([]);
    // Non-vacuous: the repository carries thousands of citations; a scan that
    // found a handful has stopped reading comments.
    expect(checked).toBeGreaterThan(1000);
    // Pure file reads + `git ls-files`: no database, no network. Generous for CI.
    expect(seconds).toBeLessThan(30);
  }, 60_000);
});

describe('both lanes run the guard (spec-581 dec-4)', () => {
  it('make check and the required CI shared job both run the same script', () => {
    tagAc(AC(12));
    const makefile = readFileSync(join(REPO_ROOT, 'Makefile'), 'utf8');
    expect(makefile).toMatch(/^check:.*\bcheck-comment-citations\b/m);
    expect(makefile).toContain('node scripts/ci/check-comment-citations.mjs');
    // The plain CI step is the lane an it.skip in THIS file cannot silence.
    const workflow = readFileSync(join(REPO_ROOT, '.github/workflows/test.yml'), 'utf8');
    // Bound the slice at the next job header: an unbounded slice would accept
    // a step moved to a later, non-required job.
    const start = workflow.indexOf('\n  shared:');
    expect(start, 'the shared job is missing from test.yml').toBeGreaterThan(-1);
    const next = workflow.slice(start + 1).search(/\n  [a-z][\w-]*:\n/);
    const sharedJob = next === -1 ? workflow.slice(start) : workflow.slice(start, start + 1 + next);
    expect(sharedJob).toContain('run: node scripts/ci/check-comment-citations.mjs');
  });
});

describe('the scan proves it looked, and says what green means (spec-581 dec-3)', () => {
  it('zero citations found is a failure, not a pass', () => {
    tagAc(AC(11));
    const { findings, checked } = scan({ 'a.ts': '// nothing path-shaped here\nexport {};\n' });
    expect(checked).toBe(0);
    expect(findings).toEqual([expect.stringContaining('no citations found')]);
  });

  it('the success summary counts what it checked and states existence, not truth', () => {
    tagAc(AC(11));
    tagAc(AC(2));
    const result = scan({ 'a.ts': '// see real.ts and other.md\n', 'real.ts': '', 'other.md': '' });
    expect(result.findings).toEqual([]);
    const text = summarize(result);
    expect(text).toContain('2 citations');
    expect(text).toMatch(/exist/i);
    expect(text).toMatch(/not.*(says|claims)/i);
  });

  it('the failure summary names each fix the author can make', () => {
    tagAc(AC(2));
    const text = summarize(scan({ 'a.ts': '// see gone.ts\n' }));
    expect(text).toContain('gone.ts');
    expect(text).toMatch(/\(retired\)|\(deleted\)/);
    expect(text).toMatch(/allow-list/);
  });
});
