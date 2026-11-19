import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import dotenv from "dotenv";
import { defineConfig } from "vitest/config";
import { resolveTestDatabaseUrl, TEST_MAX_WORKERS } from "./src/db/test-db-url.js";
// spec-616 t-11: fail a CI run that uses fewer workers than its job declares.
import { workerFloorPlugin } from "../../scripts/ci/worker-floor.mjs";

// spec-129 dec-8: surface the shared AC-emission key (MEMEX_EMIT_KEY) to the
// test workers from the REPO-ROOT .env (the single shared-secret home). This
// loading used to live in vitest.setup.ts (deleted); when the DATABASE_URL override moved
// to the `env` block below, the key loading must move with it or the suite
// emits keyless and every event is rejected 401 (swallowed, ac-16) — caught by
// src/__regression__/spec-129-ci-emission-key.regression.test.ts. Parsed without mutating
// process.env; injected only when present, so in CI (no .env file) the
// job-level MEMEX_EMIT_KEY env var is left untouched. Mirrors the same block in
// packages/shared/vitest.config.ts (which hand-rolls the parse — no dotenv dep).
function readRootEnv(): Record<string, string> {
  try {
    return dotenv.parse(
      readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../.env"), "utf8"),
    );
  } catch {
    return {}; // no root .env (e.g. CI) — harmless no-op
  }
}
const rootEnv = readRootEnv();

// Per-worktree test-database isolation (std-9 §local development): derive the
// isolated `<db>_test_<hash(worktree)>` URL HERE, at config-evaluation time,
// and inject it via the `env` block below so it's in place before any test
// module — db/connection.ts reads DATABASE_URL at import — connects.
//
// NOTE: this config is evaluated ONCE, in the main vitest process (an earlier
// comment here claimed per-worker evaluation; a probe disproved that —
// VITEST_POOL_ID is never visible at config-eval time). The per-WORKER hop
// (`_w<poolId>` clone, enabling fileParallelism) therefore happens in
// vitest.worker-db.setup.ts, which runs inside each worker.
// Escape hatch: MEMEX_TEST_DATABASE_URL pins an exact URL (workers still
// append their `_w<poolId>` suffix to it).
//
// The local packages/server/.env may contain DATABASE_URL (non-default host,
// port, or credentials). Parse it WITHOUT mutating process.env so that the
// same URL is used here (config time) and in vitest.global-setup.ts (which
// uses `import "dotenv/config"` — same file). Without this, the config falls
// back to the hardcoded default (localhost:5432/postgres) while global-setup
// uses the local .env, and workers connect to a different host than where the
// test databases were created.
function readLocalEnv(): Record<string, string> {
  try {
    return dotenv.parse(
      readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), ".env"), "utf8"),
    );
  } catch {
    return {};
  }
}
const localEnv = readLocalEnv();
const TEST_DATABASE_URL = resolveTestDatabaseUrl({ ...process.env, ...localEnv });

// spec-390: CI runs the suite in 3 collect-only shards
// (`vitest run --shard=N/3 --coverage --reporter=blob --coverage.thresholds.*=0`),
// then enforces the gate ONCE on the merged blobs in the `server-result` job
// (`vitest --merge-reports --coverage run`) [per spec-276 dec-2]. The shard step's
// CLI `--coverage.thresholds.*=0` flags zero only the GLOBAL thresholds — they do
// NOT override per-PATH (`'src/services/**': {...}`) threshold entries. So if the
// per-glob tiers were live on a shard, each shard would run checkThresholds against
// its OWN partial ~1/3 coverage and exit 1 (the failure test.yml's header warns
// about). Detect a shard run and emit collect-only thresholds there; the full
// tiered gate applies on the non-sharded merge job and on local full runs.
const isShardRun = process.argv.some(
  (a) => a === "--shard" || a.startsWith("--shard="),
);

