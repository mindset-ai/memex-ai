import { test, expect, tenantPath, seedOpenDecision } from "./helpers/index.js";
import { seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";
import { agentContext, openAgent } from "./helpers/mindset-fake.js";

// spec-578 t-10a — the PR-gate journey (std-28) for the Spec assistant beside the Spec
// page.
//
// Since the spec-page redesign the page's own work goes to the coding agent through Copy
// prompt, but the shell's assistant column is still there: it arrives collapsed to its
// strip on the left, opens from the strip, and works on the open Spec (the agent's
// server-derived situational awareness names this Spec), with a live composer. The
// "next step" bubble that echoed the old gate line went with the lenses.
//
// spec-585: the assistant is a Mindset agent (the e2e server mounts the fake element).
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";
const T1 = "the assistant beside the Spec page opens from its strip and works on the open Spec";

installAcEmission(test, import.meta.url, { [T1]: [`${SPEC}/acs/ac-28`, "mindset-prod/memex-building-itself/specs/spec-585/acs/ac-18"] });


test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j89a") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Assistant journey" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "specify" });
  await seedOpenDecision({ memexId: tenant.memexId, docId: spec.docId, title: "Pick a store", options: [{ label: "A" }, { label: "B" }] });

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("spec-page")).toBeVisible({ timeout: 15_000 });

  // The column arrives collapsed to its strip, on the left of the page.
  const strip = page.getByTestId("doc-chat-collapsed");
  await expect(strip).toBeVisible();
  await expect(page.locator("mindset-agent")).toHaveCount(0);
  const stripBox = (await strip.boundingBox())!;
  const pageBox = (await page.getByTestId("spec-page").boundingBox())!;
  expect(stripBox.x + stripBox.width).toBeLessThanOrEqual(pageBox.x + 1);

  // Opened, it is bound to the open Spec and its composer is live.
  await openAgent(page);
  expect((await agentContext(page)).specRef).toBe(`${tenant.namespaceSlug}/${tenant.memexSlug}/specs/${spec.handle}`);
  await expect(page.getByTestId("mindset-fake-input")).toBeEnabled();
  await expect(page.getByTestId("spec-page")).toBeVisible();

  // And it collapses back to the strip.
  await page.getByRole("button", { name: "Collapse agent panel" }).click();
  await expect(strip).toBeVisible();
});
