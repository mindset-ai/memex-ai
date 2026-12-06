#!/usr/bin/env node
// spec-673 (dec-4): one-shot database setup for a self-hosted Memex (the `migrate` service
// in docker-compose.selfhost.yml, or `docker run ... node scripts/selfhost-migrate.mjs`).
//
// Hosted Memex runs the same steps from deploy.sh through cloud-sql-proxy; the runtime
// image has no drizzle-kit (a dev dependency), so this uses drizzle-orm's own migrator,
// which reads the same journal and records into the same drizzle.__drizzle_migrations
// table drizzle-kit uses. Idempotent: safe on every start.
//
//   1. journal migrations   (drizzle-orm migrator over ./drizzle/meta/_journal.json)
//   2. hand migrations      (scripts/apply-hand-migrations.mjs: files not in the journal)
//   3. runtime role         (memex_app gets LOGIN + MEMEX_APP_DB_PASSWORD, so the server
//                            runs as the restricted, RLS-bound role exactly like prod; std-36)
//   4. partition upkeep     (scripts/maintain-test-events-partitions.mjs: test_events has no
//                            DEFAULT partition, so days ahead must exist before inserts land)
//
// DATABASE_URL must be the OWNER role (the database superuser in the compose stack).

import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsFolder = resolve(here, "../drizzle");

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("[selfhost-migrate] DATABASE_URL (the owner role) is required.");
  process.exit(1);
}

function step(name) {
  console.log(`[selfhost-migrate] ${name}`);
}

function runScript(file) {
  const result = spawnSync(process.execPath, [resolve(here, file)], {
    stdio: "inherit",
    env: process.env,
  });
  if (result.status !== 0) {
    throw new Error(`${file} exited with status ${result.status}`);
  }
}

/** Quote a value as a SQL string literal (ALTER ROLE takes no bind parameters). */
function literal(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
try {
  step("1/4 journal migrations");
  await migrate(drizzle(sql), { migrationsFolder });

  step("2/4 hand-written migrations");
  runScript("apply-hand-migrations.mjs");

  const appPassword = process.env.MEMEX_APP_DB_PASSWORD;
  if (appPassword) {
    step("3/4 runtime role memex_app: LOGIN + password");
    await sql.unsafe(`ALTER ROLE memex_app WITH LOGIN PASSWORD ${literal(appPassword)}`);
  } else {
    step("3/4 MEMEX_APP_DB_PASSWORD unset: leaving memex_app as it is");
  }

  step("4/4 test_events partition maintenance");
  runScript("maintain-test-events-partitions.mjs");

  step("done");
} catch (err) {
  console.error("[selfhost-migrate] FAILED:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await sql.end({ timeout: 5 });
}
