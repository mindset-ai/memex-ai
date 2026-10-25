import type { Locator, Page } from "@playwright/test";
import { test, expect, tenantPath } from "./helpers/index.js";
import { installAcEmission } from "./helpers/emit-ac.js";
import { seedOrgTenant, seedSpec } from "./helpers/retained.js";
import { seedMilestone, setMilestonesEnabled } from "./helpers/milestones.js";

// spec-591 t-18 (issue-1, ac-36) — the milestone page never lets the DOCUMENT scroll.
//
// The bug: the page's `.sr-only` live regions (milestone-order-announcer,
// milestone-scope-announcer) are `position:absolute`. With no positioned ancestor their
// containing block was the root, so they sat at their static position below the fold
// and made the document taller than the window (1229px against 940 on int). A wheel
// outside the page's own scroller (over the header, or once the scroller hit its end)
// then scrolled the document: the h-screen shell slid up, the last Scope changes entry
// was cut part-way, and bare <html> showed in a band below it.
//
// The fix makes the page's scroller (MilestonePage's `Scroll`) the announcers'
// containing block. This journey pins the symptom as a person meets it, at the
// viewport it was seen on (1917×940):
//   1. a wheel over the header leaves the document unscrolled, and the document is
//      exactly the window's height;
//   2. a wheel to the bottom of the page's scroller, and past it, does the same;
//   3. the last Scope changes entry then lies fully inside the scroller's visible
//      rect, and nothing below the shell shows through at the bottom of the window.
//
// Seeding goes over the env-gated test surface only [per std-28 cl-5], on a fresh
// tenant per test (std-37), with made-up names (std-31). Navigation is path-based
// [per std-2].

const AC36 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-36";

const T1 =
  "an In progress milestone page with a long Scope changes list never scrolls the document, and its last entry stays fully visible at the bottom";

installAcEmission(test, import.meta.url, { [T1]: [AC36] });

const VIEWPORT = { width: 1917, height: 940 } as const;
test.use({ viewport: VIEWPORT });
test.describe.configure({ timeout: 90_000 });

const FIRST_OPEN_MS = 30_000;
/** Enough Specs that the Scope changes list (one join each, plus the start) fills a page. */
const SPEC_TITLES = [
  "Lantern intake",
  "Lantern export",
  "Lantern alerts",
  "Lantern digest",
  "Lantern search",
  "Lantern sharing",
  "Lantern audit",
  "Lantern billing",
  "Lantern import",
  "Lantern archive",
  "Lantern reports",
  "Lantern settings",
] as const;

// ── Measuring ───────────────────────────────────────────────────────────────

interface Layout {
  innerHeight: number;
  docScrollHeight: number;
  docScrollTop: number;
  scroller: { top: number; bottom: number; scrollTop: number; maxScrollTop: number };
  lastEntry: { top: number; bottom: number };
  /** The tag name of what is painted 4px above the bottom of the window. */
  bottomHit: string;
}

/**
 * The page's own scroller is found, not named: the nearest ancestor of the Scope
 * changes list that scrolls vertically. So the journey measures the real container
 * whatever its markup, and needs no test hook added to the code under test.
 */
async function measure(page: Page): Promise<Layout> {
  return page.getByTestId("milestone-scope-changes").evaluate((list) => {
    let scroller: HTMLElement | null = list.parentElement;
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) {
      scroller = scroller.parentElement;
    }
    if (!scroller) throw new Error("no scrolling ancestor of the Scope changes list");
    const entries = list.querySelectorAll('[data-testid="milestone-scope-change"]');
    const last = entries[entries.length - 1];
    if (!last) throw new Error("the Scope changes list has no entries");
    const doc = document.scrollingElement ?? document.documentElement;
    const s = scroller.getBoundingClientRect();
    const e = last.getBoundingClientRect();
    const hit = document.elementFromPoint(window.innerWidth / 2, window.innerHeight - 4);
    return {
      innerHeight: window.innerHeight,
      docScrollHeight: doc.scrollHeight,
      docScrollTop: doc.scrollTop,
      scroller: {
        top: s.top,
        bottom: s.bottom,
        scrollTop: scroller.scrollTop,
        maxScrollTop: scroller.scrollHeight - scroller.clientHeight,
      },
      lastEntry: { top: e.top, bottom: e.bottom },
      bottomHit: hit ? hit.tagName.toLowerCase() : "none",
    };
  });
}

