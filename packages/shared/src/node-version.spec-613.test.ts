// spec-613 t-1, t-2: the vitest twins of `make check-node` and `make check-node-pins`.
//
// `make check` runs in no CI job and `.husky/pre-push` does not run it, so the
// offline lane alone would never see a PR. This suite is offline and a required
// CI job, and drives the SAME functions [per std-2's twin-guard pattern].
//
// Each scan is proven against fixtures first: a scan proven only against the real
// tree is indistinguishable from a scan that searches nothing.
import { tagAc } from '@memex-ai-ac/vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { nodeMajorMismatch } from '../../../scripts/ci/check-node.mjs';
import { findNodePinDrift } from '../../../scripts/ci/check-node-pins.mjs';

const AC_DECLARED_ONCE = 'mindset-prod/memex-building-itself/specs/spec-613/acs/ac-1';
const AC_FAIL_FAST = 'mindset-prod/memex-building-itself/specs/spec-613/acs/ac-2';
const AC_NO_PINS = 'mindset-prod/memex-building-itself/specs/spec-613/acs/ac-6';
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

let fixtureRoot: string | undefined;

function fixture(files: Record<string, string>): string {
  fixtureRoot = mkdtempSync(join(tmpdir(), 'node-pins-'));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(fixtureRoot, path)), { recursive: true });
    writeFileSync(join(fixtureRoot, path), body);
  }
  return fixtureRoot;
}

/** A tree where every surface agrees on Node 24 — each test breaks one thing. */
function consistentTree(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    '.nvmrc': '24.20.0\n',
    'package.json': JSON.stringify({ engines: { node: '>=24 <25' } }),
    'Dockerfile': 'FROM node:24.20.0-alpine AS base\n',
    'packages/server/Dockerfile': 'FROM node:24.20.0-alpine AS base\nFROM node:24.20.0-alpine AS production\n',
    '.github/workflows/test.yml': [
      'steps:',
      '  - uses: actions/setup-node@v6',
      '    with:',
      '      node-version-file: .nvmrc',
    ].join('\n'),
    '.github/actions/shared/action.yml': ['    - uses: actions/setup-node@v4', '      with:', '        node-version: "24"'].join(
      '\n',
    ),
    ...overrides,
  };
}

afterEach(() => {
  if (fixtureRoot) rmSync(fixtureRoot, { recursive: true, force: true });
  fixtureRoot = undefined;
});

describe('make targets fail fast on the wrong Node major (spec-613 ac-2)', () => {
  it('the wrong major is refused, naming the expected version and how to switch', () => {
    tagAc(AC_FAIL_FAST);
    const message = nodeMajorMismatch('24.20.0\n', 'v22.22.2');
    expect(message).toContain('v22.22.2');
    expect(message).toContain('24.20.0');
    expect(message).toContain('nvm use');
  });

  it('the right major on a different patch passes — a patch bump never breaks a machine', () => {
    tagAc(AC_FAIL_FAST);
    expect(nodeMajorMismatch('24.20.0', 'v24.15.0')).toBeNull();
    expect(nodeMajorMismatch('24.20.0', 'v24.20.0')).toBeNull();
  });

  it('an unreadable .nvmrc is refused, not read as "anything goes"', () => {
    tagAc(AC_FAIL_FAST);
    expect(nodeMajorMismatch('lts/*', 'v24.20.0')).toContain('.nvmrc');
  });
});

describe('no workflow hard-codes the Node version (spec-613 ac-6)', () => {
  it('a workflow reading .nvmrc passes', () => {
    tagAc(AC_NO_PINS);
    expect(findNodePinDrift(fixture(consistentTree()))).toEqual([]);
  });

  it('a hard-coded node-version in a workflow is refused, with file and line', () => {
    tagAc(AC_NO_PINS);
    const root = fixture(
      consistentTree({
        '.github/workflows/new.yml': ['steps:', '  - uses: actions/setup-node@v6', '    with:', '      node-version: 24'].join(
          '\n',
        ),
      }),
    );
    expect(findNodePinDrift(root)).toEqual([expect.stringContaining('.github/workflows/new.yml:4')]);
  });

  it('a pin in a comment is not a pin', () => {
    tagAc(AC_NO_PINS);
    const root = fixture(consistentTree({ '.github/workflows/c.yml': '# we used to set node-version: 22 here\n' }));
    expect(findNodePinDrift(root)).toEqual([]);
  });

  it('a shared composite action may pin, but only to the .nvmrc major', () => {
    tagAc(AC_NO_PINS);
    const root = fixture(
      consistentTree({
        '.github/actions/shared/action.yml': ['    - uses: actions/setup-node@v4', '      with:', '        node-version: "22"'].join(
          '\n',
        ),
      }),
    );
    expect(findNodePinDrift(root)).toEqual([expect.stringContaining('.github/actions/shared/action.yml:3')]);
  });
});

describe('every surface runs the Node major .nvmrc declares (spec-613 ac-1)', () => {
  it('a Dockerfile stage on another major is refused', () => {
    tagAc(AC_DECLARED_ONCE);
    const root = fixture(
      consistentTree({
        'packages/server/Dockerfile': 'FROM node:24.20.0-alpine AS base\nFROM node:22.22.2-alpine AS production\n',
      }),
    );
    expect(findNodePinDrift(root)).toEqual([expect.stringContaining('packages/server/Dockerfile:2')]);
  });

  it('a floating major tag is refused — node:24-alpine resolves to whatever 24.x was pushed last', () => {
    tagAc(AC_DECLARED_ONCE);
    // Measured on spec-613: node:24-alpine ran v24.22.2 while .nvmrc said 24.20.0.
    const root = fixture(consistentTree({ Dockerfile: 'FROM node:24-alpine AS base\n' }));
    expect(findNodePinDrift(root)).toEqual([expect.stringContaining('Dockerfile:1')]);
  });

  it('engines.node that does not bound the .nvmrc major is refused', () => {
    tagAc(AC_DECLARED_ONCE);
    const root = fixture(consistentTree({ 'package.json': JSON.stringify({ engines: { node: '>=22' } }) }));
    expect(findNodePinDrift(root)).toEqual([expect.stringContaining('engines.node')]);
  });

  it('a missing .nvmrc is refused — there is nothing to agree with', () => {
    tagAc(AC_DECLARED_ONCE);
    const tree = consistentTree();
    delete tree['.nvmrc'];
    expect(findNodePinDrift(fixture(tree))).toEqual([expect.stringContaining('.nvmrc')]);
  });

  it('the real repository agrees with itself', () => {
    tagAc(AC_DECLARED_ONCE);
    tagAc(AC_NO_PINS);
    expect(findNodePinDrift(REPO_ROOT)).toEqual([]);
  });
});
