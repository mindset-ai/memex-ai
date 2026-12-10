import type { Page, Route } from "@playwright/test";
import { test, expect, tenantPath, emitAcEvents } from "./helpers/index.js";
import { seedOrgTenant, seedSpec } from "./helpers/retained.js";

// Journey 135 (spec-665 t-6, ac-6) — the Specs board never sits on an endless spinner.
//
//   1. The board API fails: the page says it is having trouble loading, with a Retry.
//      The API comes back, Retry re-runs the load, and the Specs show.
//   2. The board API hangs: after the timeout the same trouble state shows (the request
//      is abandoned), and Retry recovers once the API answers again.
//
//   3. (spec-676 t-5, ac-6 / ac-19) While the board keeps failing, a reload the live
//      stream asks for is not sent inside the backoff window (5 s after the first
//      failure, 10 s after the second), and Retry still loads at once.
//
// The outage is simulated with route interception on the board's own request
// (GET /api/<ns>/<memex>/docs?type=spec…), so nothing else on the page is touched.

const AC6 = "mindset-prod/memex-building-itself/specs/spec-665/acs/ac-6";
const FIRST_OPEN_MS = 30_000;

const BACKOFF_TITLE = "a failing board waits before an automatic reload, and Retry loads at once";
const BACKOFF_ACS = [
  "mindset-prod/memex-building-itself/specs/spec-676/acs/ac-6",
  "mindset-prod/memex-building-itself/specs/spec-676/acs/ac-19",
];

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  await emitAcEvents(
    testInfo.title === BACKOFF_TITLE ? BACKOFF_ACS : [AC6],
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-136-spec-665-board-retry.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

type Outage = "fail" | "hang" | "up";

/** Intercept only the board's list request; `state.mode` decides what it gets. */
async function interceptBoard(page: Page, state: { mode: Outage; hits: number; at?: number[] }) {
  await page.route(
    (url) => /\/api\/.+\/docs$/.test(url.pathname) && url.searchParams.get("type") === "spec",
    async (route: Route) => {
      if (route.request().method() !== "GET") return route.continue();
      state.hits += 1;
      state.at?.push(Date.now());
      if (state.mode === "fail") {
        return route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "Simulated outage" }),
        });
      }
      if (state.mode === "hang") return; // never answered — the page must give up on it
      return route.continue();
    },
  );
}

async function seedBoard(slug: string) {
  const tenant = await seedOrgTenant({ slug });
  await seedSpec({ memexId: tenant.memexId, title: "Survives the outage" });
  return tenant;
}

test("a failed board load shows the trouble state, and Retry recovers", async ({ page, resources }) => {
  const tenant = await seedBoard(resources.slug("j135a"));
  const state = { mode: "fail" as Outage, hits: 0 };
  await interceptBoard(page, state);

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/specs"));

  const trouble = page.getByTestId("board-load-trouble");
  await expect(trouble).toBeVisible({ timeout: FIRST_OPEN_MS });
  await expect(trouble.getByRole("alert")).toContainText("We're having trouble loading your Specs.");
  const retry = trouble.getByRole("button", { name: "Retry" });
  await expect(retry).toBeVisible();
  await expect(page.getByTestId("spec-list")).toHaveCount(0);

  // The API comes back; Retry (from the keyboard) re-runs the load.
  state.mode = "up";
  const hitsBefore = state.hits;
  await retry.focus();
  await page.keyboard.press("Enter");

  await expect(page.getByTestId("spec-list")).toBeVisible({ timeout: FIRST_OPEN_MS });
  await expect(page.getByText("Survives the outage")).toBeVisible();
  await expect(trouble).toHaveCount(0);
  expect(state.hits).toBeGreaterThan(hitsBefore);
});

test("a board load that hangs gives up after the timeout, and Retry recovers", async ({ page, resources }) => {
  const tenant = await seedBoard(resources.slug("j135b"));
  const state = { mode: "hang" as Outage, hits: 0 };
  await interceptBoard(page, state);

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/specs"));

  // Loading first, then — after the ~10 s timeout — the trouble state, not a spinner.
  const trouble = page.getByTestId("board-load-trouble");
  await expect(trouble).toBeVisible({ timeout: FIRST_OPEN_MS });
  await expect(trouble.getByRole("alert")).toContainText("The server did not respond in time.");

  state.mode = "up";
  await trouble.getByRole("button", { name: "Retry" }).click();

  await expect(page.getByTestId("spec-list")).toBeVisible({ timeout: FIRST_OPEN_MS });
  await expect(page.getByText("Survives the outage")).toBeVisible();
  await expect(trouble).toHaveCount(0);
});

test(BACKOFF_TITLE, async ({ page, resources }) => {
  const tenant = await seedBoard(resources.slug("j136c"));
  const state = { mode: "fail" as Outage, hits: 0, at: [] as number[] };
  await interceptBoard(page, state);

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/specs"));
  const trouble = page.getByTestId("board-load-trouble");
  await expect(trouble).toBeVisible({ timeout: FIRST_OPEN_MS });
  const afterFirstFailure = state.hits;

  // A change arrives on the live stream (a real mutation, through the bus). Before
  // spec-676 the board reloaded for it at once; now that reload waits out the 5 s.
  await seedSpec({ memexId: tenant.memexId, title: "Arrives during the outage" });
  await page.waitForTimeout(2_500);
  expect(state.hits).toBe(afterFirstFailure);

  // It is sent once the window closes: one reload, no sooner than 5 s after the failure.
  await expect.poll(() => state.hits, { timeout: 15_000 }).toBe(afterFirstFailure + 1);
  const firstWait = state.at[state.at.length - 1] - state.at[state.at.length - 2];
  expect(firstWait).toBeGreaterThanOrEqual(4_900);

  // That reload failed too, so the next automatic one is at least 10 s away. Another
  // change arrives and waits; Retry does not.
  await seedSpec({ memexId: tenant.memexId, title: "Arrives while backed off" });
  await page.waitForTimeout(2_000);
  expect(state.hits).toBe(afterFirstFailure + 1);

  state.mode = "up";
  const clickedAt = Date.now();
  await trouble.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByTestId("spec-list")).toBeVisible({ timeout: FIRST_OPEN_MS });
  expect(state.hits).toBe(afterFirstFailure + 2);
  // Sent on the click, well inside the 10 s window that was still open.
  expect(state.at[state.at.length - 1] - clickedAt).toBeLessThan(2_000);
  expect(state.at[state.at.length - 1] - state.at[state.at.length - 2]).toBeLessThan(9_000);
  await expect(page.getByText("Arrives while backed off")).toBeVisible();
  await expect(trouble).toHaveCount(0);

  // The reload that was waiting was cancelled by Retry: nothing more is sent when its
  // window would have closed.
  await page.waitForTimeout(9_000);
  expect(state.hits).toBe(afterFirstFailure + 2);
});
