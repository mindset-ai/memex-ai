// @vitest-environment node
// Google Consent Mode v2 defaults in index.html are split by region, mirroring the
// marketing site: UK + EEA + Switzerland default to denied until the visitor chooses,
// everywhere else defaults to granted. Without the split, non-EU visitors who never
// touched the banner were invisible to GA4 / Google Ads — and sign-up conversions fire
// here in the app. A saved memex_consent cookie must still override either default.
//
// Runs the REAL first inline <script> of index.html in a node:vm context with a fake
// window / document.cookie and inspects the gtag calls it pushes onto dataLayer.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

const HERE = dirname(fileURLToPath(import.meta.url));
const indexHtml = readFileSync(join(HERE, '../index.html'), 'utf8');

const OPT_IN_REGIONS = [
  'GB', 'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT',
  'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE', 'IS', 'LI', 'NO', 'CH',
];
const SIGNALS = ['ad_storage', 'ad_user_data', 'ad_personalization', 'analytics_storage'] as const;

function consentScript(): string {
  // Parse (scripts NOT run) and take the first inline script — the consent block.
  const doc = new JSDOM(indexHtml).window.document;
  const el = doc.querySelector('head script:not([src])');
  if (!el?.textContent) throw new Error('no inline <script> in index.html head');
  return el.textContent;
}

type Call = [string, string, Record<string, unknown>];

function run(cookie = ''): Call[] {
  const context = vm.createContext({ document: { cookie } });
  // Inline scripts run at global scope where window === globalThis.
  context.window = context;
  vm.runInContext(consentScript(), context);
  const dataLayer = context.dataLayer as ArrayLike<unknown>[];
  return dataLayer.map((args) => Array.from(args) as Call);
}

describe('index.html Consent Mode v2 defaults are split by region', () => {
  it('sets exactly two consent defaults: regional denied, then global granted', () => {
    const defaults = run().filter((c) => c[0] === 'consent' && c[1] === 'default');
    expect(defaults).toHaveLength(2);

    const regional = defaults.find((c) => 'region' in c[2]);
    const global = defaults.find((c) => !('region' in c[2]));
    expect(regional).toBeDefined();
    expect(global).toBeDefined();

    const r = regional![2];
    expect(r.region).toEqual(OPT_IN_REGIONS);
    expect(r.region).not.toContain('US');
    expect(r.wait_for_update).toBe(500);
    for (const s of SIGNALS) expect(r[s]).toBe('denied');
    expect(r.personalization_storage).toBe('denied');

    const g = global![2];
    for (const s of SIGNALS) expect(g[s]).toBe('granted');
    expect(g.functionality_storage).toBe('granted');
    expect(g.personalization_storage).toBe('denied');
    expect(g.security_storage).toBe('granted');
  });

  it('issues no consent update when there is no memex_consent cookie', () => {
    expect(run().filter((c) => c[0] === 'consent' && c[1] === 'update')).toEqual([]);
  });

  it('a saved memex_consent refusal still produces a denied update after the defaults', () => {
    const cookie = `other=1; memex_consent=${encodeURIComponent(JSON.stringify({ analytics: false, marketing: false }))}`;
    const calls = run(cookie);
    const updateIdx = calls.findIndex((c) => c[0] === 'consent' && c[1] === 'update');
    expect(updateIdx).toBeGreaterThan(-1);
    const lastDefaultIdx = calls.map((c) => c[1]).lastIndexOf('default');
    expect(updateIdx).toBeGreaterThan(lastDefaultIdx);
    const u = calls[updateIdx][2];
    expect(u.analytics_storage).toBe('denied');
    expect(u.ad_storage).toBe('denied');
    expect(u.ad_user_data).toBe('denied');
    expect(u.ad_personalization).toBe('denied');
  });
});
