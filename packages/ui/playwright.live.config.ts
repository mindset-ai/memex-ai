import { defineConfig, devices } from "@playwright/test";

// spec-585 t-9 (ac-38, std-17): the in-app agents' LIVE tier — browser part.
//
// Runs against an ALREADY-RUNNING Memex (a deployed env, or a local server configured
// for a Mindset Sandbox) with the REAL Mindset bundle: no fake, no webServer. One
// real read-only turn proves the element loads, the session mints, the agent runs on
// Mindset and calls a Memex page tool that the server answers. It costs a real
// inference, so it runs post-deploy (std-17), never in the PR suite.
//
//   LIVE_BASE_URL       the host, e.g. https://int.memex.ai
//   LIVE_NAMESPACE      <namespace>/<memex> the session user can read
//   LIVE_SESSION_TOKEN  that user's Memex session JWT (omit for a local dev-session host)
export default defineConfig({
  testDir: "./e2e-live",
  testMatch: "**/*.live.spec.ts",
  timeout: 120_000,
  expect: { timeout: 30_000 },
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: process.env.LIVE_BASE_URL,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
