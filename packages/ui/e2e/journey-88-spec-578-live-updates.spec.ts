import { test, expect, tenantPath, bareUrl, seedAc, seedIssue } from "./helpers/index.js";
import type { Page, Request } from "@playwright/test";
import { seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-11 — the PR-gate journey (std-28) for live updates.
//
// With the new design on, the build lens is open with an item selected. A write made
// elsewhere — through the same services MCP calls, so it goes out on the bus (std-8) —
// appears on the open page without a reload; the lens and the selected item stay. While
// nothing changes, the page sends no read: it waits on the change stream, it does not poll.
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";
const T1 = "a write made elsewhere appears on the open map without a reload, keeping the lens and the selection, and nothing polls";

installAcEmission(test, import.meta.url, { [T1]: [`${SPEC}/acs/ac-9`] });

async function setSwitch(page: Page, on: boolean) {
  await page.goto(bareUrl("/settings/profile"));
  const toggle = page.getByRole("switch", { name: /new design/i });
  if ((await toggle.getAttribute("aria-checked")) !== String(on)) await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", String(on));
}

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j88a") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Live updates journey" });
  const ac = await seedAc({ memexId: tenant.memexId, docId: spec.docId, statement: "Totals reconcile" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });

  await setSwitch(page, true);
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("lens-build")).toBeVisible({ timeout: 15_000 });
  const node = (handle: string) => page.locator(`[data-testid="map-node"][data-handle="${handle}"]`);
  await node(`ac-${ac.seq}`).click();
  await expect(page.getByRole("region", { name: `ac-${ac.seq}` })).toBeVisible();

  // Nothing changes: no read goes out (the page waits on the stream, it does not poll).
  const reads: string[] = [];
  const onRequest = (r: Request) => {
    const url = new URL(r.url());
    if (r.method() === "GET" && url.pathname.includes("/api/") && !url.pathname.includes("/events")) reads.push(url.pathname);
  };
  const specReads = () => reads.filter((p) => /\/(docs|acs|issues|comments)\b/.test(p));
  page.on("request", onRequest);
  await page.waitForTimeout(4_000);
  expect(specReads()).toEqual([]);

  // A write made elsewhere: it reaches the open page through the change stream.
  const issue = await seedIssue({ memexId: tenant.memexId, docId: spec.docId, title: "Raised from elsewhere" });
  await expect(node(`issue-${issue.seq}`)).toBeVisible({ timeout: 15_000 });
  page.off("request", onRequest);
  // Positive control for the silence above (the listener does see reads), and std-39:
  // an issue change re-reads the issues, not the whole page.
  expect(specReads().length).toBeGreaterThan(0);
  expect(specReads().every((p) => /\/issues\b/.test(p))).toBe(true);

  // The reader's place is kept: same lens, same selected item.
  await expect(page.getByTestId("lens-build")).toBeVisible();
  await expect(page.getByRole("region", { name: `ac-${ac.seq}` })).toBeVisible();

  await setSwitch(page, false);
});
