// spec-616 t-1 (dec-1, ac-17): `make measure-tests` is the one way the local test loop
// is timed. A number read once off a busy terminal is not a baseline, so what is pinned
// here is everything that keeps a reading honest:
//   - the suite plan is the package-test-coverage declaration's, never a list of its own;
//   - a busy machine is refused, and a forced run says so in every artefact;
//   - results land in a git-ignored directory.
// Offline: nothing here runs a suite.
import { tagAc } from '@memex-ai-ac/vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { COVERAGE } from '../../../scripts/ci/package-test-coverage.mjs';
import {
  DEFAULT_OUT_DIR,
  MEASURE_MAX_LOAD_PER_CPU,
  SAMPLE_DIFFS,
  SINGLE_FILE,
  parseArgs,
  planLanes,
  preflight,
  renderSummary,
  runAll,
} from '../../../scripts/measure-tests.mjs';

const AC = 'mindset-prod/memex-building-itself/specs/spec-616/acs/ac-17';
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SOURCE = readFileSync(join(REPO_ROOT, 'scripts/measure-tests.mjs'), 'utf8');

const IDLE = { load: 0.4, cpus: 8, psOutput: '', force: false };
const WORKER = '/usr/bin/node /home/x/other-tree/node_modules/.pnpm/vitest@4.1.12_x/node_modules/vitest/dist/workers/forks.js';

describe('the lane plan comes from the repo, not from the script', () => {
  it('runs every package suite the coverage declaration names, and no other', () => {
    tagAc(AC);
    const suites = planLanes().filter((l) => l.kind === 'suite');
    expect(suites.map((l) => l.cmd)).toEqual(COVERAGE.map((c: { localSuite: string }) => c.localSuite));
  });

  it('writes no suite command of its own', () => {
    tagAc(AC);
    for (const { localSuite } of COVERAGE as Array<{ localSuite: string }>) expect(SOURCE).not.toContain(localSuite);
  });

  it('every sample diff and the single-file run name files that exist', () => {
    tagAc(AC);
    expect(SAMPLE_DIFFS.length).toBeGreaterThanOrEqual(3);
    for (const { file } of [...SAMPLE_DIFFS, SINGLE_FILE]) expect(existsSync(join(REPO_ROOT, file)), file).toBe(true);
    const affected = planLanes().filter((l) => l.kind === 'affected');
    expect(affected.map((l) => l.file)).toEqual(SAMPLE_DIFFS.map((d: { file: string }) => d.file));
  });
});

describe('a busy machine is refused, and a forced run is stamped', () => {
  it('an idle machine passes', () => {
    tagAc(AC);
    expect(preflight(IDLE)).toMatchObject({ ok: true, forced: null });
  });

  it('refuses load per CPU at the threshold or above, naming the load', () => {
    tagAc(AC);
    const out = preflight({ ...IDLE, load: MEASURE_MAX_LOAD_PER_CPU * 8 });
    expect(out.ok).toBe(false);
    expect(out.message).toMatch(/load/);
    expect(out.message).toMatch(/--force/);
  });

  it('refuses a running vitest worker or tsc even at low load', () => {
    tagAc(AC);
    expect(preflight({ ...IDLE, psOutput: WORKER }).ok).toBe(false);
    expect(preflight({ ...IDLE, psOutput: '/usr/bin/node /r/node_modules/typescript/bin/tsc -b' }).ok).toBe(false);
    // An editor's tsserver is not a compiler run.
    expect(preflight({ ...IDLE, psOutput: '/usr/bin/node /zed/node_modules/typescript/lib/tsserver.js' }).ok).toBe(true);
  });

  it('--force measures anyway and the summary says it is not an idle baseline', () => {
    tagAc(AC);
    const gate = preflight({ ...IDLE, load: 16, force: true });
    expect(gate.ok).toBe(true);
    expect(gate.forced?.[0]).toMatch(/load 16/);
    const summary = renderSummary({ machine: { sha: 'abc1234', when: 'now', cpus: 8, loadAtStart: [16], forced: gate.forced }, runs: 3, lanes: {} });
    expect(summary).toMatch(/FORCED/);
    expect(summary).toMatch(/load 16/);
  });

  it('an unknown flag is refused instead of silently ignored', () => {
    tagAc(AC);
    expect(parseArgs(['--froce']).error).toMatch(/unknown argument/);
    expect(parseArgs(['--runs=3', '--force']).args).toEqual({ runs: '3', force: true });
  });
});

describe('results never dirty the tree', () => {
  it('the default output directory is git-ignored', () => {
    tagAc(AC);
    const ignored = execFileSync('git', ['check-ignore', `${DEFAULT_OUT_DIR}/2026-11-02/summary.md`], { cwd: REPO_ROOT, encoding: 'utf8' });
    expect(ignored.trim()).toBe(`${DEFAULT_OUT_DIR}/2026-11-02/summary.md`);
  });
});

describe('an affected lane times every command it plans', () => {
  it('a red command does not stop the ones after it, and the lane still exits red', () => {
    tagAc(AC);
    const out = spawnSync('bash', ['-c', runAll(['echo one', 'exit 3', 'echo three'])], { encoding: 'utf8' });
    expect(out.stdout.split('\n').filter(Boolean)).toEqual(['one', 'three']);
    expect(out.status).toBe(3);
    expect(spawnSync('bash', ['-c', runAll(['true', 'true'])]).status).toBe(0);
  });
});