export default defineConfig({
  plugins: [workerFloorPlugin("the server suite")],
  test: {
    globals: true,
    include: ["src/**/*.test.ts"],
    // DB-backed integration tests (seed → mutate → assert against a real Postgres)
    // routinely exceed vitest's 5s default when 8 workers contend on the DB under
    // full-suite load — surfacing as flaky `Test timed out in 5000ms`. Many such
    // tests already self-apply a 20s override; lift the floor to match so the suite
    // is robust to parallel load instead of relying on per-test bumps. Hooks (the
    // seeding `beforeAll`s) get more headroom still.
    testTimeout: 20_000,
    hookTimeout: 30_000,
    // globalSetup creates + migrates the per-worktree test database once per
    // run, in the main process, before any worker starts — then clones it
    // into one database per worker slot (TEMPLATE copy, milliseconds each).
    // Tests therefore never touch the dev database a `make dev` server is
    // using, and parallel workers never touch each other's data.
    globalSetup: ["./vitest.global-setup.ts"],
    // Two setup entries, order matters:
    //  1. vitest.worker-db.setup.ts — rewrites DATABASE_URL to this worker's
    //     own database clone (see that file for why this can't live in the
    //     `env` block). Must run before any test module imports
    //     db/connection.ts, and before the AC helper.
    //  2. AC emission helper (@memex-ai-ac/vitest per spec-89). Registers
    //     beforeEach/afterEach hooks at module load so any test calling
    //     tagAc('<canonical-ac-ref>') POSTs a pass/fail event to
    //     /api/test-events. Untagged tests are unaffected. The AC phone-home
    //     regression guard pins that this entry stays present (spec-89
    //     ac-1/ac-2).
    setupFiles: ["./vitest.worker-db.setup.ts", "@memex-ai-ac/vitest/setup"],
    // The __smoke__ suite hits a deployed live host over real HTTP (b-70). It is
    // explicitly OUT of the default run so local + CI never touch the network —
    // run it via `make smoke-int` / `make smoke-prod` (vitest.smoke.config.ts).
    // (Vitest's built-in defaults — node_modules, dist, config files — are
    // re-listed here because providing `exclude` overrides them.)
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      "**/cypress/**",
      "**/.{idea,git,cache,output,temp}/**",
      "**/{karma,rollup,webpack,vite,vitest,jest,ava,babel,nyc,cypress,tsup,build,eslint,prettier}.config.*",
      "src/__smoke__/**",
      // spec-440: the restricted-role RLS project (vitest.rls.config.ts) owns
      // these — they must run AS memex_app (RLS-subject), never under the owner
      // connection here, where RLS is bypassed and the assertion would be vacuous.
      "src/**/*.rls-restricted.test.ts",
    ],
    // Test files run in parallel workers; each worker owns a private clone of
    // the migrated test database (see vitest.worker-db.setup.ts), so DB-backed
    // suites can't interfere across workers. Within a file, tests still run
    // sequentially (sequence.concurrent: false) — same semantics as the old
    // fully-serial config, minus the wall-clock cost.
    fileParallelism: true,
    maxWorkers: TEST_MAX_WORKERS,
    sequence: {
      concurrent: false,
    },
    // Default env vars for tests so dev environments don't need GCP/OAuth credentials.
    // Each is the explicit dev escape hatch the corresponding production module provides;
    // see services/.ee/slack/crypto.ts for the SLACK_TOKEN_ENCRYPTION contract.
    // GOOGLE_CLIENT_ID is set to a placeholder so session middleware respects the test's
    // Bearer token instead of falling through to the dev-user auto-login (isDevMode()
    // returns false when GOOGLE_CLIENT_ID is set; see middleware/session.ts).
    env: {
      // spec-629: a local packages/server/.env may switch this on for `make dev`; tests
      // start from the production default and stub it where they need it on.
      NEW_EXPERIENCE_ENABLED: "",
      SLACK_TOKEN_ENCRYPTION: "plaintext",
      GOOGLE_CLIENT_ID: "test-google-client-id",
      // Pin the dev-mode user so local .env overrides (e.g. DEV_USER_EMAIL=frederic@mindset.ai)
      // don't leak into tests. session.ts reads this constant at module load time; dotenv/config
      // in connection.ts would otherwise set it from .env before session.ts is imported.
      // makeTestMemexWithDevAdmin hardcodes "dev@memex.ai" for the admin enrollment — this
      // must match what resolveDevUser() uses or listMemberships returns the wrong user.
      DEV_USER_EMAIL: "dev@memex.ai",
      // Per-worktree DB isolation: applied to process.env before any test
      // module loads, so db/connection.ts connects to the isolated database
      // (see TEST_DATABASE_URL above). Replaces the old vitest.setup.ts (deleted)
      // setupFile, which would have forced a two-entry setupFiles array and
      // broken the AC phone-home regression guard.
      DATABASE_URL: TEST_DATABASE_URL,
      // Shared AC-emission secrets from the repo-root .env (see readRootEnv
      // above) — the other job the vitest.setup.ts (retired) used to do.
      ...(rootEnv.MEMEX_EMIT_KEY ? { MEMEX_EMIT_KEY: rootEnv.MEMEX_EMIT_KEY } : {}),
      ...(rootEnv.MEMEX_EMIT ? { MEMEX_EMIT: rootEnv.MEMEX_EMIT } : {}),
      // spec-509 dec-2: MEMEX_HANDHOLD_SIGNUP_SEED is gone. It gated the spec-178 demo
      // seed and then the spec-426 starter-Spec seed; both are deleted, so there is no
      // provisioning Spec-seed hook left to switch off. Provisioning now seeds facets +
      // Standards only, and the guard that keeps it that way (user-namespaces.provisioning-dec6.test.ts,
      // spec-509 ac-13) is unconditional precisely because no env var gates it.
      //
      // spec-184: the default-Standards signup seed hook — a multi-insert seed on the
      // ensureUserNamespace path. Off suite-wide; the seed's
      MEMEX_DEFAULT_STANDARDS_SIGNUP_SEED: "off",
      // spec-340: same treatment for the default-facets auto-seed (on org creation AND
      // personal-memex creation). Off suite-wide so org/user-creation tests don't each
      // seed + clean up 16 facet rows; the seed's own suite stubs it back on per-test
      // (the gate reads env at call time).
      MEMEX_DEFAULT_FACETS_SEED: "off",
    },
    typecheck: { enabled: false },
    coverage: {
      // v8 provider is faster than istanbul and ships with vitest. See @vitest/coverage-v8.
      provider: "v8",
      reporter: ["text", "html", "json-summary"],
      reportsDirectory: "./coverage",
      // spec-390 (spec-388 dec-1): the gate measures the integration-covered surfaces,
      // not just unit-tested services. Before this, `include` was ["src/services/**"]
      // only, so the 234 DB-backed route/mcp/agent/middleware tests were INVISIBLE to
      // the gate — it flattered rather than protected. The include now spans the
      // surfaces those tests actually exercise. Entry points, type-only files, generated
      // migrations, and test scaffolding stay excluded so the ratio is meaningful.
      include: [
        "src/services/**/*.ts",
        "src/routes/**/*.ts",
        "src/mcp/**/*.ts",
        "src/agent/**/*.ts",
        "src/middleware/**/*.ts",
      ],
      exclude: [
        "**/*.test.ts",
        "**/*.integration.test.ts",
        "**/*.api.test.ts",
        "**/*.security.test.ts",
        "**/*.perf.test.ts",
        "**/*.regression.test.ts",
        "src/services/test-helpers.ts",
        // route/test scaffolding that is itself test infra, not gated product code.
        "src/routes/route-test-helpers.ts",
        "src/routes/__test__.ts",
      ],
      // spec-390 (spec-388 dec-1): TIERED, per-glob thresholds rather than one flat
      // floor. Logic-heavy dirs (services, middleware) hold a high bar; presentational/
      // glue dirs (routes/mcp/agent) sit on a ratchet-only "don't-let-it-slip" floor at
      // the honest post-expansion baseline, because the Playwright e2e suite is the
      // behavioural net for those [per std-28]. Each floor sits a few points BELOW the
      // 2026-06-24 measured actuals so the gate is stable, not flaky, and blocks on a
      // real per-dir slip rather than being masked by a global average. Coverage is a
      // merge-time aggregate enforced once on the merged shards [per spec-276 dec-2];
      // this config change takes effect in CI with NO workflow edit. Ratcheting these
      // floors upward is the deferred [L] item, out of spec-390's scope.
      //
      // Measured branch actuals → floor: services 73.7→70 (PRESERVES the original t-17
      // 80/80/70/80 exactly), middleware 84.8→80, agent 66.8→60, routes 59.2→55,
      // mcp 43.8→40 (lowest). The top-level default catches any file matched by the
      // include but not by a glob below.
      //
      // SHARD GUARD (see isShardRun above): on a collect-only shard run the per-PATH
      // tiers can't be zeroed by the CLI flags, so they'd fire against partial ~1/3
      // coverage and red the shard. Emit collect-only zeros there; the full tiered
      // gate lives on the non-sharded merge job + local full runs.
      thresholds: isShardRun
        ? { lines: 0, functions: 0, branches: 0, statements: 0 }
        : {
        lines: 70,
        functions: 70,
        branches: 40,
        statements: 70,
        "src/services/**": {
          lines: 80,
          functions: 80,
          branches: 70,
          statements: 80,
        },
        "src/middleware/**": {
          lines: 85,
          functions: 85,
          branches: 80,
          statements: 85,
        },
        "src/agent/**": {
          lines: 72,
          functions: 70,
          branches: 60,
          statements: 72,
        },
        "src/routes/**": {
          lines: 68,
          functions: 65,
          branches: 55,
          statements: 68,
        },
        "src/mcp/**": {
          lines: 55,
          functions: 65,
          branches: 40,
          statements: 55,
        },
      },
    },
  },
});
