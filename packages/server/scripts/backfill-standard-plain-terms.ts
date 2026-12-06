// Backfill a short name and a plain-language sentence onto EXISTING Standards
// (spec-669 dec-1).
//
// New Standards get both from the coding agent that writes them. This is the catch-up
// for the ones written before: for each Standard in one Memex that is missing either,
// it asks the model (one metered call per Standard) and writes only what is missing.
// It never replaces a value already there, so it is safe to run again, and safe to run
// after people have started editing their own.
//
// An operator-run script: not a server request path, and not run by a deploy. Needs
// ANTHROPIC_API_KEY + DATABASE_URL in the environment.
//
// Usage:
//   pnpm --filter @memex/server exec tsx scripts/backfill-standard-plain-terms.ts <memexId>

import { backfillStandardPlainTerms } from "../src/services/standard-plain-terms-backfill.js";

async function main(): Promise<void> {
  const memexId = process.argv[2];
  if (!memexId || memexId.startsWith("--")) {
    console.error("usage: tsx scripts/backfill-standard-plain-terms.ts <memexId>");
    process.exit(1);
  }
  console.log(`[plain-terms-backfill] reading the Standards of memex ${memexId}…`);
  const skipped: string[] = [];
  const result = await backfillStandardPlainTerms(memexId, {
    onProgress: (done, total) => {
      if (done % 10 === 0 || done === total) console.log(`[plain-terms-backfill]   ${done}/${total}…`);
    },
    onStandardError: (handle, err) => {
      skipped.push(handle);
      console.warn(`[plain-terms-backfill]   skipped ${handle} (left as it was): ${(err as Error)?.message ?? err}`);
    },
  });
  console.log(
    `[plain-terms-backfill] done: ${result.standards} Standard(s), ${result.missing} missing a short name or a sentence, ` +
      `${result.written} written, ${result.skipped} skipped` +
      (skipped.length > 0 ? ` (${skipped.join(", ")}; run again to retry)` : "") +
      ".",
  );
  process.exit(result.skipped > 0 ? 2 : 0);
}

main().catch((err) => {
  console.error("[plain-terms-backfill] failed:", err);
  process.exit(1);
});
