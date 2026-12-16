// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-5 — the client call behind the hidden Outcome page: it asks for the read at
// /api/:namespace/:memex/measured-outcomes/:handle (the address t-4 serves) and turns a 404
// into NotFoundError, which the page shows as not-found. Untagged: ac-14's server half is
// t-4's, and this only pins the address the page asks.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { OUTCOME_PAGE_SEGMENT, type OutcomePageRead } from '@memex/shared';
import { NotFoundError } from '../../errors';
import { fetchOutcomePage, outcomePageReadUrl } from './outcomePage';

const READ: OutcomePageRead = {
  outcome: { handle: 'ms-11', title: 'Simplified onboarding' },
  behaviours: [],
  health: { lastEventAt: null, refusalsLast24h: 0, recentRefusals: [] },
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetchOutcomePage', () => {
  it('builds the read address from the contract segment', () => {
    expect(OUTCOME_PAGE_SEGMENT).toBe('measured-outcomes');
    expect(outcomePageReadUrl('acme', 'main', 'ms-11')).toBe('/api/acme/main/measured-outcomes/ms-11');
    expect(outcomePageReadUrl('a b', 'm/x', 'ms-1')).toBe('/api/a%20b/m%2Fx/measured-outcomes/ms-1');
  });

  it('GETs the read and returns its body', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(READ), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(fetchOutcomePage('acme', 'main', 'ms-11')).resolves.toEqual(READ);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/acme/main/measured-outcomes/ms-11');
    expect(init.method).toBe('GET');
  });

  it('throws NotFoundError on a 404, whatever the reason the server refused', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'Not found' }), { status: 404 })));
    await expect(fetchOutcomePage('acme', 'main', 'ms-99')).rejects.toBeInstanceOf(NotFoundError);
  });
});