/** Two animation frames and a beat, so a wheel's scroll has been applied before measuring. */
async function settle(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 150))),
      ),
  );
}

async function wheelOver(page: Page, target: Locator, deltaY: number, times: number): Promise<void> {
  const box = await target.boundingBox();
  if (!box) throw new Error("wheelOver: the target is not rendered");
  // Aim at the middle of the part the window shows: a tall target's own middle can sit
  // below the fold (spec-592's burn-up pushes the Scope changes list down), and a wheel
  // off-screen scrolls nothing.
  const top = Math.max(box.y, 0);
  const bottom = Math.min(box.y + box.height, VIEWPORT.height);
  if (bottom <= top) throw new Error("wheelOver: the target is outside the window");
  await page.mouse.move(box.x + box.width / 2, (top + bottom) / 2);
  for (let i = 0; i < times; i += 1) {
    await page.mouse.wheel(0, deltaY);
  }
  await settle(page);
}

/** The document is exactly the window, and it has not moved. */
function expectDocumentPinned(layout: Layout, when: string): void {
  expect(layout.docScrollHeight, `document scrollHeight equals innerHeight ${when}`).toBe(layout.innerHeight);
  expect(layout.docScrollTop, `document is not scrolled ${when}`).toBe(0);
}

// ══════════════════════════════════════════════════════════════════════════════

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j105") });
  await setMilestonesEnabled(tenant.memexId, true);
  const specs: Array<{ docId: string }> = [];
  for (const title of SPEC_TITLES) specs.push(await seedSpec({ memexId: tenant.memexId, title }));
  const milestone = await seedMilestone({
    memexId: tenant.memexId,
    title: "Lantern launch",
    tag: { kind: "new", value: "lantern-launch" },
    targetDate: "2031-06-30",
    specDocIds: specs.map((s) => s.docId),
    start: true,
  });
  expect(milestone.started, "Lantern launch is In progress").toBe(true);

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/milestones/${milestone.handle}`));
  const list = page.getByTestId("milestone-scope-changes");
  await expect(list, "the Scope changes list").toBeVisible({ timeout: FIRST_OPEN_MS });
  await expect
    .poll(() => list.getByTestId("milestone-scope-change").count(), { message: "a full first page of history" })
    .toBeGreaterThanOrEqual(10);
  // spec-592: the In progress view also reads its burn-up, which lands after the history
  // and grows the page by its legend. Wait for it, so the scroller's end is final before
  // the wheel aims at it.
  await expect(page.getByTestId("milestone-burnup-legend"), "the burn-up has loaded").toBeVisible({
    timeout: FIRST_OPEN_MS,
  });

  // The premise, checked rather than assumed: the page's own scroller has somewhere to go.
  const opened = await measure(page);
  expect(opened.scroller.maxScrollTop, "the milestone page scrolls inside its own scroller").toBeGreaterThan(0);

  // 1. A wheel over the header: nothing under it scrolls, so the document must not.
  await wheelOver(page, page.locator("header").first(), 400, 3);
  expectDocumentPinned(await measure(page), "after a wheel over the header");

  // 2. A wheel over the page to its bottom, then past it (where scroll chains outward).
  await wheelOver(page, list, 600, 8);
  await expect
    .poll(async () => {
      const m = await measure(page);
      return m.scroller.scrollTop >= m.scroller.maxScrollTop - 1;
    }, { message: "the page's scroller reached its bottom" })
    .toBe(true);
  await wheelOver(page, list, 600, 3);
  const bottom = await measure(page);
  expectDocumentPinned(bottom, "after a wheel to the bottom");

  // 3. The last entry lies fully inside what the scroller shows, and the window's
  //    bottom edge is the page, not bare <html> below a shell that slid up.
  const visibleTop = Math.max(bottom.scroller.top, 0);
  const visibleBottom = Math.min(bottom.scroller.bottom, bottom.innerHeight);
  expect(bottom.lastEntry.top, "the last Scope changes entry's top is visible").toBeGreaterThanOrEqual(visibleTop);
  expect(bottom.lastEntry.bottom, "the last Scope changes entry's bottom is visible").toBeLessThanOrEqual(
    visibleBottom + 0.5,
  );
  expect(bottom.scroller.bottom, "the scroller reaches the bottom of the window").toBeGreaterThanOrEqual(
    bottom.innerHeight - 0.5,
  );
  expect(bottom.bottomHit, "the bottom of the window shows the page, not bare <html>").not.toBe("html");
});
