#!/usr/bin/env tsx
/**
 * spec-676 t-1 — refuse a deploy whose services do not each declare a container memory and a
 * V8 heap ceiling that fit together. Invoked by packages/server/deploy.sh's heap-declaration
 * pre-flight, before the build, with the values scripts/deploy-config.sh declares:
 *
 *   HEAP_DECLARATIONS="memex-api:2Gi:1536,memex-ingest:512Mi:384" pnpm run deploy:verify-heap
 *
 * Fatal in EVERY environment, unlike the connection budget's warn-on-int: these are the same
 * fixed values on int and prod (dec-5), so there is no environment where a missing or
 * oversized ceiling is the intended state. Needs no gcloud and no database.
 *
 * The rule itself lives in src/deploy/heap-declaration.ts, pure and unit-tested.
 */

import {
  MAX_HEAP_SHARE,
  checkHeapDeclarations,
  parseHeapDeclarations,
} from "../src/deploy/heap-declaration.js";

function main(): number {
  let result;
  try {
    result = checkHeapDeclarations(parseHeapDeclarations(process.env.HEAP_DECLARATIONS));
  } catch (err) {
    console.error(`ERROR: heap-declaration guard could not read its input: ${(err as Error).message}`);
    return 1;
  }
  for (const c of result.checks) {
    if (c.failures.length === 0) {
      console.log(
        `  ✓ ${c.service}: heap ceiling ${c.heapMb} MB in a ${c.memoryMb} MB container ` +
          `(at most ${c.maxHeapMb} MB = ${MAX_HEAP_SHARE * 100}%)`,
      );
    }
  }
  if (result.ok) return 0;
  console.error("");
  console.error("ERROR: heap declaration refused — aborting before any build, migration or Cloud Run change.");
  for (const c of result.checks) for (const f of c.failures) console.error(`  ✗ ${f}`);
  console.error("  Declare both values for every service in scripts/deploy-config.sh (spec-676 dec-5).");
  return 1;
}

process.exit(main());
