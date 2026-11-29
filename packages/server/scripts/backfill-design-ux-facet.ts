// spec-654 dec-3 — add the `design-ux` discipline to every existing facet owner (each org
// and each remaining personal memex), and narrow `accessibility` where it still reads the
// previous default. Idempotent and additive: runs on every deploy (deploy.sh step 1d) and
// does zero work after the first pass. No LLM calls.
//
// Usage:
//   pnpm --filter @memex/server db:backfill-design-ux-facet

import { backfillDesignUxFacet } from "../src/services/default-facets.js";

async function main(): Promise<void> {
  const { added, accessibilityNarrowed } = await backfillDesignUxFacet();
  console.log(
    `[design-ux facet backfill] done — design-ux added to ${added} owner(s); accessibility narrowed on ${accessibilityNarrowed}.`,
  );
  process.exit(0);
}

main().catch((err) => {
  console.error("[design-ux facet backfill] failed:", err);
  process.exit(1);
});
