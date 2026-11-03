// Types for measure-tests.mjs (spec-616 t-1). See ci/workspace-alloc.d.mts for why
// the implementation is an untyped `.mjs` and this declaration exists.

export interface Lane {
  kind: "suite" | "affected" | "single";
  name: string;
  cmd?: string;
  file?: string;
}

export interface Gate {
  ok: boolean;
  forced: string[] | null;
  message?: string;
}

export declare const DEFAULT_OUT_DIR: string;
export declare const MEASURE_MAX_LOAD_PER_CPU: number;
export declare const LANE_KINDS: readonly string[];
export declare const SAMPLE_DIFFS: ReadonlyArray<{ name: string; file: string }>;
export declare const SINGLE_FILE: { name: string; file: string };

export declare function failure(invariant: string, fix: string): string;
export declare function planLanes(): Lane[];
export declare function busyProcesses(psOutput: string): Record<string, number>;
export declare function preflight(opts: { load: number; cpus: number; psOutput: string | null; force: boolean }): Gate;
export declare function parseArgs(argv: readonly string[]): { args?: Record<string, string | boolean>; error?: string };
export declare function runAll(commands: readonly string[]): string;
export declare function median(xs: readonly unknown[]): number | null;
export declare function renderSummary(results: {
  machine: Record<string, unknown> & { forced?: string[] | null };
  runs: number;
  lanes: Record<string, Array<Record<string, unknown>>>;
}): string;
