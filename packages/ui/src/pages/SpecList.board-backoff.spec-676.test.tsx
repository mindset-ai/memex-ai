// spec-676 t-5 (ac-6, ac-19): a Specs board whose load keeps failing stops hammering
// the server. Automatic reloads (a stream reconnect or a change event) wait 5 s after
// the first consecutive failure, then 10, 20, 40, capped at 60 s, each plus up to 20%
// jitter. The first success resets the wait; the Retry button never waits; a healthy
// board still refetches at once on a reconnect.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { SpecList } from './SpecList';
import type { DocSummary } from '../api/types';

const ACS = 'mindset-prod/memex-building-itself/specs/spec-676/acs';
const AC6 = `${ACS}/ac-6`;
const AC19 = `${ACS}/ac-19`;

// Capture the board's live subscription so a test can play a stream reconnect, which
// the stream delivers as a `null` batch ("what changed is unknown").
const { stream } = vi.hoisted(() => ({
  stream: { onChange: null as null | ((changes: null) => void) },
}));
vi.mock('../hooks/useDocChangeStream', () => ({
  useDocChangeStream: (_docId: unknown, cb: (changes: null) => void) => {
    stream.onChange = cb;
  },
}));

const fetchDocsMock = vi.fn();
vi.mock('../api/client', () => ({
  fetchDocs: (...args: unknown[]) => fetchDocsMock(...args),
  updateDocStatus: vi.fn(),
  archiveDoc: vi.fn(),
}));
vi.mock('../components/NewSpecModal', () => ({ NewSpecModal: () => null }));
vi.mock('../components/ShareModal', () => ({ ShareModal: () => null }));
vi.mock('../components/RenameSpecDialog', () => ({ RenameSpecDialog: () => null }));
vi.mock('../components/MoveSpecDialog', () => ({ MoveSpecDialog: () => null }));
vi.mock('../components/CreateOrgBanner', () => ({ CreateOrgBanner: () => null }));
vi.mock('../components/AuthContext', () => ({
  useAuth: () => ({ session: null, user: { email: 'alice@x.com' } }),
}));
vi.mock('../hooks/useMemexAccess', () => ({
  useMemexAccess: () => ({
    isAuthenticated: false,
    membership: null,
    canWrite: false,
    isReadOnly: true,
    isVisitedReadOnly: false,
  }),
}));

const SPEC: DocSummary = {
  id: 's-1',
  handle: 'spec-1',
  title: 'Recovered spec',
  docType: 'spec',
  status: 'specify',
  parentDocId: null,
  createdAt: '2025-01-01T00:00:00Z',
  statusChangedAt: '2025-01-01T00:00:00Z',
  sectionCount: 0,
  archivedAt: null,
};

type FetchOpts = { signal?: AbortSignal; noRetry?: boolean };

/** When each board fetch started, on the fake clock. */
let fetchedAt: number[] = [];
/** What the next fetches do; the last entry repeats. */
let outcomes: Array<'fail' | 'ok' | 'hang'> = ['fail'];

function boardFetch(_type: string, opts: FetchOpts) {
  const outcome = outcomes[Math.min(fetchedAt.length, outcomes.length - 1)];
  fetchedAt.push(Date.now());
  if (outcome === 'ok') return Promise.resolve([SPEC]);
  if (outcome === 'fail') return Promise.reject(new Error('Server error (503)'));
  return new Promise<DocSummary[]>((_resolve, reject) => {
    opts.signal?.addEventListener('abort', () =>
      reject(new DOMException('The operation was aborted.', 'AbortError')),
    );
  });
}

const fetches = () => fetchedAt.length;
const gaps = () => fetchedAt.slice(1).map((t, i) => t - fetchedAt[i]);

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Ten stream reconnects, 100 ms apart: the crash loop's trigger, compressed. */
async function tenReconnects() {
  for (let i = 0; i < 10; i++) {
    await act(async () => {
      stream.onChange?.(null);
    });
    await advance(100);
  }
}

async function renderBoard() {
  render(
    <MemoryRouter>
      <SpecList />
    </MemoryRouter>,
  );
  await advance(0);
}

let random: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  localStorage.setItem('memex:specs:view', 'board');
  vi.clearAllMocks();
  fetchedAt = [];
  outcomes = ['fail'];
  fetchDocsMock.mockImplementation(boardFetch);
  vi.useFakeTimers();
  // No jitter unless a test asks for it: the schedule is then exactly 5/10/20/40/60 s.
  random = vi.spyOn(Math, 'random').mockReturnValue(0);
});

afterEach(() => {
  random.mockRestore();
  vi.useRealTimers();
});

