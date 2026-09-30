import { test, expect, tenantPath, bareUrl } from "./helpers/index.js";
import type { Page } from "@playwright/test";
import { seedOrgTenant } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-2 — the PR-gate journey (std-28) for the new typography.
//
// Computed fonts only exist in a real browser: jsdom never applies index.css. So this
// journey reads getComputedStyle on real pages, in both states of the switch.
//   * off (ac-34): the body is today's system stack, exactly, and turning the switch
//     on then off again leaves every sampled font as it was.
//   * on: body text is Inter, code is Geist Mono, both actually loaded, and every font
//     file comes from the app's own origin (no third-party font host).
// The display face is t-4's (it lives in the Spec page HUD), so ac-33 is not tagged here.
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";
const SYSTEM_STACK = '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

const T1 =
  "with the new design off every sampled page keeps today's fonts, and switching on then off leaves no trace";
const T2 = "with the new design on, text is Inter and code is Geist Mono, served from the app's own origin";

installAcEmission(test, import.meta.url, {
  [T1]: [`${SPEC}/acs/ac-34`],
});

type Fonts = { body: string; code: string; mono: string };

async function sampleFonts(page: Page): Promise<Fonts> {
  return page.evaluate(() => {
    const probe = (html: string) => {
      const host = document.createElement("div");
      host.innerHTML = html;
      document.body.appendChild(host);
      const family = getComputedStyle(host.firstElementChild as Element).fontFamily;
      host.remove();
      return family;
    };
    return {
      body: getComputedStyle(document.body).fontFamily,
      code: probe("<code>x</code>"),
      mono: probe('<span class="font-mono">x</span>'),
    };
  });
}

async function setSwitch(page: Page, on: boolean) {
  await page.goto(bareUrl("/settings/profile"));
  const toggle = page.getByRole("switch", { name: /new design/i });
  if ((await toggle.getAttribute("aria-checked")) !== String(on)) await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", String(on));
}

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j80a") });
  const pages = [
    tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/specs"),
    bareUrl("/settings/profile"),
  ];

  const before: Fonts[] = [];
  for (const url of pages) {
    await page.goto(url);
    const fonts = await sampleFonts(page);
    expect(fonts.body).toBe(SYSTEM_STACK);
    expect(fonts.code).not.toContain("Geist Mono");
    expect(fonts.mono).not.toContain("Geist Mono");
    before.push(fonts);
  }

  await setSwitch(page, true);
  await setSwitch(page, false);

  for (const [i, url] of pages.entries()) {
    await page.goto(url);
    expect(await sampleFonts(page)).toEqual(before[i]);
  }
});

test(T2, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j80b") });
  const fontRequests: string[] = [];
  page.on("request", (req) => {
    if (req.resourceType() === "font") fontRequests.push(req.url());
  });

  await setSwitch(page, true);
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/specs"));

  const fonts = await sampleFonts(page);
  expect(fonts.body.startsWith("Inter")).toBe(true);
  expect(fonts.code.startsWith('"Geist Mono"')).toBe(true);
  expect(fonts.mono.startsWith('"Geist Mono"')).toBe(true);

  // Declared is not rendered: prove both faces actually loaded.
  const loaded = await page.evaluate(async () => {
    await Promise.all([document.fonts.load("16px Inter"), document.fonts.load('16px "Geist Mono"')]);
    return { inter: document.fonts.check("16px Inter"), mono: document.fonts.check('16px "Geist Mono"') };
  });
  expect(loaded).toEqual({ inter: true, mono: true });

  expect(fontRequests.length).toBeGreaterThan(0);
  const origin = new URL(bareUrl("/")).origin;
  expect(fontRequests.filter((u) => new URL(u).origin !== origin)).toEqual([]);
});
