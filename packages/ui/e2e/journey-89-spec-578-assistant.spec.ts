import { test, expect, tenantPath, bareUrl, seedOpenDecision } from "./helpers/index.js";
import type { Page } from "@playwright/test";
import { seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-10a — the PR-gate journey (std-28) for the Spec assistant on the new page.
//
// With the switch on, the shell's assistant works on the open Spec: it is bound to it
// (no "Open a Spec to start chatting"), and an empty thread opens on the Spec's next
// step in the gate line's own words.
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";
const T1 = "the assistant on the new Spec page works on the open Spec and opens on the gate line's next step";

installAcEmission(test, import.meta.url, { [T1]: [`${SPEC}/acs/ac-28`, `${SPEC}/acs/ac-29`, `${SPEC}/acs/ac-45`] });

async function setSwitch(page: Page, on: boolean) {
  await page.goto(bareUrl("/settings/profile"));
  const toggle = page.getByRole("switch", { name: /new design/i });
  if ((await toggle.getAttribute("aria-checked")) !== String(on)) await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", String(on));
}

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j89a") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Assistant journey" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "specify" });
  await seedOpenDecision({ memexId: tenant.memexId, docId: spec.docId, title: "Pick a store", options: [{ label: "A" }, { label: "B" }] });

  await setSwitch(page, true);
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("specify-lens")).toBeVisible({ timeout: 15_000 });

  // Bound to the open Spec: the composer is live (it is disabled until the assistant
  // has a Spec, which only setDocId gives it — the review buttons alone don't).
  const input = page.getByTestId("chat-input");
  await expect(input).toBeEnabled();
  await expect(input).toHaveAttribute("placeholder", "Ask me anything...");

  // The next step, in the gate line's own words.
  const next = page.getByTestId("assistant-next-step");
  await expect(next).toBeVisible();
  const pageGate = page.getByTestId("spec-map-page").getByTestId("phase-directive");
  await expect(pageGate).toContainText("1 Decision");
  await expect(next.getByTestId("phase-directive")).toHaveText((await pageGate.textContent()) ?? "");

  // t-14 (ac-45): the prototype's chat — the card is a grey bubble, set apart from the
  // panel behind it; its label wears the display face; the composer is grey too.
  const bg = (l: ReturnType<typeof page.getByTestId>) => l.evaluate((el) => getComputedStyle(el).backgroundColor);
  const panelBg = await page.getByTestId("chat-grounding-line").evaluate((el) => {
    let n: Element | null = el;
    while (n && getComputedStyle(n).backgroundColor === "rgba(0, 0, 0, 0)") n = n.parentElement;
    return n ? getComputedStyle(n).backgroundColor : "";
  });
  const bubbleBg = await bg(next);
  expect(bubbleBg).not.toBe(panelBg);
  expect(await bg(page.getByTestId("chat-input"))).toBe(bubbleBg);
  expect(await next.getByText("Next step").evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/^"Chakra Petch"/);

  await setSwitch(page, false);
});
