// @vitest-environment node
// spec-38 dec-2 (ac-12, ac-13, ac-15): GA4 reaches the app through the hardcoded
// gtag in index.html, sign_up_completed is sent from all three completion points,
// and GA4 follows Consent Mode v2. Node env so the AC emitter can report.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { fireSignupConversion } from './attribution';

const AC = (n: number) => `mindset-prod/memex-website/specs/spec-38/acs/ac-${n}`;
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const html = read('../../index.html');
const GA4 = 'G-9R0MM1G4PH';

afterEach(() => vi.unstubAllGlobals());

describe('GA4 is loaded once, in the app head, on every route (ac-12)', () => {
  it('index.html (the single SPA entry, so every route incl. /login and /app) loads gtag.js and configures GA4 exactly once', () => {
    tagAc(AC(12));
    const head = html.slice(0, html.indexOf('</head>'));
    expect(head.split(`gtag/js?id=${GA4}`).length - 1).toBe(1);
    expect(head.split(`gtag('config', '${GA4}')`).length - 1).toBe(1);
    // exactly one SPA entry document
    expect(html.split('<div id="root">').length - 1).toBe(1);
  });

  it('configures no other GA4 stream or Ads tag next to GTM (Ads and LinkedIn stay in GTM, so nothing double-counts)', () => {
    tagAc(AC(12));
    expect(html.match(/gtag\('config'/g)?.length).toBe(1);
    expect(html).toContain('GTM-MMCZ5GSX');
  });
});

describe('sign_up_completed from every completion point (ac-13)', () => {
  it('email verification, magic link and Google SSO each call fireSignupConversion for a new account only', () => {
    tagAc(AC(13));
    const sites = [
      '../components/AuthContext.tsx', // Google SSO (handleGoogle)
      '../pages/MagicLinkConsume.tsx',
      '../pages/VerifyEmail.tsx',
    ];
    for (const f of sites) {
      const src = read(f);
      expect(src, f).toMatch(/if \(\w+\.isNewAccount\) \{\s*fireSignupConversion\(/);
    }
    expect(read('../components/AuthContext.tsx')).toMatch(/handleGoogle[\s\S]*?ssoLoginApi[\s\S]*?isNewAccount[\s\S]*?fireSignupConversion/);
  });

  it('sends sign_up_completed through gtag AND leaves the GTM dataLayer push (Google Ads, LinkedIn) unchanged', () => {
    tagAc(AC(13));
    const dataLayer: unknown[] = [];
    const gtag = vi.fn();
    vi.stubGlobal('window', { dataLayer, gtag });
    fireSignupConversion('evt-1', 'real.person@gmail.com', { utm_source: 'google' } as never);
    expect(dataLayer).toContainEqual({ event: 'sign_up_completed', event_id: 'evt-1', utm_source: 'google' });
    expect(gtag).toHaveBeenCalledTimes(1);
    expect(gtag).toHaveBeenCalledWith('event', 'sign_up_completed', { event_id: 'evt-1', utm_source: 'google' });
  });
});

describe('GA4 respects Consent Mode v2 (ac-15)', () => {
  const consentScript = html.split('<script>')[1].split('</script>')[0];
  function run(cookie: string) {
    const calls: unknown[][] = [];
    const sandbox: Record<string, unknown> = { document: { cookie }, window: {}, decodeURIComponent, JSON };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(consentScript, sandbox);
    const dl = sandbox.dataLayer as ArrayLike<unknown>[];
    for (const a of dl) calls.push(Array.from(a));
    return calls;
  }

  it('defaults analytics_storage to denied before GTM and the GA4 config run', () => {
    tagAc(AC(15));
    const consentAt = html.indexOf("gtag('consent', 'default'");
    expect(consentAt).toBeGreaterThan(-1);
    expect(consentAt).toBeLessThan(html.indexOf('googletagmanager.com/gtm.js'));
    expect(consentAt).toBeLessThan(html.indexOf(`gtag('config', '${GA4}')`));
    const [first] = run('');
    expect(first.slice(0, 2)).toEqual(['consent', 'default']);
    expect((first[2] as Record<string, string>).analytics_storage).toBe('denied');
    expect(run('')).toHaveLength(1); // no consent cookie: nothing ever updates it to granted
  });

  it('keeps analytics denied when the visitor declined, and grants it only when they accepted', () => {
    tagAc(AC(15));
    const declined = run('memex_consent=' + encodeURIComponent(JSON.stringify({ analytics: false, marketing: false })));
    expect((declined[1][2] as Record<string, string>).analytics_storage).toBe('denied');
    const accepted = run('memex_consent=' + encodeURIComponent(JSON.stringify({ analytics: true, marketing: false })));
    expect((accepted[1][2] as Record<string, string>).analytics_storage).toBe('granted');
  });
});

describe('internal and test sign-ups are never reported (ac-4)', () => {
  it.each(['dev@mindset.ai', 'someone@example.com', 'test+1@memex.ai'])(
    '%s fires nothing: no GA4 event and no dataLayer push for Google Ads or LinkedIn',
    (email) => {
      tagAc(AC(4));
      const dataLayer: unknown[] = [];
      const gtag = vi.fn();
      vi.stubGlobal('window', { dataLayer, gtag });
      fireSignupConversion('evt-x', email, { utm_source: 'google' } as never);
      expect(gtag).not.toHaveBeenCalled();
      expect(dataLayer).toEqual([]);
    },
  );
});
