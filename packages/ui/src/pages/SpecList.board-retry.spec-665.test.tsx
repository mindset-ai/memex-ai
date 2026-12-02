// spec-665 t-6 (ac-6): a Specs board load that fails, or has not settled after the
// timeout, shows a clear "having trouble loading" message with a Retry that re-runs
// the load — never an endless spinner.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { SpecList } from './SpecList';
import type { DocSummary } from '../api/types';

const AC6 = 'mindset-prod/memex-building-itself/specs/spec-665/acs/ac-6';

// Capture the board's live refetch so a test can play a change arriving.
const { stream } = vi.hoisted(() => ({ stream: { onChange: null as null | (() => void) } }));
vi.mock('../hooks/useDocChangeStream', () => ({
  useDocChangeStream: (_docId: unknown, cb: () => void) => {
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

/** A fetch that never settles on its own — only an abort ends it, as fetch does. */
function hangingFetch(_type: string, opts: { signal?: AbortSignal }) {
  return new Promise<DocSummary[]>((_resolve, reject) => {
    opts.signal?.addEventListener('abort', () =>
      reject(new DOMException('The operation was aborted.', 'AbortError')),
    );
  });
}

function renderBoard() {
  return render(
    <MemoryRouter>
      <SpecList />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  localStorage.setItem('memex:specs:view', 'board');
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('ac-6 — the Specs board offers a Retry instead of an endless spinner', () => {
  it('a failed load shows the trouble message, and Retry re-runs the load', async () => {
    tagAc(AC6);
    fetchDocsMock.mockRejectedValueOnce(new Error('Server error (500)'));
    renderBoard();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("We're having trouble loading your Specs.");
    expect(alert).toHaveTextContent('Server error (500)');
    const retry = screen.getByRole('button', { name: 'Retry' });
    // A real, focusable button.
    retry.focus();
    expect(retry).toHaveFocus();

    fetchDocsMock.mockResolvedValueOnce([SPEC]);
    await userEvent.click(retry);

    expect(await screen.findByText('Recovered spec')).toBeInTheDocument();
    expect(fetchDocsMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('a load that has not settled after 10 s is aborted and shows the trouble state', async () => {
    tagAc(AC6);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fetchDocsMock.mockImplementationOnce(hangingFetch);
    renderBoard();

    // Still loading just before the timeout: the spinner, announced as a status.
    await act(async () => {
      vi.advanceTimersByTime(9_900);
    });
    expect(screen.getByRole('status')).toHaveTextContent('Loading');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("We're having trouble loading your Specs.");
    expect(alert).toHaveTextContent('The server did not respond in time.');
    // The request itself was abandoned, not left running.
    const { signal } = fetchDocsMock.mock.calls[0][1] as { signal: AbortSignal };
    expect(signal.aborted).toBe(true);

    vi.useRealTimers();
    fetchDocsMock.mockResolvedValueOnce([SPEC]);
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Recovered spec')).toBeInTheDocument();
  });

  it('a board already on screen is not taken down by a slow live refetch', async () => {
    tagAc(AC6);
    fetchDocsMock.mockResolvedValueOnce([SPEC]);
    renderBoard();
    expect(await screen.findByText('Recovered spec')).toBeInTheDocument();
    // A live change arrives and its refetch hangs past the timeout: the board the
    // person is reading stays up.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fetchDocsMock.mockImplementationOnce(hangingFetch);
    await act(async () => {
      stream.onChange?.();
    });
    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });
    expect(fetchDocsMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Recovered spec')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
