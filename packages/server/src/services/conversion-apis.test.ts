// Unit tests for spec-505 ac-4: internal/test accounts must not fire ad-platform
// conversions. Since spec-38 the rule is the one recipient definition
// (classifyRecipient, spec-632 dec-6 / spec-635 dec-5): only an external address
// converts. spec-38 dec-1 also removed the OpenAI conversion.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { fireAllConversions, fireGoogleAdsConversion, type ConversionParams } from './conversion-apis.js';

const AC4 = 'mindset-prod/memex-building-itself/specs/spec-505/acs/ac-4';
const SPEC38_AC16 = 'mindset-prod/memex-website/specs/spec-38/acs/ac-16';

// Enough env vars for both fire* functions (plus the retired OpenAI pair, to prove
// nothing reads it any more) to pass their required-config gates,
// so a missing-credential no-op can't be mistaken for the internal-account exclusion.
const REQUIRED_ENV: Record<string, string> = {
  GOOGLE_ADS_CLIENT_ID: 'id',
  GOOGLE_ADS_CLIENT_SECRET: 'secret',
  GOOGLE_ADS_REFRESH_TOKEN: 'refresh',
  GOOGLE_ADS_DEVELOPER_TOKEN: 'dev',
  GOOGLE_ADS_CUSTOMER_ID: 'cust',
  GOOGLE_ADS_CONVERSION_ACTION_ID: 'action',
  LINKEDIN_ACCESS_TOKEN: 'token',
  LINKEDIN_AD_ACCOUNT_ID: 'acct',
  LINKEDIN_CONVERSION_ID: 'conv',
  OPENAI_PIXEL_ID: 'pixel',
  OPENAI_PIXEL_API_KEY: 'key',
};

function paramsFor(email: string): ConversionParams {
  return {
    email,
    hashedEmail: 'hashed-email',
    eventId: 'evt-1',
    attribution: { gclid: 'g1', li_fat_id: 'l1', oppref: 'o1' },
    conversionDateTime: new Date(0).toISOString(),
  };
}

async function flush() {
  await new Promise((r) => setTimeout(r, 0));
}

describe('fireAllConversions — internal account exclusion (spec-505 ac-4)', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    for (const [key, value] of Object.entries(REQUIRED_ENV)) vi.stubEnv(key, value);
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fetchSpy.mockRestore();
  });

  it('fires no network calls for an internal (mindset.ai) account', async () => {
    tagAc(AC4);
    fireAllConversions(paramsFor('qa@mindset.ai'));
    await flush();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('is case-insensitive on the email domain', async () => {
    tagAc(AC4);
    fireAllConversions(paramsFor('QA@MINDSET.AI'));
    await flush();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does not treat a lookalike domain as internal', async () => {
    tagAc(AC4);
    fireAllConversions(paramsFor('person@notmindset.ai'));
    await flush();
    expect(fetchSpy).toHaveBeenCalled();
  });

  it('fires no network calls for the other internal domain (memex.ai)', async () => {
    tagAc(AC4);
    fireAllConversions(paramsFor('someone@memex.ai'));
    await flush();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('fires no network calls for a test address (example.com, .test)', async () => {
    tagAc(AC4);
    fireAllConversions(paramsFor('person@example.com'));
    fireAllConversions(paramsFor('person@acme.test'));
    await flush();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('fires network calls for a real external account', async () => {
    tagAc(AC4);
    fireAllConversions(paramsFor('person@acme.io'));
    await flush();
    expect(fetchSpy).toHaveBeenCalled();
  });

  it('sends nothing to OpenAI, even with an oppref and OpenAI pixel env set (spec-38 dec-1)', async () => {
    tagAc(SPEC38_AC16);
    fireAllConversions(paramsFor('person@acme.io'));
    await flush();
    const hosts = fetchSpy.mock.calls.map((c: unknown[]) => new URL(String(c[0])).host);
    expect(hosts.length).toBeGreaterThan(0);
    for (const host of hosts) expect(host).not.toMatch(/openai/);
  });
});

describe('fireGoogleAdsConversion — Enhanced Conversions request contract (spec-505 issue-3)', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    for (const [key, value] of Object.entries(REQUIRED_ENV)) vi.stubEnv(key, value);
    // First fetch = OAuth token exchange; second = the click-conversion upload.
    fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'at' }), { status: 200 }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fetchSpy.mockRestore();
  });

  it('uploads to a currently-supported API version, not the sunset v17', async () => {
    await fireGoogleAdsConversion(paramsFor('person@acme.io'));
    const uploadUrl = String(fetchSpy.mock.calls[1][0]);
    expect(uploadUrl).toContain('/v23/');
    expect(uploadUrl).not.toContain('/v17/');
  });

  it('sends the hashed email as a first-party userIdentifier, not a top-level hashedEmailAddress', async () => {
    await fireGoogleAdsConversion(paramsFor('person@acme.io'));
    const body = JSON.parse(String((fetchSpy.mock.calls[1][1] as RequestInit).body));
    const conversion = body.conversions[0];
    expect(conversion.userIdentifiers).toEqual([
      { hashedEmail: 'hashed-email', userIdentifierSource: 'FIRST_PARTY' },
    ]);
    expect(conversion).not.toHaveProperty('hashedEmailAddress');
  });
});