describe('spec-676 — a failing Specs board backs its automatic reloads off', () => {
  it('ten reconnects after each failure produce one reload each, spaced 5, 10, 20, 40, then 60 s', async () => {
    tagAc(AC6);
    tagAc(AC19);
    await renderBoard();
    expect(screen.getByRole('alert')).toHaveTextContent("We're having trouble loading your Specs.");
    expect(fetches()).toBe(1);

    // Seven rounds of ten reconnects each: 70 triggers, seven reloads.
    for (const wait of [5_000, 10_000, 20_000, 40_000, 60_000, 60_000, 60_000]) {
      const before = fetches();
      await tenReconnects(); // 1 s of reconnects, right after the failure
      expect(fetches()).toBe(before);
      await advance(wait - 1_000 - 1);
      expect(fetches()).toBe(before); // 1 ms short of the wait: nothing yet
      await advance(1);
      expect(fetches()).toBe(before + 1); // one reload for the ten triggers
    }

    expect(gaps()).toEqual([5_000, 10_000, 20_000, 40_000, 60_000, 60_000, 60_000]);
    // Once backed off, a tab left open sends at most one read a minute.
    expect(Math.min(...gaps().slice(4))).toBeGreaterThanOrEqual(60_000);
  });

  it('jitter only ever lengthens a wait, by up to 20%', async () => {
    tagAc(AC19);
    random.mockReturnValue(0.999);
    await renderBoard();
    for (let round = 0; round < 6; round++) {
      const before = fetches();
      await tenReconnects();
      for (let waited = 0; fetches() === before && waited < 80_000; waited += 100) {
        await advance(100);
      }
    }
    const [first, second, third, fourth, fifth, sixth] = gaps();
    expect(first).toBeGreaterThan(5_900);
    expect(first).toBeLessThanOrEqual(6_000);
    expect(second).toBeGreaterThan(11_900);
    expect(second).toBeLessThanOrEqual(12_000);
    expect(third).toBeLessThanOrEqual(24_000);
    expect(fourth).toBeLessThanOrEqual(48_000);
    expect(fifth).toBeGreaterThan(71_900);
    expect(fifth).toBeLessThanOrEqual(72_000);
    expect(sixth).toBeLessThanOrEqual(72_000);
  });

  it('the first success resets the wait: the next reconnect refetches at once, and a later failure starts again at 5 s', async () => {
    tagAc(AC6);
    tagAc(AC19);
    outcomes = ['fail', 'fail', 'ok', 'fail', 'fail'];
    await renderBoard();
    await tenReconnects();
    await advance(5_000); // second load fails
    await tenReconnects();
    await advance(10_000); // third load succeeds
    expect(fetches()).toBe(3);
    expect(screen.getByText('Recovered spec')).toBeInTheDocument();

    // Healthy again: a reconnect refetches with no wait at all.
    await act(async () => {
      stream.onChange?.(null);
    });
    expect(fetches()).toBe(4);
    await advance(0); // ...and that refetch fails

    // The schedule starts over at 5 s, not at 20 s where it left off.
    await tenReconnects();
    await advance(3_999);
    expect(fetches()).toBe(4);
    await advance(1);
    expect(fetches()).toBe(5);
  });

  it('Retry loads at once during a wait, and cancels the reload that was waiting', async () => {
    tagAc(AC6);
    tagAc(AC19);
    await renderBoard();
    await tenReconnects(); // a reload is now waiting for the 5 s mark
    expect(fetches()).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(fetches()).toBe(2); // no wait: a person asked
    await advance(0);

    // The reload that was waiting does not also fire: Retry replaced it.
    await advance(120_000);
    expect(fetches()).toBe(2);

    // Retry keeps working at once however far the schedule has backed off.
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(fetches()).toBe(3);
  });

  it('a healthy board refetches at once on a reconnect', async () => {
    tagAc(AC6);
    outcomes = ['ok'];
    await renderBoard();
    expect(screen.getByText('Recovered spec')).toBeInTheDocument();
    expect(fetches()).toBe(1);

    await act(async () => {
      stream.onChange?.(null);
    });
    expect(fetches()).toBe(2);
    await act(async () => {
      stream.onChange?.(null);
    });
    expect(fetches()).toBe(3);
  });

  it('a failed live refetch of a board on screen counts as a failure', async () => {
    tagAc(AC6);
    outcomes = ['ok', 'fail'];
    await renderBoard();
    await act(async () => {
      stream.onChange?.(null);
    });
    await advance(0);
    expect(fetches()).toBe(2);

    await tenReconnects();
    await advance(3_999);
    expect(fetches()).toBe(2);
    await advance(1);
    expect(fetches()).toBe(3);
  });

  it('reconnects during a load that is still running do not restart it while the board is failing', async () => {
    tagAc(AC6);
    outcomes = ['fail', 'hang', 'fail'];
    await renderBoard();
    await tenReconnects();
    await advance(4_000); // the 5 s reload starts and hangs
    expect(fetches()).toBe(2);

    // Restarting it on every reconnect would be a read every few seconds, and the
    // 10 s load timeout would never be reached.
    await tenReconnects();
    expect(fetches()).toBe(2);
    const { signal } = fetchDocsMock.mock.calls[1][1] as FetchOpts;
    expect(signal?.aborted).toBe(false);

    // It times out at 10 s (the second failure); the reconnects it absorbed are
    // owed one reload, 10 s after that.
    await advance(9_000);
    expect(signal?.aborted).toBe(true);
    expect(fetches()).toBe(2);
    await advance(9_999);
    expect(fetches()).toBe(2);
    await advance(1);
    expect(fetches()).toBe(3);
  });

  it('only the first load of a failing run keeps the quick 503 retries', async () => {
    tagAc(AC6);
    outcomes = ['fail', 'fail', 'ok', 'ok'];
    await renderBoard();
    await tenReconnects();
    await advance(5_000);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await advance(0);
    await act(async () => {
      stream.onChange?.(null);
    });
    const noRetry = fetchDocsMock.mock.calls.map(([, opts]) => (opts as FetchOpts).noRetry === true);
    // healthy first load, backed-off reload, Retry while failing, healthy refetch
    expect(noRetry).toEqual([false, true, true, false]);
  });
});
