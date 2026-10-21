// spec-590 t-25 — the client call behind the Scope changes list's "Add reason": it posts
// the reason to the event's route, addressed by the id the history read returns, and the
// server's refusals come back typed — a reason already there as a 409 ApiError, a
// foreign or unknown event as a plain NotFoundError (std-7), the switch as
// MilestonesDisabledError. The route's own behaviour is proven against the server in
// routes/milestones-scope-reason.spec-590.integration.test.ts.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import {
  MILESTONES_DISABLED_CODE,
  MilestonesDisabledError,
  SCOPE_REASON_EXISTS_CODE,
  addScopeChangeReason,
  type MilestoneHistoryEvent,
} from './milestones';
import { ApiError, NotFoundError } from './errors';

const AC_48 = 'mindset-prod/memex-building-itself/specs/spec-590/acs/ac-48';
const EVENT_ID = '3f2a8c1e-5b7d-4e9a-8c6f-1d2e3f4a5b6c';

function mockFetch(status: number, body: unknown) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function lastCall(fetchMock: ReturnType<typeof mockFetch>): { url: string; method: string; body: unknown } {
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
  return { url, method: init.method ?? 'GET', body: init.body === undefined ? undefined : JSON.parse(init.body as string) };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('addScopeChangeReason', () => {
  it("posts the reason to the event's reason route and returns the event as the history reads it", async () => {
    tagAc(AC_48);
    const event: Partial<MilestoneHistoryEvent> = {
      id: EVENT_ID,
      kind: 'spec_joined',
      reason: 'Billing needs it first',
      reasonAddedByName: 'Pat Example',
      reasonAddedAt: '2026-10-21T14:00:00.000Z',
    };
    const f = mockFetch(200, { milestone: { id: 'm', handle: 'ms-3' }, event });
    const out = await addScopeChangeReason('ms-3', EVENT_ID, 'Billing needs it first');
    expect(out.event).toMatchObject({ id: EVENT_ID, reasonAddedByName: 'Pat Example' });
    expect(lastCall(f)).toMatchObject({ method: 'POST', body: { reason: 'Billing needs it first' } });
    expect(lastCall(f).url).toMatch(new RegExp(`/milestones/ms-3/history/${EVENT_ID}/reason$`));
  });

  it('encodes the path segments it is given', async () => {
    tagAc(AC_48);
    const f = mockFetch(200, { milestone: { id: 'm', handle: 'ms-3' }, event: {} });
    await addScopeChangeReason('ms-3', 'a/b?c', 'Why');
    expect(lastCall(f).url).toMatch(/\/milestones\/ms-3\/history\/a%2Fb%3Fc\/reason$/);
  });

  it('surfaces a reason already there as a 409, a missing event as a plain not-found, and the switch as its sentence', async () => {
    tagAc(AC_48);
    expect(SCOPE_REASON_EXISTS_CODE).toBe('scope_reason_exists');
    mockFetch(409, { error: 'This scope change already has a reason: "First".', code: SCOPE_REASON_EXISTS_CODE });
    const taken = await addScopeChangeReason('ms-3', EVENT_ID, 'Second').catch((e: unknown) => e);
    expect(taken).toBeInstanceOf(ApiError);
    expect((taken as ApiError).status).toBe(409);
    expect((taken as ApiError).code).toBe(SCOPE_REASON_EXISTS_CODE);
    expect((taken as Error).message).toMatch(/already has a reason/);

    mockFetch(404, { error: 'Scope change not found on ms-3' });
    const missing = await addScopeChangeReason('ms-3', EVENT_ID, 'Why').catch((e: unknown) => e);
    expect(missing).toBeInstanceOf(NotFoundError);
    expect(missing).not.toBeInstanceOf(MilestonesDisabledError);

    mockFetch(404, { error: 'Milestones is off', code: MILESTONES_DISABLED_CODE });
    const off = await addScopeChangeReason('ms-3', EVENT_ID, 'Why').catch((e: unknown) => e);
    expect(off).toBeInstanceOf(MilestonesDisabledError);
  });
});
