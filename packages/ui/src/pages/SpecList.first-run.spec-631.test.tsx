// spec-631: before the agent's first result the Specs page offers no browser Spec creation
// and leads back to Home. Rendered through the real board with only the network mocked.

import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import type { DocSummary } from '../api/types';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-631/acs/ac-${n}`;

const { run, fetchDocs, modal } = vi.hoisted(() => ({
  run: { pending: false, active: false, completed: false },
  fetchDocs: vi.fn(),
  modal: { lastOpen: false },
}));

vi.mock('../api/client', async () => ({
  ...(await vi.importActual<typeof import('../api/client')>('../api/client')),
  fetchDocs: (...args: unknown[]) => fetchDocs(...args),
  fetchMemexTags: () => Promise.resolve([]),
}));
vi.mock('../components/features/useFirstRun', () => ({ useFirstRun: () => run }));
vi.mock('../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => {} }));
vi.mock('../hooks/useMemexAccess', () => ({
  useMemexAccess: () => ({ isAuthenticated: true, membership: null, canWrite: true, isReadOnly: false }),
}));
vi.mock('../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn() }) }));
vi.mock('../components/AuthContext', () => ({ useAuth: () => ({ session: null, user: null }) }));
vi.mock('../components/CreateOrgBanner', () => ({ CreateOrgBanner: () => null }));
vi.mock('../components/NewSpecModal', () => ({
  NewSpecModal: ({ open }: { open: boolean }) => {
    modal.lastOpen = open;
    return open ? <div>New Spec dialog</div> : null;
  },
}));
vi.mock('../components/ShareModal', () => ({ ShareModal: () => null }));
vi.mock('../components/RenameSpecDialog', () => ({ RenameSpecDialog: () => null }));
vi.mock('../components/MoveSpecDialog', () => ({ MoveSpecDialog: () => null }));

import { SpecList } from './SpecList';

const spec: DocSummary = {
  id: 'd1',
  handle: 'spec-1',
  title: 'Existing Spec',
  docType: 'spec',
  status: 'specify',
  parentDocId: null,
  createdAt: '2026-01-01T00:00:00Z',
  statusChangedAt: '2026-01-01T00:00:00Z',
  sectionCount: 0,
  archivedAt: null,
  boardKey: 'a',
  pausedAt: null,
  pausedByName: null,
  pauseReason: null,
  pausedLatestAt: null,
};

function Search() {
  return <output data-testid="search">{useLocation().search}</output>;
}

function renderBoard(entry = '/acme/team/specs') {
  window.history.pushState({}, '', '/acme/team/specs');
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <SpecList />
      <Search />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  // spec-647: the list is the default; these tests drive the board, the remembered toggle.
  localStorage.setItem('memex:specs:view', 'board');
  Object.assign(run, { pending: false, active: false, completed: false });
  modal.lastOpen = false;
  fetchDocs.mockReset();
  fetchDocs.mockResolvedValue([]);
});

describe('Specs before the first agent result', () => {
  it('an empty board explains what the agent will write and links to Getting Started', async () => {
    tagAc(AC(5));
    tagAc(AC(9));
    tagAc('mindset-prod/memex-building-itself/specs/spec-634/acs/ac-16');
    run.active = true;
    renderBoard();
    const empty = await screen.findByTestId('specs-first-run-empty');
    expect(empty).toHaveTextContent('Your coding agent will write your first Spec here.');
    expect(screen.getByRole('link', { name: 'Go to Getting Started' })).toHaveAttribute('href', '/acme/team/home');
    expect(screen.queryByRole('button', { name: /New Spec/ })).not.toBeInTheDocument();
    expect(screen.queryByText('Add spec')).not.toBeInTheDocument();
  });

  it('?new=1 does not open the dialog and is cleared', async () => {
    tagAc(AC(14));
    run.active = true;
    renderBoard('/acme/team/specs?new=1');
    await screen.findByTestId('specs-first-run-empty');
    await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent(''));
    expect(screen.getByTestId('search').textContent).not.toContain('new=1');
    expect(screen.queryByText('New Spec dialog')).not.toBeInTheDocument();
  });

  it('existing work stays visible, with no way to add to it here', async () => {
    tagAc(AC(9));
    tagAc(AC(14));
    run.active = true;
    fetchDocs.mockResolvedValue([spec]);
    renderBoard();
    expect(await screen.findByText('Existing Spec')).toBeInTheDocument();
    expect(screen.queryByTestId('specs-first-run-empty')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /New Spec/ })).not.toBeInTheDocument();
    expect(screen.queryByText('Add spec')).not.toBeInTheDocument();
  });

  it('offers nothing while the state is still loading, and keeps ?new=1 until it is known', async () => {
    tagAc(AC(14));
    run.pending = true;
    renderBoard('/acme/team/specs?new=1');
    await waitFor(() => expect(fetchDocs).toHaveBeenCalled());
    await screen.findByTestId('kanban-board');
    expect(screen.queryByRole('button', { name: /New Spec/ })).not.toBeInTheDocument();
    expect(screen.getByTestId('search')).toHaveTextContent('new=1');
    expect(modal.lastOpen).toBe(false);
  });
});

describe('Specs for everyone else', () => {
  it('existing users keep the board, its create actions and ?new=1', async () => {
    tagAc(AC(10));
    tagAc(AC(14));
    renderBoard('/acme/team/specs?new=1');
    expect(await screen.findByText('New Spec dialog')).toBeInTheDocument();
  });

  it('keeps + New Spec and Add spec once the first result exists', async () => {
    tagAc(AC(14));
    run.completed = true;
    fetchDocs.mockResolvedValue([spec]);
    renderBoard();
    expect(await screen.findByRole('button', { name: /New Spec/ })).toBeInTheDocument();
    expect(screen.getByText('Add spec')).toBeInTheDocument();
  });
});
