import { expect, type Locator } from "@playwright/test";

/**
 * A status banner's leading glyph (its aria-hidden `span`) and, when present, its
 * action button centre on the FIRST line of the banner text (its `p`), within 2px.
 *
 * jsdom cannot measure layout, so this is the only check that sees alignment. It
 * was added when the paused banner's ⏸ sat 4px low: the glyph inherited the 16px
 * base type beside 14px text (spec-589), and the sensitive banner's ⚠ had the same
 * markup (spec-535).
 */
export async function expectBannerAligned(banner: Locator, what: string): Promise<void> {
  const offsets = await banner.evaluate((el) => {
    const text = el.querySelector(":scope > p") as HTMLElement;
    const glyph = el.querySelector(':scope > span[aria-hidden="true"]') as HTMLElement;
    const button = el.querySelector(":scope > button");
    const lineHeight = parseFloat(getComputedStyle(text).lineHeight);
    const firstLineCentre = text.getBoundingClientRect().top + lineHeight / 2;
    const centre = (n: Element) => {
      const r = n.getBoundingClientRect();
      return r.top + r.height / 2;
    };
    return {
      glyph: Math.abs(centre(glyph) - firstLineCentre),
      button: button ? Math.abs(centre(button) - firstLineCentre) : 0,
    };
  });
  expect(offsets.glyph, `${what}: the glyph centres on the first line of text`).toBeLessThanOrEqual(2);
  expect(offsets.button, `${what}: the action centres on the first line of text`).toBeLessThanOrEqual(2);
}
