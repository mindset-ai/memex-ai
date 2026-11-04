// A vitest run fails when it would use fewer workers than its CI job declares
// (spec-616 t-11, ac-5).
//
//   MEMEX_TEST_MIN_WORKERS=2   in the job's env; unset (local runs) checks nothing.
//
// Why this exists: on 2026-10-01 the repo went private and its runners dropped from 4
// to 2 vCPU. vitest's default worker count is CPUs - 1, so every server shard and the
// ui job quietly fell to ONE worker, and nothing said so for a month. The check reads
// the count vitest itself resolved (config, CLI flag or VITEST_MAX_WORKERS), so it
// catches a dropped flag and a smaller runner alike.

import { availableParallelism } from "node:os";

/** The workers a vitest run will use: maxWorkers when set, else vitest's own default. */
export function effectiveWorkers(config, cpus = availableParallelism()) {
  if (config.maxWorkers) return config.maxWorkers;
  return config.watch ? Math.max(Math.floor(cpus / 2), 1) : Math.max(cpus - 1, 1);
}

function declaredFloor(env) {
  const raw = env.MEMEX_TEST_MIN_WORKERS;
  if (raw === undefined || raw === "") return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`MEMEX_TEST_MIN_WORKERS must be a positive integer, got ${JSON.stringify(raw)}.`);
  }
  return n;
}

/** A vitest plugin that fails the run, before any test, below the declared worker floor. */
export function workerFloorPlugin(label, env = process.env, cpus = availableParallelism()) {
  return {
    name: "memex:worker-floor",
    configureVitest({ vitest }) {
      const floor = declaredFloor(env);
      if (floor === null) return;
      const workers = effectiveWorkers(vitest.config, cpus);
      if (workers < floor) {
        throw new Error(
          `${label} runs ${workers} vitest worker(s), below the declared minimum of ${floor} ` +
            `(MEMEX_TEST_MIN_WORKERS; this machine has ${cpus} CPUs). Restore the worker setting, ` +
            "or lower the minimum in the same change with the reason.",
        );
      }
    },
  };
}
