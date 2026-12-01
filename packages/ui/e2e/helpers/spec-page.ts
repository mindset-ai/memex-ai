// spec-page redesign — driving the Spec page from a journey. Every Spec action sits in
// the ⋯ menu in the fixed bar, found by the `spec-byline` wrapper it has always had.
import type { Page } from "@playwright/test";

/** Choose an item from the Spec page's ⋯ menu. */
export async function chooseSpecAction(page: Page, item: string | RegExp): Promise<void> {
  await page.getByTestId("spec-byline").getByRole("button", { name: /^Actions for / }).click();
  await page.getByRole("menuitem", { name: item }).click();
}
