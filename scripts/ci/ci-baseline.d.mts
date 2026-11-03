// Types for ci-baseline.mjs (spec-616 t-2). See workspace-alloc.d.mts for why the
// implementation is an untyped `.mjs` and this declaration exists.

export interface ActionsRun {
  id: number;
  event: string;
  head_branch: string;
  status: string;
  conclusion: string | null;
  run_attempt: number;
  created_at: string;
  updated_at: string;
  [key: string]: unknown;
}

export interface ActionsJob {
  name: string;
  conclusion: string | null;
  started_at: string;
  completed_at: string;
  [key: string]: unknown;
}

export interface Selection {
  selected: Array<ActionsRun & { wallClockS: number }>;
  skipped: { rerun: number; failure: number; cancelled: number; other: number };
  enough: boolean;
}

export interface JobSummary {
  medianS: number | null;
  samples: number;
  workers: number[];
}

export declare function median(values: readonly number[]): number | null;

export declare function selectBaselineRuns(
  runs: readonly ActionsRun[],
  opts: { count: number; since: string; branch?: string },
): Selection;

export declare function summariseJobs(
  perRun: ReadonlyArray<{ wallClockS: number; jobs: readonly ActionsJob[]; workers?: Record<string, number> }>,
): { wallClockMedianS: number | null; jobs: Record<string, JobSummary> };

export declare function parseWorkerCount(log: string): number | null;
