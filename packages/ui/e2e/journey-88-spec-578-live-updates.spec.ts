import { test, expect, tenantPath, seedAc, seedIssue } from "./helpers/index.js";
import type { Request } from "@playwright/test";
import { seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-11 — the PR-gate journey (std-28) for live updates on the Spec page.
//
// A Spec in build is open, scrolled down to its criteria. A write made elsewhere —
// through the same services MCP calls, so it goes out on the bus (std-8) — appears on
// the open page without a reload, and the reader keeps their place (the same page,
// the same scroll position). While nothing changes, the page sends no read of the
// Spec: it waits on the change stream, it does not poll.
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";
const T1 = "a write made elsewhere appears on the open Spec page without a reload, keeping the reader's place, and nothing polls";

installAcEmission(test, import.meta.url, { [T1]: [`${SPEC}/acs/ac-9`] });


test(T1, async ({ page, resources }) => {
  await page.setViewportSize({ width: 1440, height: 700 });
  const tenant = await seedOrgTenant({ slug: resources.slug("j88a") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Live updates journey" });
  const ac = await seedAc({ memexId: tenant.memexId, docId: spec.docId, statement: "Totals reconcile" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });

  await page.addInitScript(() => window.localStorage.setItem("memex:spec-page:job-collapsed", "1"));
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  const sheet = page.getByTestId("spec-page");
  await expect(sheet).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(`#ac-${ac.seq}`)).toBeVisible();
  await expect(page.getByRole("region", { name: "Issues" })).toHaveCount(0);

  // The reader's place: down at the criteria, and a mark on the page's DOM node that a
  // reload (or a rebuilt page) would lose.
  await page.getByRole("navigation", { name: "Contents" }).getByRole("link", { name: /Acceptance criteria/ }).click();
  await expect(page.locator(`#ac-${ac.seq}`)).toBeInViewport();
  await sheet.evaluate((el) => {
    (el as HTMLElement).dataset.probe = "same-node";
  });
  const scroller = () =>
    sheet.evaluate((el) => {
      for (let p = el.parentElement; p; p = p.parentElement) {
        const y = getComputedStyle(p).overflowY;
        if ((y === "auto" || y === "scroll") && p.scrollHeight > p.clientHeight) return p.scrollTop;
      }
      return window.scrollY;
    });
  await page.waitForTimeout(1_000); // let the smooth scroll settle
  const before = await scroller();
  expect(before).toBeGreaterThan(0);

  // Nothing changes: no read of the Spec goes out (the page waits on the stream).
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
  await expect(page.getByRole("region", { name: "Issues" }).locator(`#issue-${issue.seq}`)).toContainText("Raised from elsewhere", { timeout: 15_000 });
  page.off("request", onRequest);
  // Positive control for the silence above (the listener does see reads), and std-39:
  // an issue change re-reads the issues, not the whole page.
  expect(specReads().length).toBeGreaterThan(0);
  expect(specReads().every((p) => /\/issues\b/.test(p))).toBe(true);

  // The reader's place is kept: the same page, not reloaded, still at the criteria.
  await expect(sheet).toHaveAttribute("data-probe", "same-node");
  await expect(page.locator(`#ac-${ac.seq}`)).toBeInViewport();
});
