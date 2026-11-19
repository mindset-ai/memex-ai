import { afterEach, describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { magicLinkRequestApi, signupApi, ssoLoginApi } from '../api/auth';
import { _resetSignupSource, rememberSignupSource, signupSourceBody } from './signupSource';

const AC = 'mindset-prod/memex-building-itself/specs/spec-632/acs';

function stubFetch() {
  const fetchMock = vi.fn(async (..._args: unknown[]) =>
    new Response(JSON.stringify({ user: {}, loginRequestId: 'x' }), { status: 200 }),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function sentBody(fetchMock: ReturnType<typeof stubFetch>): Record<string, unknown> {
  const init = fetchMock.mock.calls.at(-1)![1] as RequestInit;
  return JSON.parse(String(init.body)) as Record<string, unknown>;
}

afterEach(() => {
  _resetSignupSource();
  vi.unstubAllGlobals();
});

describe('signup source from the login link', () => {
  it('keeps approved parameters only, and a later plain URL does not erase them', () => {
    tagAc(`${AC}/ac-12`);
    rememberSignupSource('?utm_source=newsletter&gclid=click&email=person@example.com');
    rememberSignupSource('');
    expect(signupSourceBody()).toEqual({ source: { utm_source: 'newsletter' } });
  });

  it('sends nothing extra when the link carried no source', async () => {
    tagAc(`${AC}/ac-12`);
    const fetchMock = stubFetch();
    await signupApi('a@b.test', 'pw');
    expect(sentBody(fetchMock)).toEqual({ email: 'a@b.test', password: 'pw' });
  });

  it('goes out on password, magic-link and Google requests', async () => {
    tagAc(`${AC}/ac-12`);
    tagAc(`${AC}/ac-3`);
    rememberSignupSource('?utm_campaign=launch');
    const source = { utm_campaign: 'launch' };
    const fetchMock = stubFetch();
    await signupApi('a@b.test', 'pw');
    expect(sentBody(fetchMock).source).toEqual(source);
    await magicLinkRequestApi('a@b.test');
    expect(sentBody(fetchMock).source).toEqual(source);
    await ssoLoginApi('credential');
    expect(sentBody(fetchMock).source).toEqual(source);
  });
});
