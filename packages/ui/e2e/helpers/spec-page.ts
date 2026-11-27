// spec-645 — driving the one Spec page from a journey. The page has a stepper (Draft…
// Done) that only views, a ⋯ menu for every Spec action, and a Build view of four
// grouped lists whose settled items fold until asked for; an item opens in a drawer.
import { expect, type Locator, type Page } from "@playwright/test";

type Phase = "draft" | "specify" | "build" | "verify" | "done";

/** View one phase of the open Spec (moves nothing). */
export async function viewPhase(page: Page, phase: Phase): Promise<void> {
  await page.getByRole("navigation", { name: /phase levels/i }).locator(`[data-level="${phase}"]`).click({ timeout: 15_000 });
  await expect(page.getByTestId(`lens-${phase}`)).toBeVisible({ timeout: 15_000 });
}

/** The Build view's item for a handle (dec-N, ac-N, t-N, issue-N). */
export function buildItem(page: Page, handle: string): Locator {
  return page.locator(`[data-testid="map-node"][data-handle="${handle}"]`);
}

/** Open an item in the Build view's drawer — viewing Build and unfolding its group's
 *  settled items first when it is folded — and return the drawer. */
export async function openBuildItem(page: Page, handle: string): Promise<Locator> {
  if (!(await page.getByTestId("lens-build").isVisible().catch(() => false))) await viewPhase(page, "build");
  const item = buildItem(page, handle);
  if ((await item.count()) === 0) {
    const kind = handle.startsWith("dec-") ? "decision" : handle.startsWith("ac-") ? "ac" : handle.startsWith("t-") ? "task" : "issue";
    const more = page.getByTestId("build-groups").locator(`[data-group="${kind}"]`).getByRole("button", { name: /^Show \d+ settled$/ });
    if (await more.count()) await more.click();
  }
  await item.click({ timeout: 15_000 });
  const drawer = page.getByRole("region", { name: handle });
  await expect(drawer).toBeVisible();
  return drawer;
}

/** Choose an item from the Spec page's ⋯ menu. */
export async function chooseSpecAction(page: Page, item: string | RegExp): Promise<void> {
  await page.getByTestId("spec-byline").getByRole("button", { name: /^Actions for / }).click();
  await page.getByRole("menuitem", { name: item }).click();
}

/** Move the Spec forward from the gate box, confirming (a blocked move goes deliberately). */
export async function moveSpecForward(page: Page): Promise<void> {
  await page.getByTestId("gate-move").click({ timeout: 15_000 });
  const dialog = page.getByTestId("phase-move-dialog");
  await dialog.getByRole("button", { name: /^Move to / }).click();
  await expect(dialog).toHaveCount(0, { timeout: 15_000 });
}
