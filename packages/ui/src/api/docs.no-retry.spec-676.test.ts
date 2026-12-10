// spec-676 t-5 (ac-6): the Specs board asks for its list read without fetchWithRetry's
// two quick retries while it is already failing, so a backed-off reload is one read,
// not three. Every other caller keeps the retries.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { fetchDocs } from './docs';

const AC6 = 'mindset-prod/memex-building-itself/specs/spec-676/acs/ac-6';

const fetchMock = vi.fn();

beforeEach(() => {
  window.history.replaceState({}, '', '/acme/main/specs');
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => new Response('{}', { status: 503 }));
  vi.stubGlobal('fetch', fetchMock);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState({}, '', '/');
});

describe('spec-676 — fetchDocs noRetry', () => {
  it('sends a 503 list read once when noRetry is set', async () => {
    tagAc(AC6);
    const settled = fetchDocs('spec', { noRetry: true }).then(
      () => 'ok',
      () => 'failed',
    );
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await settled).toBe('failed');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('still retries a 503 twice (after 1 s and 2 s) by default', async () => {
    tagAc(AC6);
    const settled = fetchDocs('spec').then(
      () => 'ok',
      () => 'failed',
    );
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await settled).toBe('failed');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
