import { test, expect, tenantPath, bareUrl, seedOpenDecision } from "./helpers/index.js";
import type { Page } from "@playwright/test";
import { seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";
import { agentContext, waitForAgent } from "./helpers/mindset-fake.js";

// spec-578 t-10a — the PR-gate journey (std-28) for the Spec assistant on the new page.
//
// With the switch on, the shell's assistant works on the open Spec: it is bound to it
// (no "Open a Spec to start chatting"), and an empty thread opens on the Spec's next
// step in the gate line's own words.
//
// spec-585 REPLACED CLAIMS: the assistant is a Mindset agent (the e2e server mounts the
// fake element). "Bound to the open Spec" was proven by Memex's chat-input being
// enabled with the Spec placeholder; it is now proven by the agent's server-derived
// situational awareness naming this Spec. The composer is Mindset's, so its grey fill
// (ac-52's "the composer is grey too") is Mindset's theme and no longer a Memex-owned
// claim this journey can make; the next-step bubble and its display-face label are.
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";
const T1 = "the assistant on the new Spec page works on the open Spec and opens on the gate line's next step";

installAcEmission(test, import.meta.url, { [T1]: [`${SPEC}/acs/ac-28`, `${SPEC}/acs/ac-29`, `${SPEC}/acs/ac-52`, "mindset-prod/memex-building-itself/specs/spec-585/acs/ac-18"] });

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

  // Bound to the open Spec: the Spec agent mounted with this Spec as its subject, and
  // its composer is live.
  await waitForAgent(page);
  expect((await agentContext(page)).specRef).toBe(`${tenant.namespaceSlug}/${tenant.memexSlug}/specs/${spec.handle}`);
  await expect(page.getByTestId("mindset-fake-input")).toBeEnabled();

  // The next step, in the gate line's own words.
  const next = page.getByTestId("assistant-next-step");
  await expect(next).toBeVisible();
  const pageGate = page.getByTestId("spec-map-page").getByTestId("phase-directive");
  await expect(pageGate).toContainText("1 Decision");
  await expect(next.getByTestId("phase-directive")).toHaveText((await pageGate.textContent()) ?? "");

  // t-14 (ac-52): the prototype's chat — the card is a grey bubble, set apart from the
  // panel behind it; its label wears the display face.
  const bg = (l: ReturnType<typeof page.getByTestId>) => l.evaluate((el) => getComputedStyle(el).backgroundColor);
  const panelBg = await page.getByTestId("chat-grounding-line").evaluate((el) => {
    let n: Element | null = el;
    while (n && getComputedStyle(n).backgroundColor === "rgba(0, 0, 0, 0)") n = n.parentElement;
    return n ? getComputedStyle(n).backgroundColor : "";
  });
  const bubbleBg = await bg(next);
  expect(bubbleBg).not.toBe(panelBg);
  expect(await next.getByText("Next step").evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/^"Chakra Petch"/);

  await setSwitch(page, false);
});
