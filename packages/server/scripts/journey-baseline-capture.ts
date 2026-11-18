// Captures a new-user baseline to a local JSON file (spec-632 dec-2, dec-6).
//
// SAFE BY CONSTRUCTION: one READ ONLY, repeatable-read transaction with a statement
// timeout. It cannot write to the database, and its output is aggregates only. Nothing
// runs unless --confirm-database repeats the name of the database DATABASE_URL points at.
//
// The "before" baseline for the Fix onboarding milestone is captured with this command
// by an operator with production read access, BEFORE spec-629 ships:
//
//   DATABASE_URL=<read-only url> pnpm --filter @memex/server exec tsx \
//     scripts/journey-baseline-capture.ts \
//     --label before --from 2026-08-01 --to 2026-11-18 \
//     --confirm-database <database name> --out ./journey-baseline-before.json
//
// Keep the file with the milestone's records. It works before migrations 0183 and 0195 to
// 0199 are applied; without the 0199 index, keep the window to what the timeout allows.
import "dotenv/config";
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { buildBaselineReport } from "../src/services/journey-baseline.js";

function parseDate(value: string | undefined, flag: string): Date {
  const date = new Date(value ?? "");
  if (Number.isNaN(date.getTime())) throw new Error(`--${flag} must be a date, e.g. 2026-08-01`);
  return date;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      label: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      out: { type: "string" },
      "confirm-database": { type: "string" },
    },
  });
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required.");
  const label = values.label;
  if (!label || !/^[a-z0-9-]{1,40}$/.test(label)) throw new Error("--label is required, e.g. before");
  const from = parseDate(values.from, "from");
  const to = parseDate(values.to, "to");
  const out = values.out ?? `./journey-baseline-${label}.json`;
  const database = decodeURIComponent(new URL(url).pathname.slice(1));
  if (values["confirm-database"] !== database) {
    throw new Error("--confirm-database must repeat the database name in DATABASE_URL.");
  }

  const client = postgres(url, { max: 1, prepare: false });
  try {
    const conn = drizzle(client);
    const report = await conn.transaction(
      async (tx) => {
        await tx.execute(sql`SET LOCAL statement_timeout = '120s'`);
        return buildBaselineReport({ from, to }, tx);
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
    writeFileSync(out, `${JSON.stringify({ label, ...report }, null, 2)}\n`, { flag: "wx" });
    // eslint-disable-next-line no-console
    console.log(`[journey-baseline] wrote ${out}`);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error("[journey-baseline] failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
