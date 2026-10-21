// spec-455 t-5 — the board's placement client. It posts the handles and exactly the
// one drop point it was given to the Memex-scoped placement route, and surfaces the
// server's refusal as the typed error the board can roll back on.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { placeSpecs } from './docs';
import { ApiError, NotFoundError } from './errors';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-455/acs/ac-${n}`;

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

describe('placeSpecs (spec-455 t-5)', () => {
  it('POSTs the handles and the one drop point to /docs/placement', async () => {
    tagAc(AC(1));
    const fetchMock = mockFetch(200, { placed: [{ handle: 'spec-3', boardKey: 'V000V' }] });
    const out = await placeSpecs(['spec-3'], { after: 'spec-1' });
    expect(out.placed).toEqual([{ handle: 'spec-3', boardKey: 'V000V' }]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/docs\/placement$/);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ handles: ['spec-3'], after: 'spec-1' });
  });

  it('sends top: true for a drop at the top, and a group in order', async () => {
    const fetchMock = mockFetch(200, { placed: [] });
    await placeSpecs(['spec-9', 'spec-4'], { top: true });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ handles: ['spec-9', 'spec-4'], top: true });
  });

  it('throws typed errors: NotFoundError on 404, ApiError on 400', async () => {
    mockFetch(404, { error: 'Spec spec-77 not found' });
    await expect(placeSpecs(['spec-77'], { top: true })).rejects.toBeInstanceOf(NotFoundError);
    mockFetch(400, { error: 'A placement takes exactly one of after, before or top' });
    const err = await placeSpecs(['spec-1'], { top: true }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(400);
  });
});
