// spec-589 t-8 (ac-10, ac-3; dec-2) — the board card menu offers Pause… on an
// unpaused Spec and Unpause… on a paused one, to writers only (spec-596: write
// affordances follow useMemexAccess().canWrite). Either opens the shared
// PauseReasonDialog; once the server accepts the act the board refetches, the
// pill appears (or goes) and the card keeps its place.
//
// Rendered through the real SpecList + KanbanColumn + PauseReasonDialog, with
// only the network mocked, so the assertions read what a person sees and what
// the board sends.

import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';

import { SpecList } from './SpecList';
import type { DocSummary } from '../api/types';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-589/acs/ac-${n}`;

const fetchDocsMock = vi.fn();
const pauseDocMock = vi.fn();
const unpauseDocMock = vi.fn();
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client');
  return {
    ...actual,
    fetchDocs: (...a: unknown[]) => fetchDocsMock(...a),
    fetchMemexTags: () => Promise.resolve([]),
    pauseDoc: (...a: unknown[]) => pauseDocMock(...a),
    unpauseDoc: (...a: unknown[]) => unpauseDocMock(...a),
  };
});

vi.mock('../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => {} }));
const { access } = vi.hoisted(() => ({ access: { canWrite: true } }));
vi.mock('../hooks/useMemexAccess', () => ({
  useMemexAccess: () => ({
    isAuthenticated: true,
    membership: null,
    canWrite: access.canWrite,
    isReadOnly: !access.canWrite,
    isVisitedReadOnly: !access.canWrite,
  }),
}));
vi.mock('../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn() }) }));
vi.mock('../components/AuthContext', () => ({ useAuth: () => ({ session: null, user: null }) }));
vi.mock('../components/CreateOrgBanner', () => ({ CreateOrgBanner: () => null }));
vi.mock('../components/NewSpecModal', () => ({ NewSpecModal: () => null }));
vi.mock('../components/ShareModal', () => ({ ShareModal: () => null }));
vi.mock('../components/RenameSpecDialog', () => ({ RenameSpecDialog: () => null }));
vi.mock('../components/MoveSpecDialog', () => ({ MoveSpecDialog: () => null }));

function spec(id: string, seq: number, key: string, over: Partial<DocSummary> = {}): DocSummary {
  return {
    id,
    handle: `spec-${seq}`,
    title: `Title ${id}`,
    docType: 'spec',
    status: 'build',
    parentDocId: null,
    createdAt: '2026-01-01T00:00:00Z',
    statusChangedAt: '2026-01-01T00:00:00Z',
    sectionCount: 0,
    archivedAt: null,
    boardKey: key,
    pausedAt: null,
    pausedByName: null,
    pauseReason: null,
    pausedLatestAt: null,
    ...over,
  };
}

const PAUSE = {
  pausedAt: '2026-10-20T12:00:00Z',
  pausedByName: 'Ada',
  pauseReason: 'Waiting on the design review',
  pausedLatestAt: '2026-10-20T12:00:00Z',
};

const a = spec('a', 1, 'V001V');
const b = spec('b', 2, 'V002V');
const c = spec('c', 3, 'V003V');

async function renderBoard() {
  render(
    <MemoryRouter>
      <SpecList />
    </MemoryRouter>,
  );
  await screen.findByTestId('kanban-board');
}

const cardOf = (title: string) => screen.getByText(title).closest('[data-testid="spec-card"]') as HTMLElement;
const buildTitles = () =>
  within(screen.getByTestId('kanban-column-build'))
    .getAllByRole('heading', { level: 3 })
    .map((h) => h.textContent?.replace(/^\d+\.\s*/, ''));

async function openMenu(title: string) {
  await userEvent.click(screen.getByRole('button', { name: `Actions for ${title}` }));
}

beforeEach(() => {
  // spec-647: the list is the default; these tests drive the board, the remembered toggle.
  localStorage.setItem('memex:specs:view', 'board');
  vi.clearAllMocks();
  access.canWrite = true;
  pauseDocMock.mockResolvedValue(undefined);
  unpauseDocMock.mockResolvedValue(undefined);
});

describe('SpecList card menu: Pause… / Unpause… (spec-589 t-8)', () => {
  it('a writer gets Pause… on an unpaused Spec and Unpause… on a paused one, never both', async () => {
    tagAc(AC(10));
    fetchDocsMock.mockResolvedValue([a, spec('b', 2, 'V002V', PAUSE)]);
    await renderBoard();

    await openMenu('Title a');
    expect(screen.getByRole('menuitem', { name: 'Pause…' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Unpause…' })).toBeNull();
    await userEvent.keyboard('{Escape}');

    await openMenu('Title b');
    expect(screen.getByRole('menuitem', { name: 'Unpause…' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Pause…' })).toBeNull();
  });

  it('a read-only reader sees the pill but no menu, so no Pause… or Unpause…', async () => {
    tagAc(AC(10));
    tagAc(AC(3));
    access.canWrite = false;
    fetchDocsMock.mockResolvedValue([a, spec('b', 2, 'V002V', PAUSE)]);
    await renderBoard();

    expect(within(cardOf('Title b')).getByTestId('spec-card-paused')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Actions for/ })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /Pause…|Unpause…/ })).toBeNull();
  });

  it('Pause… opens the reason dialog; once paused the board refetches, the pill shows and the card keeps its place', async () => {
    tagAc(AC(10));
    tagAc(AC(3));
    fetchDocsMock.mockResolvedValueOnce([a, b, c]);
    await renderBoard();
    expect(buildTitles()).toEqual(['Title a', 'Title b', 'Title c']);
    expect(screen.queryByTestId('spec-card-paused')).toBeNull();

    await openMenu('Title b');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Pause…' }));
    const dialog = screen.getByRole('dialog', { name: 'Pause Spec' });
    expect(dialog).toHaveTextContent('Title b');

    fetchDocsMock.mockResolvedValue([a, spec('b', 2, 'V002V', PAUSE), c]);
    await userEvent.type(within(dialog).getByLabelText(/reason/i), 'Waiting on the design review');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Pause' }));

    expect(pauseDocMock).toHaveBeenCalledWith('b', 'Waiting on the design review');
    await waitFor(() => expect(within(cardOf('Title b')).getByTestId('spec-card-paused')).toBeInTheDocument());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(buildTitles()).toEqual(['Title a', 'Title b', 'Title c']);
  });

  it('Unpause… opens the reason dialog in unpause mode; once unpaused the pill is gone and the card keeps its place', async () => {
    tagAc(AC(10));
    tagAc(AC(3));
    fetchDocsMock.mockResolvedValueOnce([a, spec('b', 2, 'V002V', PAUSE), c]);
    await renderBoard();
    expect(within(cardOf('Title b')).getByTestId('spec-card-paused')).toBeInTheDocument();

    await openMenu('Title b');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Unpause…' }));
    const dialog = screen.getByRole('dialog', { name: 'Unpause Spec' });

    fetchDocsMock.mockResolvedValue([a, b, c]);
    await userEvent.type(within(dialog).getByLabelText(/reason/i), 'Review done');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Unpause' }));

    expect(unpauseDocMock).toHaveBeenCalledWith('b', 'Review done');
    expect(pauseDocMock).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByTestId('spec-card-paused')).toBeNull());
    expect(buildTitles()).toEqual(['Title a', 'Title b', 'Title c']);
  });

  it('a failed refetch after a pause that landed raises the board notice, never the error screen', async () => {
    tagAc(AC(10));
    fetchDocsMock.mockResolvedValueOnce([a, b, c]);
    await renderBoard();

    await openMenu('Title b');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Pause…' }));
    const dialog = screen.getByRole('dialog', { name: 'Pause Spec' });
    fetchDocsMock.mockRejectedValue(new Error('network down'));
    await userEvent.type(within(dialog).getByLabelText(/reason/i), 'Hot fix first');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Pause' }));

    expect(pauseDocMock).toHaveBeenCalledWith('b', 'Hot fix first');
    expect(await screen.findByTestId('board-notice')).toHaveTextContent(
      'Paused — refresh to see the latest board.',
    );
    // The board stays up: no "having trouble loading" screen replaces it.
    expect(screen.getByTestId('kanban-board')).toBeInTheDocument();
    expect(screen.queryByText(/having trouble loading your Specs/)).toBeNull();
  });

  it('a failed refetch after an unpause says "Unpaused"', async () => {
    tagAc(AC(10));
    fetchDocsMock.mockResolvedValueOnce([a, spec('b', 2, 'V002V', PAUSE), c]);
    await renderBoard();

    await openMenu('Title b');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Unpause…' }));
    fetchDocsMock.mockRejectedValueOnce(new Error('network down'));
    const dialog = screen.getByRole('dialog', { name: 'Unpause Spec' });
    await userEvent.type(within(dialog).getByLabelText(/reason/i), 'Review done');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Unpause' }));
    expect(await screen.findByTestId('board-notice')).toHaveTextContent(
      'Unpaused — refresh to see the latest board.',
    );
  });

  it('a successful refetch raises no notice', async () => {
    tagAc(AC(10));
    fetchDocsMock.mockResolvedValueOnce([a, b, c]);
    await renderBoard();
    await openMenu('Title b');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Pause…' }));
    fetchDocsMock.mockResolvedValue([a, spec('b', 2, 'V002V', PAUSE), c]);
    const dialog = screen.getByRole('dialog', { name: 'Pause Spec' });
    await userEvent.type(within(dialog).getByLabelText(/reason/i), 'Hot fix first');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(within(cardOf('Title b')).getByTestId('spec-card-paused')).toBeInTheDocument());
    expect(screen.queryByTestId('board-notice')).toBeNull();
  });

  it('cancelling the dialog makes no call and leaves the board as it was', async () => {
    tagAc(AC(10));
    fetchDocsMock.mockResolvedValue([a, b, c]);
    await renderBoard();

    await openMenu('Title a');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Pause…' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(pauseDocMock).not.toHaveBeenCalled();
    expect(fetchDocsMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the existing menu items and the move items around Pause…', async () => {
    tagAc(AC(10));
    fetchDocsMock.mockResolvedValue([a, b, c]);
    await renderBoard();

    await openMenu('Title b');
    for (const label of ['Move to top', 'Move up', 'Move down', 'Rename', 'Share', 'Pause…', 'Move to another memex', 'Archive']) {
      expect(screen.getByRole('menuitem', { name: label })).toBeInTheDocument();
    }
  });
});
