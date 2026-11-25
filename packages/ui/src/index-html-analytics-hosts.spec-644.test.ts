// @vitest-environment node
// spec-644 dec-3 (ac-11, ac-5) — the GTM + GA4 tags in index.html load ONLY on the
// prod hosts (memex.ai, www.memex.ai). int, every *.int.memex.ai host and local dev
// (localhost, 127.0.0.1, the Vite dev server) load no Google tag, so they cannot feed
// the prod GA4 property or fire ad conversions through GTM.
//
// Executes the REAL index.html head scripts in a JSDOM window per hostname (scripts
// run, nothing external is fetched) and inspects what they inject. Node env + a
// hand-built JSDOM so the AC emitter can report (it cannot from the jsdom env).

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { JSDOM } from 'jsdom';
import { tagAc } from '@memex-ai-ac/vitest';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-644/acs/ac-${n}`;
const HERE = dirname(fileURLToPath(import.meta.url));
const indexHtml = readFileSync(join(HERE, '../index.html'), 'utf8');

const GTM_SRC = 'https://www.googletagmanager.com/gtm.js?id=GTM-MMCZ5GSX';
const GTAG_SRC = 'https://www.googletagmanager.com/gtag/js?id=G-9R0MM1G4PH';

/** Script srcs whose host is Google's tag host (parsed, not substring-matched). */
function googleTagSrcs(srcs: string[]): string[] {
  return srcs.filter((s) => {
    try {
      return new URL(s).hostname === 'www.googletagmanager.com';
    } catch {
      return false;
    }
  });
}

function load(origin: string) {
  // Drop the module entry so JSDOM doesn't try to resolve /src/main.tsx.
  const html = indexHtml.replace(/<script type="module"[^>]*><\/script>/, '');
  const dom = new JSDOM(html, { url: `${origin}/`, runScripts: 'dangerously' });
  const w = dom.window as unknown as Window & { dataLayer: unknown[]; gtag: unknown };
  const srcs = Array.from(w.document.querySelectorAll('script[src]')).map(
    (s) => (s as HTMLScriptElement).src,
  );
  const configured = w.dataLayer.some(
    (e) => (e as ArrayLike<unknown>)[0] === 'config' && (e as ArrayLike<unknown>)[1] === 'G-9R0MM1G4PH',
  );
  dom.window.close();
  return { srcs, configured, hasGtag: typeof w.gtag === 'function', hasDataLayer: Array.isArray(w.dataLayer) };
}

describe('spec-644 dec-3: Google tags load only on prod hosts', () => {
  it.each(['https://memex.ai', 'https://www.memex.ai'])('%s loads GTM + gtag.js and configures GA4', (origin) => {
    tagAc(AC(11));
    tagAc(AC(5));
    const r = load(origin);
    expect(r.srcs).toContain(GTM_SRC);
    expect(r.srcs).toContain(GTAG_SRC);
    expect(r.configured).toBe(true);
  });

  it.each([
    'https://int.memex.ai',
    'https://foo.int.memex.ai',
    'https://mindset-int.int.memex.ai',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost',
  ])('%s loads no Google tag and never configures GA4', (origin) => {
    tagAc(AC(11));
    tagAc(AC(5));
    const r = load(origin);
    expect(googleTagSrcs(r.srcs)).toEqual([]);
    expect(r.configured).toBe(false);
    // App code may still push events: gtag/dataLayer stay defined as no-ops.
    expect(r.hasGtag).toBe(true);
    expect(r.hasDataLayer).toBe(true);
  });

  it('a look-alike host (memex.ai.evil.test) is not treated as prod', () => {
    tagAc(AC(11));
    const r = load('https://memex.ai.evil.test');
    expect(googleTagSrcs(r.srcs)).toEqual([]);
  });

  it('index.html has no static Google tag and no GTM <noscript> iframe (nothing un-gated)', () => {
    tagAc(AC(11));
    tagAc(AC(5));
    expect(indexHtml).not.toMatch(/<script[^>]*\bsrc="https:\/\/www\.googletagmanager\.com/);
    expect(indexHtml).not.toMatch(/<noscript>/i);
    expect(indexHtml).not.toContain('googletagmanager.com/ns.html');
  });
});
