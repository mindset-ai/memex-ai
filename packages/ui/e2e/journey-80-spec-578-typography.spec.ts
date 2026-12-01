import { test, expect, tenantPath, bareUrl } from "./helpers/index.js";
import type { Page } from "@playwright/test";
import { seedOrgTenant } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-2 — the PR-gate journey (std-28) for the new typography.
//
// Computed fonts only exist in a real browser: jsdom never applies index.css. So this
// journey reads getComputedStyle on real pages. spec-645: the typography is the default
// for everyone (the switch and its "off" state are gone).
//   * body text is Inter, code is Geist Mono, both actually loaded, and every font
//     file comes from the app's own origin (no third-party font host).
// The Spec page redesign removed the game layer (the slanted level bar and the display
// face on the Spec's title), so the journey that checked the display face there is gone.
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";
const T2 = "text is Inter and code is Geist Mono, served from the app's own origin";

installAcEmission(test, import.meta.url, {
  [T2]: [`${SPEC}/acs/ac-58`],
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


test(T2, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j80b") });
  const fontRequests: string[] = [];
  page.on("request", (req) => {
    if (req.resourceType() === "font") fontRequests.push(req.url());
  });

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
