// One-time test-database provisioning (see src/db/test-db-url.ts and std-9).
//
// Runs once in the main vitest process before any workers start:
//   1. derive the per-worktree test database URL (same derivation as the
//      vitest.config.ts `env` block, so workers connect to exactly this
//      database),
//   2. CREATE DATABASE if it doesn't exist yet,
//   3. run `pnpm db:migrate` against it (idempotent: drizzle journal +
//      manual_migrations table), so the schema always matches THIS
//      worktree's branch,
//   4. clone the migrated database into one PRIVATE database per worker slot
//      (`<testDb>_w1` … `_wN`, N = TEST_MAX_WORKERS) via
//      `CREATE DATABASE ... TEMPLATE` — a file-level copy, milliseconds each,
//      no migrations re-run. Workers pick their clone by VITEST_POOL_ID in
//      vitest.worker-db.setup.ts; this is what makes fileParallelism safe for
//      DB-backed suites. Clones are dropped and recreated every run, so each
//      run starts from a freshly migrated schema with no leftover rows. A run
//      that names fewer test files than N clones only that many (spec-616 t-8).
//
// If Postgres is unreachable we warn and skip instead of failing the run —
// `make test-unit` must keep working with no database at all; DB-backed
// suites will fail loudly on their own.
import "dotenv/config";
import { execSync } from "node:child_process";
import postgres from "postgres";
import type { TestProject } from "vitest/node";
import {
  deriveWorkerDatabaseUrl,
  resolveTestDatabaseUrl,
  TEST_MAX_WORKERS,
  workerCloneCount,
} from "./src/db/test-db-url.js";

// The test files this run names on the command line, or undefined when it names
// none. vitest 4.1 keeps the CLI file filters on an internal field; if a release
// drops it, or a wrapper calls this setup without the project, this answers
// undefined and the run provisions every slot, as before.
async function selectedTestFileCount(project: TestProject | undefined): Promise<number | undefined> {
  if (!project) return undefined;
  const filters = (project.vitest as unknown as { filenamePattern?: string[] }).filenamePattern;
  if (!filters?.length) return undefined;
  return (await project.globTestFiles(filters)).testFiles.length;
}

export default async function globalSetup(project?: TestProject): Promise<void> {
  const testUrl = resolveTestDatabaseUrl();
  const dbName = decodeURIComponent(new URL(testUrl).pathname.slice(1));

  // Admin connection on the maintenance DB — CREATE DATABASE can't run
  // inside the target database (it doesn't exist yet).
  const adminUrl = new URL(testUrl);
  adminUrl.pathname = "/postgres";
  const admin = postgres(adminUrl.toString(), {
    max: 1,
    connect_timeout: 5,
    onnotice: () => {},
  });

  try {
    const existing =
      await admin`SELECT 1 FROM pg_database WHERE datname = ${dbName}`;
    if (existing.length === 0) {
      console.log(`[test-db] creating database "${dbName}"`);
      // Identifier, not a value — quote by doubling, can't parameterise.
      await admin.unsafe(`CREATE DATABASE "${dbName.replace(/"/g, '""')}"`);
    }
  } catch (err) {
    // 42P04 = duplicate_database: a concurrent run won the CREATE race; fine.
    if ((err as { code?: string }).code !== "42P04") {
      console.warn(
        `[test-db] skipping test-database setup (${(err as Error).message}). ` +
          `Unit tests are unaffected; DB-backed suites need Postgres running.`,
      );
      return;
    }
  } finally {
    await admin.end({ timeout: 1 });
  }

  console.log(`[test-db] tests run against "${dbName}" (dev database untouched)`);
  execSync("pnpm db:migrate", {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: testUrl },
  });

  const clones = workerCloneCount({
    selectedFiles: await selectedTestFileCount(project),
    watch: Boolean(project?.vitest.config.watch),
    maxWorkers: TEST_MAX_WORKERS,
  });

  // Per-worker clones. Sequential on purpose: concurrent CREATE DATABASE
  // calls naming the same TEMPLATE race on Postgres's "no other connections
  // to the template" rule and fail spuriously. DROP ... WITH (FORCE) (PG 13+)
  // evicts any connection a stale worker from a previous run still holds.
  // Every slot is dropped even when fewer are cloned, so a slot this run does
  // not provision can never hand a worker last run's rows.
  const cloneAdmin = postgres(adminUrl.toString(), {
    max: 1,
    connect_timeout: 5,
    onnotice: () => {},
  });
  const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;
  try {
    for (let worker = 1; worker <= TEST_MAX_WORKERS; worker++) {
      const workerDbName = decodeURIComponent(
        new URL(deriveWorkerDatabaseUrl(testUrl, String(worker))).pathname.slice(1),
      );
      await cloneAdmin.unsafe(
        `DROP DATABASE IF EXISTS ${quote(workerDbName)} WITH (FORCE)`,
      );
      if (worker > clones) continue;
      await cloneAdmin.unsafe(
        `CREATE DATABASE ${quote(workerDbName)} TEMPLATE ${quote(dbName)}`,
      );
    }
    console.log(
      `[test-db] provisioned ${clones} per-worker clones ("${dbName}_w1"…"_w${clones}")`,
    );
  } catch (err) {
    console.warn(
      `[test-db] per-worker clone provisioning failed (${(err as Error).message}). ` +
        `DB-backed suites will fail loudly; unit tests are unaffected.`,
    );
  } finally {
    await cloneAdmin.end({ timeout: 1 });
  }
}
