// @vitest-environment node
// spec-578 dec-15 / ac-43 — the map colours item state only through four map tokens,
// defined once in the product CSS for both themes with the prototype's colour-blind-
// validated values, and every colour pair the map relies on is legible (std-49 cl-5:
// a contrast test on the measured ratio, read from what ships — index.css — never
// from a screenshot). The glyph colour is derived per theme (std-49 cl-6): a white
// glyph on the dark-theme "settled" fill measures 2.9:1, so the dark theme draws it dark.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tagAc } from '@memex-ai-ac/vitest';

const AC = 'mindset-prod/memex-building-itself/specs/spec-578/acs/ac-43';
const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const css = readFileSync(join(SRC, 'index.css'), 'utf8');

/** The `{ … }` body of the first rule whose selector is exactly `selector`. */
function block(selector: string): string {
  const at = css.search(new RegExp(`(^|\\n)${selector.replace('.', '\\.')}\\s*\\{`));
  expect(at, `${selector} block`).toBeGreaterThanOrEqual(0);
  const open = css.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) return css.slice(open + 1, i);
  }
  throw new Error(`unclosed ${selector}`);
}
/** A `--name: R G B;` channel token (the product's form), as [r, g, b]. */
function channels(body: string, name: string): [number, number, number] {
  const m = new RegExp(`--${name}:\\s*(\\d+)\\s+(\\d+)\\s+(\\d+)`).exec(body);
  expect(m, `--${name}`).not.toBeNull();
  return [Number(m![1]), Number(m![2]), Number(m![3])];
}
const lum = ([r, g, b]: number[]) => {
  const f = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const ratio = (a: number[], b: number[]) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

const STATES = ['settled', 'active', 'blocking', 'pending'] as const;
/** The prototype's values (artifact CSS, read 2026-10-02), light and dark. */
const PROTOTYPE = {
  light: { settled: [8, 145, 178], active: [217, 119, 6], blocking: [225, 29, 72], pending: [100, 116, 139] },
  dark: { settled: [10, 165, 194], active: [208, 128, 10], blocking: [239, 59, 90], pending: [124, 138, 160] },
} as const;

describe('spec-578 ac-43: the map state palette', () => {
  for (const theme of ['light', 'dark'] as const) {
    const body = block(`.${theme}`);

    it(`${theme}: the four state tokens carry the prototype's validated values`, () => {
      tagAc(AC);
      for (const s of STATES) expect(channels(body, `ch-map-${s}`)).toEqual(PROTOTYPE[theme][s]);
    });

    it(`${theme}: every state fill reads against the node's background (--ch-page, what .map-node paints; #765 review L1), and the glyph against every fill (3:1, WCAG 1.4.11)`, () => {
      tagAc(AC);
      const page = channels(body, 'ch-page');
      const glyph = channels(body, 'ch-map-glyph');
      for (const s of STATES) {
        const fill = channels(body, `ch-map-${s}`);
        expect(ratio(fill, page), `${s} on page`).toBeGreaterThanOrEqual(3);
        expect(ratio(glyph, fill), `glyph on ${s}`).toBeGreaterThanOrEqual(3);
      }
    });
  }

  it('the map colours state through the map tokens only, never the app status tokens', () => {
    tagAc(AC);
    for (const f of ['spec-map/BuildMap.tsx', 'spec-map/MapGlyph.tsx']) {
      const src = readFileSync(join(SRC, f), 'utf8');
      expect(src, f).not.toMatch(/status-(success|warning|danger|neutral)/);
    }
  });
});
