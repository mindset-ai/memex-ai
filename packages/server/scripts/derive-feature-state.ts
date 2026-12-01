// spec-649: give every Memex that has no feature state one derived from its content, once.
//
// Before spec-649, a NULL `memexes.feature_state` meant "every feature on", and only Memexes
// made in the new experience had a state. This walks the NULL ones and runs spec-630's
// content scan on each: a feature with content stays on, a feature without content is
// hidden. A Memex that already has a state is never touched, so re-running writes nothing.
// Nobody is notified (dec-1): "More features" and Memex settings → Features bring any
// feature back.
//
// Operator-run, per environment, int first. Needs DATABASE_URL in the environment.
// Run the dry run first and read what it would switch on.
//
// Usage:
//   pnpm --filter @memex/server exec tsx scripts/derive-feature-state.ts --dry-run
//   pnpm --filter @memex/server exec tsx scripts/derive-feature-state.ts
//   … --memex=<memex uuid> [--memex=<memex uuid>]   (only these Memexes, e.g. to try one first)

import { deriveMissingFeatureStates } from "../src/services/memex-features.js";

async function main(): Promise<void> {
  const dryRun = process.argv.includes("--dry-run");
  const label = dryRun ? "[derive-feature-state DRY RUN]" : "[derive-feature-state]";
  console.log(`${label} deriving feature state for every Memex that has none…`);
  const onlyMemexIds = process.argv
    .filter((arg) => arg.startsWith("--memex="))
    .map((arg) => arg.slice("--memex=".length));
  const result = await deriveMissingFeatureStates({
    dryRun,
    ...(onlyMemexIds.length ? { onlyMemexIds } : {}),
  });
  for (const { memexId, on } of result.derived) {
    console.log(`${label} ${memexId}: ${on.length ? `on: ${on.join(", ")}` : "nothing on"}`);
  }
  console.log(
    dryRun
      ? `${label} ${result.scanned} Memex(es) have no state; nothing written.`
      : `${label} done — ${result.written} of ${result.scanned} Memex(es) given a state.`,
  );
  process.exit(0);
}

main().catch((err) => {
  console.error("[derive-feature-state] failed:", err);
  process.exit(1);
});
