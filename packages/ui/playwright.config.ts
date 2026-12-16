import { defineConfig, devices } from "@playwright/test";

// t-15 E2E test config. Runs in dev mode (no GOOGLE_CLIENT_ID) so AuthContext uses the
// hardcoded dev@memex.ai fallback — the admin never hits the Google login screen. Multi-user
// journeys seed additional users in the DB directly via the e2e helpers.
//
// Environment variables (optional):
//   E2E_BASE_URL     — admin URL (default http://localhost:5173)
//   E2E_API_URL      — API URL (default http://localhost:8090)
//   E2E_DATABASE_URL — the database the e2e server runs against (default: the local `memex`
//                      database on PGHOST/PGPORT, read from the repo-root .env by the Makefile)
//   E2E_UI_PORT / E2E_SERVER_PORT — UI and API ports; `make e2e` / `make e2e-cold` derive
//                      them per workspace (scripts/ci/workspace-alloc.mjs)
//   E2E_SKIP_WEBSERVER=1 — skip auto-starting server+admin (useful when they're already running)

// UI dev-server port. `make e2e` / `make e2e-cold` pass the workspace's derived port as
// E2E_UI_PORT, and the webServer below hands it to Vite as VITE_PORT; 5173 is only the
// fallback for a bare `playwright test`.
const ADMIN_PORT = Number(process.env.E2E_UI_PORT ?? 5173);
// Use 8090 by default so E2E can coexist with a dev server already on 8080. Vite reads
// VITE_API_PROXY to forward /api/* to this port.
const SERVER_PORT = Number(process.env.E2E_SERVER_PORT ?? 8090);
// The local Postgres server is DECLARED, not guessed (spec-524): PGHOST / PGPORT, which
// the Makefile exports from the repo-root .env. With no PGPORT the url carries no port and
// the driver applies its own default, exactly as scripts/ci/workspace-alloc.mjs does — so
// an undeclared machine, CI included, resolves to the same server as before.
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  `postgresql://postgres:postgres@${process.env.PGHOST || "localhost"}${
    process.env.PGPORT ? `:${process.env.PGPORT}` : ""
  }/memex`;

// How long each webServer may take to answer. Playwright starts them one after the
// other, so a slow server boot eats the whole budget before the UI is even started.
// 60s was measured too tight on a loaded Windows workstation: the API (`tsx watch`)
// took 8-36s to answer /api/health from cold, and a full e2e-cold run failed outright
// with "Timed out waiting 60000ms from config.webServer" four times in one day.
// A healthy boot is unaffected; only a boot that would otherwise fail waits longer.
const WEB_SERVER_BOOT_MS = 180_000;

