// Types for worker-floor.mjs (spec-616 t-11). See workspace-alloc.d.mts for why the
// implementation is an untyped `.mjs` and this declaration exists.

interface WorkerConfig {
  maxWorkers?: number;
  watch?: boolean;
}

/** The workers a vitest run will use: maxWorkers when set, else vitest's own default. */
export declare function effectiveWorkers(config: WorkerConfig, cpus?: number): number;

/** A vitest plugin that fails the run below MEMEX_TEST_MIN_WORKERS. */
export declare function workerFloorPlugin(
  label: string,
  env?: Record<string, string | undefined>,
  cpus?: number,
): { name: string; configureVitest(ctx: { vitest: { config: WorkerConfig } }): void };
