// Test-database derivation (see std-9 §local development).
//
// Tests must never run against the dev database: integration/API suites
// truncate and mutate rows out from under a `make dev` server, and a branch
// with different migrations would rewrite the shared schema. Instead, vitest
// (the vitest.config.ts `env` block + vitest.global-setup.ts) rewrites
// DATABASE_URL to a per-worktree database — `<base>_test_<sha1(worktreeRoot)[0:8]>` — so the
// dev server and any number of parallel worktrees each get their own DB on
// the same local Postgres, with zero .env divergence.
//
// Escape hatch: set MEMEX_TEST_DATABASE_URL to use an exact URL verbatim.

import { createHash } from "node:crypto";
import { availableParallelism } from "node:os";

const DERIVED_SUFFIX = /_test_[0-9a-f]{8}$/;
const WORKER_SUFFIX = /_w\d+$/;

// Worker-count ceiling shared by vitest.config.ts (`maxWorkers`) and
// vitest.global-setup.ts (how many per-worker clones to provision) so they
// always agree. Capped at 8: each worker holds its own postgres-js pool
// (DB_POOL_MAX, default 5), so 8 workers ≈ 40 connections — comfortably
// inside a default local max_connections=100 alongside a `make dev` server.
//
// MEMEX_TEST_MAX_WORKERS (1-8) overrides the CPU-derived default. CI sets it: a
// 2-vCPU runner derives ONE worker, which left half of each server shard idle
// (spec-616 t-12). A value outside 1-8 is refused, never replaced by the default.
const MAX_WORKERS_CAP = 8;

function resolveTestMaxWorkers(): number {
  const raw = process.env.MEMEX_TEST_MAX_WORKERS;
  if (raw === undefined || raw === "") {
    return Math.min(MAX_WORKERS_CAP, Math.max(1, availableParallelism() - 1));
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > MAX_WORKERS_CAP) {
    throw new Error(
      `MEMEX_TEST_MAX_WORKERS must be an integer from 1 to ${MAX_WORKERS_CAP}, got ${JSON.stringify(raw)}. Fix it or unset it to use the CPU-derived default.`,
    );
  }
  return n;
}

export const TEST_MAX_WORKERS = resolveTestMaxWorkers();

// How many per-worker clones vitest.global-setup.ts provisions (spec-616 t-8). Each
// costs ~0.6 s, so a run naming fewer test files than worker slots provisions only as
// many clones as it has files: vitest never starts more workers than files, so no
// worker's VITEST_POOL_ID exceeds the count. `selectedFiles` undefined means the run
// named no files (or the count is unknowable): every slot, as before. Watch mode always
// gets every slot, because a rerun can widen past the first selection.
export function workerCloneCount(opts: {
  selectedFiles: number | undefined;
  watch: boolean;
  maxWorkers: number;
}): number {
  if (opts.watch || opts.selectedFiles === undefined) return opts.maxWorkers;
  return Math.max(1, Math.min(opts.selectedFiles, opts.maxWorkers));
}

// Pure derivation: replace the database name with `<base>_test_<hash>`,
// preserving credentials/host/port/query. Idempotent on already-derived URLs.
export function deriveTestDatabaseUrl(
  baseUrl: string,
  worktreeRoot: string,
): string {
  const url = new URL(baseUrl);
  const baseName = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (DERIVED_SUFFIX.test(baseName)) return baseUrl;
  // Postgres identifiers cap at 63 chars; sanitised base (≤40) + suffix (14) fits.
  const safeBase =
    (baseName || "memex").toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 40);
  const hash = createHash("sha1").update(worktreeRoot).digest("hex").slice(0, 8);
  url.pathname = `/${safeBase}_test_${hash}`;
  return url.toString();
}

// Per-WORKER derivation on top of the per-worktree URL: `<testDb>_w<poolId>`.
// vitest runs test files in parallel workers (fileParallelism); files in
// different workers would trample each other's rows on a shared database, so
// each worker slot gets its own clone (created by vitest.global-setup.ts via
// CREATE DATABASE ... TEMPLATE, picked up by vitest.worker-db.setup.ts inside
// the worker — the only place VITEST_POOL_ID is visible). Idempotent on
// already-suffixed URLs because setup files re-run per test file under
// vitest's default isolation.
export function deriveWorkerDatabaseUrl(
  testUrl: string,
  poolId: string,
): string {
  const url = new URL(testUrl);
  const name = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (WORKER_SUFFIX.test(name)) return testUrl;
  const id = poolId.replace(/[^0-9]/g, "") || "0";
  // Worktree-derived names cap at 54 chars (see deriveTestDatabaseUrl); the
  // `_wN` suffix keeps the result inside Postgres's 63-char identifier limit.
  url.pathname = `/${name}_w${id}`;
  return url.toString();
}

// ── Restricted-role RLS test harness (spec-440 dec-1) ────────────────────────
//
// The default suite connects as the DB owner (`postgres`), which BYPASSES RLS
// (std-36: ENABLE, NO FORCE), so a missing `app.memex_id` is invisible in test.
// The RLS project (vitest.rls.config.ts) connects the singleton AS the real
// prod runtime role `memex_app` — a non-owner, NOBYPASSRLS role that is SUBJECT
// to every `*_memex_isolation` policy — so a context-less write to a gated table
// FAILS in test exactly as it does in prod. `memex_app` is NOLOGIN by default
// (prod grants login via a deploy secret); the RLS global-setup enables LOGIN on
// it with this fixed password, in the TEST cluster only. Its table grants are
// already in the migrated template (migration 0081), inherited by every clone.
export const RLS_TEST_ROLE = "memex_app";
export const RLS_TEST_ROLE_PASSWORD = "memex_app_test_only";

/** Rewrite a connection URL to authenticate as the restricted RLS runtime role
 * (`memex_app`). Preserves host/port/database/query — only credentials change. */
export function deriveRestrictedRoleUrl(url: string): string {
  const u = new URL(url);
  u.username = RLS_TEST_ROLE;
  u.password = RLS_TEST_ROLE_PASSWORD;
  return u.toString();
}

// The local Postgres SERVER, read rather than guessed (spec-524 dec-2/dec-7,
// [per std-50]). PGHOST/PGPORT are libpq's own variables, so the same
// declaration steers this resolver, the e2e allocator, and the bare
// psql/dropdb/createdb calls in the Makefile without any of them being told.
//
// With no PGPORT the url carries NO port: postgres-js resolves it
// (`src/index.js:439` — `port = o.port || url.port || env.PGPORT || 5432`), and
// so does libpq. The driver owns that default; this repo does not restate it,
// which is why a wrong guess can no longer drift out of sync here.
//
// Deliberately duplicated in scripts/ci/workspace-alloc.mjs rather than shared:
// four lines of string building is a smaller cost than a dependency from the
// server package into scripts/ci. Keep the two in step.
function localBaseUrl(env: Record<string, string | undefined>): string {
  const host = env.PGHOST || "localhost";
  const port = env.PGPORT ? `:${env.PGPORT}` : "";
  return `postgresql://postgres:postgres@${host}${port}/memex`;
}

// Env-aware resolution used by both vitest.config.ts (worker env override)
// and vitest.global-setup.ts (create/migrate) so they always agree on the
// same database.
export function resolveTestDatabaseUrl(
  env: Record<string, string | undefined> = process.env,
  worktreeRoot: string = process.cwd(),
): string {
  if (env.MEMEX_TEST_DATABASE_URL) return env.MEMEX_TEST_DATABASE_URL;
  const base = env.DATABASE_URL ?? localBaseUrl(env);
  return deriveTestDatabaseUrl(base, worktreeRoot);
}