export default defineConfig({
  testDir: "./e2e",
  // spec-539: journeys are `*.spec.ts` — ONLY. Playwright's default testMatch also
  // collects `*.test.ts`, which silently swept up the vitest unit test that dec-3 put
  // beside its subject at `e2e/helpers/emit-ac.test.ts` and ran it under the Playwright
  // runner, where a vitest `describe`/`tagAc` throws "Vitest failed to find the current
  // suite" — killing all three e2e shards in CI while every local `--grep`-filtered run
  // stayed green, because a filter never collected the file. Pinning the pattern closes
  // the class, not just that one file.
  testMatch: "**/*.spec.ts",
  // spec-172 dec-3: name the dev user once per run, AFTER webServer boots (Playwright starts
  // webServers before globalSetup), so a cold DB doesn't route every journey into Onboarding.
  // See e2e/global-setup.ts.
  globalSetup: "./e2e/global-setup.ts",
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: false, // tests mutate shared DB; run serially to avoid cross-test pollution
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: [
    [process.env.CI ? "github" : "list"],
    // spec-616 t-18: per-test durations, which `github` does not log. Each shard
    // summarises and uploads this file (scripts/ci/e2e-durations.mjs) so the shards
    // can be balanced by time rather than by test count.
    ...(process.env.CI ? [["json", { outputFile: "e2e-durations/report.json" }] as const] : []),
    // spec-181 ac-16: suite-level pass/fail emission (see the reporter header).
    ["./e2e/spec-181-ac16-reporter.ts"],
  ],
  use: {
    baseURL: process.env.E2E_BASE_URL ?? `http://localhost:${ADMIN_PORT}`,
    trace: "retain-on-failure",
    video: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: process.env.E2E_SKIP_WEBSERVER
    ? undefined
    : [
        {
          // GOOGLE_CLIENT_ID is explicitly unset so sessionMiddleware takes the dev-user
          // bypass; otherwise packages/server/.env would leak into the test run and every
          // request would 401 without a real Google token.
          //
          // DEV_USER_EMAIL is unset for the SAME reason, and its absence cost five
          // weeks (spec-568). The bypass resolves the caller from it, so a developer
          // whose packages/server/.env names their own address had every journey's
          // API call authenticated as a person the seeded tenants grant nothing to.
          // canReadMemex then returns false and [per std-7] that surfaces as 404, not
          // 403 — indistinguishable from a missing resource. Fourteen journeys failed
          // locally and passed in CI for exactly this, because CI has no .env at all.
          // The list above is the mechanism for refusing that leak; this variable was
          // simply never added to it.
          //
          // It is pinned to the value the suite wants, NOT to "". The two variables
          // are read differently and the difference is load-bearing:
          //   session.ts:117  const missingClientId = !process.env.GOOGLE_CLIENT_ID;
          //   session.ts:65   process.env.DEV_USER_EMAIL ?? "dev@memex.ai"
          // `!` treats "" as absent, so GOOGLE_CLIENT_ID="" works. `??` does not —
          // "" is a value, so DEV_USER_EMAIL="" makes the bypass resolve an EMPTY
          // address: a third wrong principal rather than the default. That was tried
          // and the suite stayed red. Say what you mean.
          //
          // NOTE: Stop any locally-running `make dev` before running E2E — a reused server
          // that has GOOGLE_CLIENT_ID set (from .env) will render the LoginScreen instead of
          // the dev-user auto-bootstrap the tests depend on.
          // MEMEX_ANTHROPIC_FAKE=1 swaps the Anthropic SDK for a deterministic in-memory
          // double; Playwright drives its queue via POST /api/__test__/anthropic-queue.
          // See packages/server/src/agent/anthropic-fake.ts.
          // SLACK_TOKEN_ENCRYPTION=plaintext: the real server refuses to start without
          // KMS_KEY_NAME unless this dev escape hatch is set (services/.ee/slack/crypto.ts).
          // Locally it would leak in from packages/server/.env; the e2e webServer has no
          // .env, so pass it through explicitly (CI sets it as a job env var).
          // JOURNEY_PREVIEW_DOMAINS=memex.ai: the dev user (dev@memex.ai) can drive the
          // operator journey-preview (?preview=<step>), so the onboarding-tracker journeys
          // can still render a tracker step deterministically now that spec-470/473's hero
          // owns the live spec-less /home. Preview only activates on an explicit ?preview=
          // query, so every other journey is unaffected.
          // spec-512 dec-3: MEMEX_WORKSPACE_ID is threaded through so this server
          // advertises WHICH working copy started it on /api/health. Without it,
          // `reuseExistingServer` below silently adopts another worktree's server
          // and every journey runs against that branch's code while reporting a
          // pass. e2e/global-setup.ts refuses to proceed on a mismatch.
          // APP_BASE_URL: spec-515 t-10. Server-side URL builders read it, and it is
          // NOT in packages/server/.env, so it would default to `https://memex.ai`
          // (services/email/unsubscribe-token.ts). A journey that follows a
          // product-built link would then navigate to PRODUCTION instead of the
          // build under test — silently green while proving nothing. Pin it to the
          // e2e API origin: the unsubscribe pages are server-rendered, so no Vite
          // proxy hop is needed for them.
          // COST_PANEL_MEMEXES="*": spec-552 t-6. The cost card's rollout gate
          // defaults CLOSED, so without this every journey would see the card
          // absent and the populated states would be unreachable. "*" is also
          // exactly what int runs with (dec-8), so the journey exercises the
          // same configuration the deployed environment has.
          //
          // The value is STATIC for the whole run, which is a real limit worth
          // knowing: a journey cannot flip the gate mid-run, so the ABSENT
          // state is proven at the component tier (CostPanelCard renders null)
          // and the API tier (both closed responses are byte-identical), not
          // here. Making it flippable would mean either a deterministic tenant
          // slug — which breaks CI retries, since seed-org is not idempotent —
          // or a test endpoint that mutates server env, which is worse than the
          // coverage it buys.
          //
          // The variables ride `env`, not a `VAR=x cmd` prefix: Playwright runs the
          // command through the platform shell, and cmd.exe on Windows has no such
          // syntax (it tried to run `COST_PANEL_MEMEXES` as a program). Playwright
          // layers `env` over process.env, so the effect on POSIX is unchanged.
          command: "pnpm --filter @memex/server dev",
          env: {
            COST_PANEL_MEMEXES: "*",
            // spec-692: the hidden Outcome page's allow-list (default closed). One fixed Memex,
            // which e2e/.ee/outcomes/journey-139 seeds at this slug, so the same journey can show a Memex OFF
            // the list getting not-found. Static for the run, like COST_PANEL_MEMEXES.
            OUTCOME_PAGE_MEMEXES: "outcome-journey-692/onboarding",
            GOOGLE_CLIENT_ID: "",
            DEV_USER_EMAIL: "dev@memex.ai",
            MEMEX_ANTHROPIC_FAKE: "1",
            MEMEX_MINDSET_FAKE: "1",
            // spec-665: accepted test events reach their AC's verdict only once the drain
            // worker applies them; the e2e server runs it, as memex-ingest does in deploys.
            MEMEX_INGEST_WORKER: "1",
            JOURNEY_PREVIEW_DOMAINS: "memex.ai",
            APP_BASE_URL: `http://localhost:${SERVER_PORT}`,
            SLACK_TOKEN_ENCRYPTION: process.env.SLACK_TOKEN_ENCRYPTION ?? "plaintext",
            DATABASE_URL,
            MEMEX_WORKSPACE_ID: process.env.MEMEX_WORKSPACE_ID ?? "",
            PORT: String(SERVER_PORT),
          },
          url: `http://localhost:${SERVER_PORT}/api/health`,
          reuseExistingServer: !process.env.CI,
          timeout: WEB_SERVER_BOOT_MS,
          stdout: "ignore",
          stderr: "pipe",
        },
        {
          // Same rationale for VITE_GOOGLE_CLIENT_ID on the admin side — the AuthContext
          // auto-bootstraps a dev session only when this env var is empty.
          command: "pnpm --filter @memex/ui dev",
          env: {
            VITE_GOOGLE_CLIENT_ID: "",
            VITE_PORT: String(ADMIN_PORT),
            VITE_API_PROXY: `http://localhost:${SERVER_PORT}`,
          },
          url: `http://localhost:${ADMIN_PORT}`,
          reuseExistingServer: !process.env.CI,
          timeout: WEB_SERVER_BOOT_MS,
          stdout: "ignore",
          stderr: "pipe",
        },
      ],
});
