// spec-664 — the Specs list: the Draft label and tab (ac-3), the Priority / Most recent
// switch (ac-12), and "Show N more" past the first 10 rows (ac-15).

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { DocSummary } from '../api/types';

const SPEC = 'mindset-prod/memex-building-itself/specs/spec-664';
const ac = (n: number) => `${SPEC}/acs/ac-${n}`;

vi.mock('../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => {} }));
const fetchDocsMock = vi.fn();
vi.mock('../api/client', () => ({
  fetchDocs: (...args: unknown[]) => fetchDocsMock(...args),
  fetchMemexTags: () => Promise.resolve([]),
  updateDocStatus: vi.fn(),
  archiveDoc: vi.fn(),
}));
vi.mock('../components/NewSpecModal', () => ({ NewSpecModal: () => null }));
vi.mock('../components/ShareModal', () => ({ ShareModal: () => null }));
vi.mock('../components/RenameSpecDialog', () => ({ RenameSpecDialog: () => null }));
vi.mock('../components/MoveSpecDialog', () => ({ MoveSpecDialog: () => null }));
vi.mock('../components/CreateOrgBanner', () => ({ CreateOrgBanner: () => null }));
vi.mock('../components/AuthContext', () => ({
  useAuth: () => ({ session: null, user: { email: 'me@example.test' } }),
}));
vi.mock('../hooks/useMemexAccess', () => ({
  useMemexAccess: () => ({ isAuthenticated: true, membership: null, canWrite: true, isReadOnly: false, isVisitedReadOnly: false }),
}));

import { SpecList } from './SpecList';

function Where() {
  const loc = useLocation();
  return <div data-testid="where">{loc.pathname + loc.search}</div>;
}

function spec(over: Partial<DocSummary> & Pick<DocSummary, 'id' | 'handle' | 'title'>): DocSummary {
  return {
    docType: 'spec',
    status: 'build',
    parentDocId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    statusChangedAt: '2026-01-01T00:00:00.000Z',
    sectionCount: 0,
    archivedAt: null,
    ...over,
  } as DocSummary;
}

const at = (iso: string) => ({ at: iso, narrative: 'changed' });

// Board keys run AGAINST activity, so the two orders are told apart.
const SPECS = [
  spec({ id: '1', handle: 'spec-1', title: 'Top of the board', status: 'build', boardKey: 'a0', lastActivity: at('2026-03-01T00:00:00.000Z') }),
  spec({ id: '2', handle: 'spec-2', title: 'Drafted in build', status: 'build', boardKey: 'a1', draftAt: '2026-09-02T00:00:00.000Z', draftByName: 'Fixture Person', lastActivity: at('2026-09-01T00:00:00.000Z') }),
  spec({ id: '3', handle: 'spec-3', title: 'Specify spec', status: 'specify', boardKey: 'a2', lastActivity: at('2026-06-01T00:00:00.000Z') }),
  spec({ id: '4', handle: 'spec-4', title: 'Drafted and done', status: 'done', boardKey: 'a3', draftAt: '2026-09-03T00:00:00.000Z', statusChangedAt: '2026-08-01T00:00:00.000Z' }),
  spec({ id: '5', handle: 'spec-5', title: 'Done earlier', status: 'done', boardKey: 'a4', statusChangedAt: '2026-05-01T00:00:00.000Z' }),
];

function renderPage(path = '/ns/mx/specs') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/:ns/:mx/specs" element={<><SpecList /><Where /></>} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

const rowTitles = () => screen.getAllByTestId('spec-row-title').map((el) => el.textContent);

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  fetchDocsMock.mockResolvedValue(SPECS);
});

describe('the Draft label and the Draft tab (ac-3, ac-9)', () => {
  it('a Spec marked as draft shows one quiet Draft pill on its row, and keeps its phase', async () => {
    tagAc(ac(3));
    tagAc(ac(9));
    renderPage();
    await screen.findByTestId('spec-list');
    const row = screen.getAllByTestId('spec-row').find((r) => r.getAttribute('data-handle') === 'spec-2')!;
    expect(within(row).getByTestId('spec-row-draft')).toHaveTextContent('Draft');
    expect(within(row).getByTestId('spec-row-draft')).toHaveAttribute('title', expect.stringContaining('Fixture Person'));
    expect(within(row).getByTestId('spec-row-phase')).toHaveTextContent('Build');
    const plain = screen.getAllByTestId('spec-row').find((r) => r.getAttribute('data-handle') === 'spec-1')!;
    expect(within(plain).queryByTestId('spec-row-draft')).toBeNull();
  });

  it('the Draft tab lists exactly the Specs flagged draft, in any phase, Done included', async () => {
    tagAc(ac(3));
    tagAc(ac(9));
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('spec-list');
    expect(screen.getByTestId('phase-tab-count-draft')).toHaveTextContent('2');
    // The phase tabs count by phase only.
    expect(screen.getByTestId('phase-tab-count-build')).toHaveTextContent('2');
    await user.click(screen.getByTestId('phase-tab-draft'));
    expect(rowTitles().sort()).toEqual(['Drafted and done', 'Drafted in build']);
  });

  it('the board shows the pill on a draft card, and has no Draft column', async () => {
    tagAc(ac(3));
    tagAc(ac(9));
    localStorage.setItem('memex:specs:view', 'board');
    renderPage();
    await screen.findByTestId('kanban-board');
    expect(screen.getAllByTestId('spec-card-draft')).toHaveLength(1);
    expect(screen.queryByTestId('kanban-column-draft')).toBeNull();
    expect(screen.getByTestId('kanban-column-specify')).toBeInTheDocument();
    expect(screen.queryByTestId('specs-sort-toggle')).toBeNull();
  });
});

