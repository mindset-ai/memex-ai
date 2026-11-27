import { test, expect, tenantPath, bareUrl } from "./helpers/index.js";
import type { Page } from "@playwright/test";
import { seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-2 — the PR-gate journey (std-28) for the new typography.
//
// Computed fonts only exist in a real browser: jsdom never applies index.css. So this
// journey reads getComputedStyle on real pages. spec-645: the typography is the default
// for everyone (the switch and its "off" state are gone).
//   * body text is Inter, code is Geist Mono, both actually loaded, and every font
//     file comes from the app's own origin (no third-party font host).
//   * the display face (t-4, widened by t-14): only the Spec page's game layer — the
//     stepper and, as in the prototype, the Spec's title — wears Chakra Petch; body
//     text does not.
// T2 + T3 together are ac-33.
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";
const T2 = "text is Inter and code is Geist Mono, served from the app's own origin";

const T3 = "the display face appears only in the Spec page's game layer";

installAcEmission(test, import.meta.url, {
  [T2]: [`${SPEC}/acs/ac-58`],
  [T3]: [`${SPEC}/acs/ac-58`, `${SPEC}/acs/ac-52`],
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

test(T3, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j80c") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Display face journey" });
  // In build, so a real phase is marked (a draft Spec underlines no level).
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  const bar = page.getByRole("navigation", { name: /phase levels/i });
  await expect(bar).toBeVisible({ timeout: 15_000 });

  const family = (loc: ReturnType<Page["locator"]>) => loc.evaluate((el) => getComputedStyle(el).fontFamily);
  expect(await family(bar.getByRole("button").first())).toMatch(/^"Chakra Petch"/);
  // ac-52: the levels are slanted chips, the viewed one filled with the accent.
  const viewed = bar.locator('button[aria-pressed="true"]');
  expect(await viewed.evaluate((el) => getComputedStyle(el).clipPath)).toMatch(/^polygon\(/);
  const accent = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--ch-accent").trim());
  expect(await viewed.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(`rgb(${accent.split(/\s+/).join(", ")})`);
  // …and the real phase is underlined: an inset bottom stroke, also on another level.
  await bar.getByRole("button", { name: /^Verify/ }).click();
  const now = bar.locator("button.map-level-now");
  await expect(now).toHaveAttribute("data-level", "build");
  expect(await now.evaluate((el) => getComputedStyle(el).boxShadow)).toMatch(/inset/);
  // t-14: the Spec's title wears it too, as in the prototype; the body stays on the product face.
  expect(await family(page.getByRole("heading", { level: 1 }))).toMatch(/^"Chakra Petch"/);
  expect(await family(page.locator("body"))).toMatch(/^Inter/);

  const loaded = await page.evaluate(async () => {
    await document.fonts.load('600 16px "Chakra Petch"');
    return document.fonts.check('600 16px "Chakra Petch"');
  });
  expect(loaded).toBe(true);
});
