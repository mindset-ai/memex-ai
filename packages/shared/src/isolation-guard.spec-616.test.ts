// spec-616 t-4 (dec-3, ac-11): the vitest twin of `make check-isolation`.
//
// dec-3 keeps per-file module isolation on: turning it off is the cheapest speed-up
// on offer and the one that lets a mock or a module-level singleton leak from one
// test file into the next (std-37). `make check` runs in no CI job, so this suite,
// offline and a required CI job, drives the SAME function [per std-2's twin-guard
// pattern]. Each form is proven red on a fixture first: a scan proven only against
// the real tree is indistinguishable from one that searches nothing.
import { tagAc } from '@memex-ai-ac/vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { findIsolationOff } from '../../../scripts/ci/check-isolation.mjs';

const AC = 'mindset-prod/memex-building-itself/specs/spec-616/acs/ac-11';
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

let root: string | undefined;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

/** A fixture repo holding exactly `files` (repo-relative path → contents). */
function repo(files: Record<string, string>): string {
  root = mkdtempSync(join(tmpdir(), 'isolation-guard-'));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

describe('check-isolation: every way to turn isolation off is caught, naming the file', () => {
  it('a vitest config that sets isolate: false', () => {
    tagAc(AC);
    const out = findIsolationOff(repo({ 'packages/x/vitest.config.ts': 'export default { test: { isolate: false } }' }));
    expect(out.findings).toEqual([expect.stringContaining('packages/x/vitest.config.ts:1')]);
  });

  it('a per-pool isolate: false in a second config', () => {
    tagAc(AC);
    const out = findIsolationOff(
      repo({ 'packages/x/vitest.rls.config.ts': 'poolOptions: {\n  forks: { isolate: false },\n}' }),
    );
    expect(out.findings).toEqual([expect.stringContaining('packages/x/vitest.rls.config.ts:2')]);
  });

  it('a package.json test script that passes --no-isolate', () => {
    tagAc(AC);
    const out = findIsolationOff(repo({ 'packages/x/package.json': '{ "scripts": { "test": "vitest run --no-isolate" } }' }));
    expect(out.findings).toEqual([expect.stringContaining('packages/x/package.json:1')]);
  });

  it('a workflow, the Makefile, a hook or a CI script that passes --no-isolate or --isolate=false', () => {
    tagAc(AC);
    const out = findIsolationOff(
      repo({
        '.github/workflows/test.yml': 'run: pnpm exec vitest run --no-isolate',
        Makefile: 'test:\n\tvitest run --isolate=false',
        '.husky/pre-push': 'pnpm vitest --isolate false',
        'scripts/ci/runner.mjs': 'const cmd = "vitest run --no-isolate";',
      }),
    );
    expect(out.findings.map((f: string) => f.split(':')[0]).sort()).toEqual([
      '.github/workflows/test.yml',
      '.husky/pre-push',
      'Makefile',
      'scripts/ci/runner.mjs',
    ]);
  });

  it('isolation left on, or set to true, is not a finding', () => {
    tagAc(AC);
    const out = findIsolationOff(
      repo({ 'packages/x/vitest.config.ts': 'test: { isolate: true }', 'packages/x/package.json': '{"scripts":{"test":"vitest run"}}' }),
    );
    expect(out.findings).toEqual([]);
    expect(out.scanned).toBe(2);
  });
});

describe('check-isolation on the real tree', () => {
  it('scans every vitest config, and nothing turns isolation off today', () => {
    tagAc(AC);
    const out = findIsolationOff(REPO_ROOT);
    // Every package's vitest config, the server's extra rls and smoke configs among them.
    for (const config of ['packages/server/vitest.config.ts', 'packages/server/vitest.rls.config.ts', 'packages/ui/vitest.config.ts']) {
      expect(out.files).toContain(config);
    }
    expect(out.files).toContain('Makefile');
    expect(out.files).toContain('.github/workflows/test.yml');
    expect(out.findings).toEqual([]);
  });
});