describe('Priority / Most recent (ac-12)', () => {
  it('defaults to Priority: the board order across phases, then Done by completion date', async () => {
    tagAc(ac(12));
    tagAc(ac(16));
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('spec-list');
    expect(screen.getByTestId('specs-sort-priority')).toHaveAttribute('aria-pressed', 'true');
    expect(rowTitles()).toEqual(['Top of the board', 'Drafted in build', 'Specify spec']);
    await user.click(screen.getByTestId('phase-tab-done'));
    expect(rowTitles()).toEqual(['Drafted and done', 'Done earlier']);
  });

  it('Most recent orders by latest activity, and the choice is remembered for the next visit', async () => {
    tagAc(ac(12));
    tagAc(ac(16));
    const user = userEvent.setup();
    const first = renderPage();
    await screen.findByTestId('spec-list');
    await user.click(screen.getByTestId('specs-sort-recent'));
    expect(rowTitles()).toEqual(['Drafted in build', 'Specify spec', 'Top of the board']);
    first.unmount();

    renderPage();
    await screen.findByTestId('spec-list');
    expect(screen.getByTestId('specs-sort-recent')).toHaveAttribute('aria-pressed', 'true');
    expect(rowTitles()).toEqual(['Drafted in build', 'Specify spec', 'Top of the board']);
  });

  it('a storage that throws still renders, in Priority', async () => {
    tagAc(ac(12));
    tagAc(ac(16));
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    try {
      renderPage();
      await screen.findByTestId('spec-list');
      expect(screen.getByTestId('specs-sort-priority')).toHaveAttribute('aria-pressed', 'true');
    } finally {
      get.mockRestore();
    }
  });
});

describe('Show N more (ac-15)', () => {
  const many = Array.from({ length: 14 }, (_, i) =>
    spec({ id: `m${i}`, handle: `spec-${100 + i}`, title: `Many ${String(i).padStart(2, '0')}`, status: i < 12 ? 'build' : 'specify', boardKey: `b${String(i).padStart(2, '0')}` }),
  );

  it('shows the first 10 and names how many are hidden; the control reveals the rest', async () => {
    tagAc(ac(15));
    tagAc(ac(17));
    fetchDocsMock.mockResolvedValue(many);
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('spec-list');
    expect(screen.getAllByTestId('spec-row')).toHaveLength(10);
    expect(screen.getByTestId('spec-list-show-more')).toHaveTextContent('Show 4 more');
    await user.click(screen.getByTestId('spec-list-show-more'));
    expect(screen.getAllByTestId('spec-row')).toHaveLength(14);
    expect(screen.queryByTestId('spec-list-show-more')).toBeNull();
  });

  it('the cut follows the tab and the sort, and resets to 10 when either changes', async () => {
    tagAc(ac(15));
    tagAc(ac(17));
    fetchDocsMock.mockResolvedValue(many);
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('spec-list');
    await user.click(screen.getByTestId('spec-list-show-more'));
    expect(screen.getAllByTestId('spec-row')).toHaveLength(14);

    await user.click(screen.getByTestId('specs-sort-recent'));
    expect(screen.getAllByTestId('spec-row')).toHaveLength(10);

    await user.click(screen.getByTestId('phase-tab-build'));
    expect(screen.getAllByTestId('spec-row')).toHaveLength(10);
    expect(screen.getByTestId('spec-list-show-more')).toHaveTextContent('Show 2 more');

    await user.click(screen.getByTestId('phase-tab-specify'));
    expect(screen.getAllByTestId('spec-row')).toHaveLength(2);
    expect(screen.queryByTestId('spec-list-show-more')).toBeNull();
  });

  it('a filter change resets the cut', async () => {
    tagAc(ac(15));
    tagAc(ac(17));
    fetchDocsMock.mockResolvedValue(many.map((d, i) => (i < 12 ? { ...d, creator: { name: 'Me', email: 'me@example.test' } } : d)));
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('spec-list');
    await user.click(screen.getByTestId('spec-list-show-more'));
    await user.click(screen.getByTestId('specs-filter-mine'));
    expect(screen.getAllByTestId('spec-row')).toHaveLength(10);
    expect(screen.getByTestId('spec-list-show-more')).toHaveTextContent('Show 2 more');
    await waitFor(() => expect(screen.getByTestId('where').textContent).toContain('assignee=me'));
  });
});
