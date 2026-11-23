// @vitest-environment node
// spec-38 dec-1 (ac-16): the app no longer loads the OpenAI pixel or calls
// oaiq('track', 'registration_completed'). Node env so the AC emitter can report
// (it cannot from jsdom); the window the conversion touches is stubbed.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { fireSignupConversion, readAttributionCookie, type AttributionData } from './attribution';

const AC16 = 'mindset-prod/memex-website/specs/spec-38/acs/ac-16';
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

afterEach(() => vi.unstubAllGlobals());

describe('OpenAI tracking is gone from the app (spec-38 dec-1)', () => {
  it('index.html loads neither the OpenAI pixel SDK nor its pixel ID', () => {
    tagAc(AC16);
    const html = read('../../index.html');
    expect(html).not.toContain('bzrcdn.openai.com');
    expect(html).not.toContain('PjRCVoZPvvHxvY26WNoWaU');
    expect(html).not.toMatch(/oaiq/);
    // GA4 stays (spec-38 dec-2).
    expect(html).toContain('G-9R0MM1G4PH');
  });

  it('the sign-up conversion never calls oaiq, even when one is on the page', () => {
    tagAc(AC16);
    const oaiq = vi.fn();
    const gtag = vi.fn();
    vi.stubGlobal('window', { oaiq, gtag, dataLayer: [] });
    fireSignupConversion('evt-1', 'person@acme.io', null);
    expect(gtag).toHaveBeenCalledWith('event', 'sign_up_completed', expect.objectContaining({ event_id: 'evt-1' }));
    expect(oaiq).not.toHaveBeenCalled();
    expect(read('./attribution.ts')).not.toMatch(/oaiq|registration_completed/);
  });
});

describe('oppref is never forwarded (spec-38 dec-1)', () => {
  const cookie = encodeURIComponent(
    JSON.stringify({ gclid: 'g1', oppref: 'o1', utm_source: 'google', utm_campaign: 'Spring Sale 2026' }),
  );

  it('readAttributionCookie keeps the forwarded fields and drops oppref', () => {
    vi.stubGlobal('document', { cookie: `other=1; _memex_attribution=${cookie}` });
    expect(readAttributionCookie()).toEqual({ gclid: 'g1', utm_source: 'google', utm_campaign: 'Spring Sale 2026' });
  });

  it('the dataLayer push and the GA4 event carry no oppref, even if a caller passes one', () => {
    const gtag = vi.fn();
    const dataLayer: Record<string, unknown>[] = [];
    vi.stubGlobal('window', { gtag, dataLayer });
    const withOppref = { gclid: 'g1', oppref: 'o1' } as unknown as AttributionData;
    fireSignupConversion('evt-2', 'person@acme.io', withOppref);
    const ga4 = gtag.mock.calls[0][2] as Record<string, unknown>;
    expect(ga4).toEqual({ event_id: 'evt-2', gclid: 'g1' });
    expect(dataLayer).toEqual([{ event: 'sign_up_completed', event_id: 'evt-2', gclid: 'g1' }]);
  });
});
