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
// The outage is simulated with route interception on the board's own request
// (GET /api/<ns>/<memex>/docs?type=spec…), so nothing else on the page is touched.

const AC6 = "mindset-prod/memex-building-itself/specs/spec-665/acs/ac-6";
const FIRST_OPEN_MS = 30_000;

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  await emitAcEvents(
    [AC6],
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-135-spec-665-board-retry.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

type Outage = "fail" | "hang" | "up";

/** Intercept only the board's list request; `state.mode` decides what it gets. */
async function interceptBoard(page: Page, state: { mode: Outage; hits: number }) {
  await page.route(
    (url) => /\/api\/.+\/docs$/.test(url.pathname) && url.searchParams.get("type") === "spec",
    async (route: Route) => {
      if (route.request().method() !== "GET") return route.continue();
      state.hits += 1;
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
