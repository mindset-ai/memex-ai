// spec-590 t-37 (review M1) — deleteCatalogueTag surfaces the server's refusal as a typed
// ApiError carrying its status and code, so the Manage-tags page can tell a milestone's
// tag (TAG_MILESTONE_BOUND: stop offering Delete) from any other failure (retry).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { TAG_MILESTONE_BOUND_CODE } from '@memex/shared';
import { deleteCatalogueTag } from './docs';
import { ApiError } from './errors';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

function mockFetch(status: number, body: unknown) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  const fetchMock = vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
    json: async () => JSON.parse(text),
  } as Response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('deleteCatalogueTag errors (spec-590 t-37)', () => {
  it("a milestone binding refusal is an ApiError with the server's message, status and code", async () => {
    tagAc(AC(56));
    const message = 'The tag "milestone::a" cannot be deleted: milestone ms-1 is bound to it.';
    mockFetch(400, { error: message, code: TAG_MILESTONE_BOUND_CODE });
    const err = await deleteCatalogueTag('t-1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 400, code: TAG_MILESTONE_BOUND_CODE, message });
  });

  it('any other failure carries its status and no binding code', async () => {
    tagAc(AC(56));
    mockFetch(400, { error: 'Something else' });
    const err = await deleteCatalogueTag('t-1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 400, message: 'Something else' });
    expect((err as ApiError).code).toBeUndefined();
  });
});
