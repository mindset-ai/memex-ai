// @vitest-environment node
// spec-38 dec-1 (ac-16): the app no longer loads the OpenAI pixel or calls
// oaiq('track', 'registration_completed'). Node env so the AC emitter can report
// (it cannot from jsdom); the window the conversion touches is stubbed.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { fireSignupConversion } from './attribution';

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
