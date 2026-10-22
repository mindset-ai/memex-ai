// spec-589 t-7 — the pause client. Each verb posts its reason to the doc's own route
// and surfaces the server's refusal as a typed error, so the reason dialog can show
// the server's message inline (a 400 for a bad reason) instead of a bare status.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { pauseDoc, unpauseDoc } from './docs';
import { ApiError, NotFoundError } from './errors';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-589/acs/ac-${n}`;

function mockFetch(status: number, body: unknown) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('pauseDoc / unpauseDoc (spec-589 t-7)', () => {
  it.each([
    ['pause', pauseDoc],
    ['unpause', unpauseDoc],
  ] as const)('%s POSTs { reason } to /docs/:id/%s', async (verb, call) => {
    tagAc(AC(22));
    const fetchMock = mockFetch(200, { id: 'doc-1', pausedAt: null });
    await call('doc-1', 'waiting on review');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(new RegExp(`/docs/doc-1/${verb}$`));
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ reason: 'waiting on review' });
  });

  it.each([
    ['pause', pauseDoc],
    ['unpause', unpauseDoc],
  ] as const)('%s is single-shot: no retry on a 503 or a lost response', async (_verb, call) => {
    tagAc(AC(22));
    // A retried POST whose first response was lost would append a second journal row.
    const fetch503 = mockFetch(503, { error: 'Service unavailable' });
    const err = await call('doc-1', 'r').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(fetch503).toHaveBeenCalledTimes(1);

    const lost = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', lost);
    await expect(call('doc-1', 'r')).rejects.toBeInstanceOf(TypeError);
    expect(lost).toHaveBeenCalledTimes(1);
  });

  it('throws typed errors: NotFoundError on 404, ApiError carrying the message on 400', async () => {
    tagAc(AC(22));
    mockFetch(404, { error: 'Not found' });
    await expect(pauseDoc('doc-x', 'r')).rejects.toBeInstanceOf(NotFoundError);
    mockFetch(400, { error: 'A pause needs a reason.' });
    const err = await unpauseDoc('doc-1', ' ').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(400);
    expect((err as ApiError).message).toBe('A pause needs a reason.');
  });
});
