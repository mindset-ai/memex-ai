// spec-616 t-2 (dec-1, ac-7): the CI PR → green baseline is a median over runs the
// script selects itself, never a single run.
//
// The pure helpers are the whole computation; the CLI around them only fetches.
// Every fixture here is a shape the Actions API really returns: a re-run keeps its
// run id and reports run_attempt 2, a concurrency-cancelled run concludes
// 'cancelled', and a run from before the runner change must not count.
import { tagAc } from '@memex-ai-ac/vitest';
import { describe, expect, it } from 'vitest';
import {
  median,
  parseWorkerCount,
  selectBaselineRuns,
  summariseJobs,
} from '../../../scripts/ci/ci-baseline.mjs';

const AC_CI_BASELINE = 'mindset-prod/memex-building-itself/specs/spec-616/acs/ac-7';

let nextId = 1;
function run(overrides: Record<string, unknown> = {}) {
  const id = nextId++;
  return {
    id,
    event: 'push',
    head_branch: 'develop',
    status: 'completed',
    conclusion: 'success',
    run_attempt: 1,
    created_at: '2026-10-20T10:00:00Z',
    updated_at: '2026-10-20T10:15:00Z',
    ...overrides,
  };
}

function job(name: string, minutes: number, overrides: Record<string, unknown> = {}) {
  return {
    name,
    conclusion: 'success',
    started_at: '2026-10-20T10:00:00Z',
    completed_at: new Date(Date.parse('2026-10-20T10:00:00Z') + minutes * 60_000).toISOString(),
    ...overrides,
  };
}

describe('median', () => {
  it('takes the middle value, averaging the two middles of an even count', () => {
    tagAc(AC_CI_BASELINE);
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});

describe('selectBaselineRuns', () => {
  it('keeps only green, first-attempt develop pushes since the cut-off, newest first', () => {
    tagAc(AC_CI_BASELINE);
    const keep = run({ created_at: '2026-10-21T10:00:00Z', updated_at: '2026-10-21T10:12:00Z' });
    const runs = [
      run({ conclusion: 'cancelled' }),
      run({ conclusion: 'failure' }),
      run({ run_attempt: 2 }),
      run({ event: 'pull_request' }),
      run({ event: 'schedule' }),
      run({ head_branch: 'main' }),
      run({ status: 'in_progress', conclusion: null }),
      run({ created_at: '2026-09-30T19:46:00Z' }),
      keep,
    ];
    const result = selectBaselineRuns(runs, { count: 10, since: '2026-10-01T06:00:00Z' });
    expect(result.selected.map((r: { id: number }) => r.id)).toEqual([keep.id]);
    expect(result.selected[0].wallClockS).toBe(12 * 60);
  });

  it('reports what it skipped inside the window, so a low first-attempt rate is visible', () => {
    tagAc(AC_CI_BASELINE);
    const runs = [
      run({ created_at: '2026-10-25T10:00:00Z' }),
      run({ created_at: '2026-10-24T10:00:00Z', run_attempt: 2 }),
      run({ created_at: '2026-10-23T10:00:00Z', conclusion: 'failure' }),
      run({ created_at: '2026-10-22T10:00:00Z', conclusion: 'cancelled' }),
      run({ created_at: '2026-10-21T10:00:00Z' }),
      // older than the window the two selected runs span: not counted as skipped
      run({ created_at: '2026-10-20T10:00:00Z', conclusion: 'failure' }),
    ];
    const result = selectBaselineRuns(runs, { count: 2, since: '2026-10-01T06:00:00Z' });
    expect(result.selected).toHaveLength(2);
    expect(result.skipped).toEqual({ rerun: 1, failure: 1, cancelled: 1, other: 0 });
    expect(result.enough).toBe(true);
  });

  it('says so instead of computing a median when fewer runs qualify than asked for', () => {
    tagAc(AC_CI_BASELINE);
    const result = selectBaselineRuns([run(), run()], { count: 10, since: '2026-10-01T06:00:00Z' });
    expect(result.selected).toHaveLength(2);
    expect(result.enough).toBe(false);
  });
});

describe('summariseJobs', () => {
  it('gives the run median and a per-job median, ignoring skipped jobs', () => {
    tagAc(AC_CI_BASELINE);
    const perRun = [
      { wallClockS: 600, jobs: [job('server (1)', 10), job('ui', 17), job('perf', 0, { conclusion: 'skipped' })] },
      { wallClockS: 900, jobs: [job('server (1)', 14), job('ui', 15)] },
      { wallClockS: 800, jobs: [job('server (1)', 12), job('ui', 16)] },
    ];
    const summary = summariseJobs(perRun);
    expect(summary.wallClockMedianS).toBe(800);
    expect(summary.jobs['server (1)'].medianS).toBe(12 * 60);
    expect(summary.jobs.ui.medianS).toBe(16 * 60);
    expect(summary.jobs.ui.samples).toBe(3);
    expect(summary.jobs.perf).toBeUndefined();
  });

  it('records the worker counts each job reported, and none for a job that logs none', () => {
    tagAc(AC_CI_BASELINE);
    const perRun = [
      { wallClockS: 600, jobs: [job('server (1)', 10)], workers: { 'server (1)': 1 } },
      { wallClockS: 600, jobs: [job('server (1)', 10), job('ui', 16)], workers: { 'server (1)': 1 } },
    ];
    const summary = summariseJobs(perRun);
    expect(summary.jobs['server (1)'].workers).toEqual([1]);
    expect(summary.jobs.ui.workers).toEqual([]);
  });
});

describe('parseWorkerCount', () => {
  it('reads the server global-setup line, timestamped as the Actions log prints it', () => {
    tagAc(AC_CI_BASELINE);
    const log = [
      '2026-10-30T16:04:21.0047243Z   → 0127_spec474_memex_provisioned_at',
      '2026-10-30T16:04:21.8151523Z [test-db] provisioned 3 per-worker clones ("memex_test_7e32cbfb_w1"…"_w3")',
    ].join('\n');
    expect(parseWorkerCount(log)).toBe(3);
  });

  it('returns null when the job logs no worker count', () => {
    tagAc(AC_CI_BASELINE);
    expect(parseWorkerCount('Duration 941.89s (transform 10.21s)')).toBeNull();
  });
});
