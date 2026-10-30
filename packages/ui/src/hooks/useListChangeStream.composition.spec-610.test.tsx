import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';

// spec-610 review H1 on #911: the board and list hooks sit behind useDocChangeStream's
// 200 ms debounce, which restarts on every event. The sibling spec-610 test mocks the
// stream and drives 1 s gaps, where the old code refetched too. This one wires the REAL
// useDocChangeStream (only fetch is faked) to the real hooks and drives a burst whose
// gaps never reach 200 ms — the regime s-6 measured in prod.

vi.mock('../components/AuthContext', () => ({
  useAuth: () => ({ token: 'test-token' }),
}));
vi.mock('../api/http', () => ({
  tenantBase: () => '/api/tenant',
  BASE_URL: '/api',
}));

// eslint-disable-next-line import/first
import { useBoardChangeStream, useListChangeStream } from './useListChangeStream';
// eslint-disable-next-line import/first
import { useDocChangeStream } from './useDocChangeStream';

const AC = 'mindset-prod/memex-building-itself/specs/spec-610/acs';
const AC_5 = `${AC}/ac-5`;
const AC_6 = `${AC}/ac-6`;
const AC_7 = `${AC}/ac-7`;

const GAP_MS = 100;

let push: ((chunk: string) => void) | null = null;
let closeStream: (() => void) | null = null;

function event(entity: string, action: string): string {
  return `event: doc_change\ndata: ${JSON.stringify({ entity, action })}\n\n`;
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: false });
  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation(() => {
      let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          controller = c;
        },
      });
      push = (chunk) => controller?.enqueue(new TextEncoder().encode(chunk));
      closeStream = () => {
        try {
          controller?.close();
        } catch {
          // already closed
        }
      };
      return Promise.resolve(new Response(body, { status: 200 }));
    }),
  );
});

afterEach(() => {
  closeStream?.();
  push = null;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Let the hook's fetch resolve and its reader start. */
async function connected(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(push).not.toBeNull();
}

/** A test event every GAP_MS for `ms`, letting the stream reader run between them. */
async function burst(ms: number): Promise<void> {
  for (let t = 0; t < ms; t += GAP_MS) {
    push!(event('test_event', 'created'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(GAP_MS);
    });
  }
}

describe('board and list hooks over the real stream, gaps under 200 ms', () => {
  it('the board refetches at least once per 30 s window through a 120 s burst', { timeout: 30_000 }, async () => {
    tagAc(AC_5);
    const refetch = vi.fn();
    renderHook(() => useBoardChangeStream(refetch, { random: () => 0 }));
    await connected();

    await burst(120_000);

    // Windows open at ~0.2 s, ~30.4 s, ~60.6 s, ~90.8 s; the 4th closes after the burst.
    expect(refetch.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(refetch.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it('a user change mid-burst refetches the board within 200 ms', async () => {
    tagAc(AC_6);
    const refetch = vi.fn();
    renderHook(() => useBoardChangeStream(refetch, { random: () => 0 }));
    await connected();

    await burst(5_000);
    const before = refetch.mock.calls.length;
    push!(event('document', 'updated'));
    await burst(200);
    expect(refetch.mock.calls.length).toBe(before + 1);
  });

  it('a list ignores the burst but refetches a user change within 200 ms', async () => {
    tagAc(AC_7);
    const refetch = vi.fn();
    renderHook(() => useListChangeStream(refetch));
    await connected();

    await burst(10_000);
    expect(refetch).not.toHaveBeenCalled();
    push!(event('section', 'updated'));
    await burst(200);
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('without maxWaitMs the debounce is unchanged: per-doc consumers gain no refetches', async () => {
    const onEvent = vi.fn();
    renderHook(() => useDocChangeStream(null, onEvent));
    await connected();

    await burst(5_000);
    expect(onEvent).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(onEvent).toHaveBeenCalledTimes(1);
  });
});
