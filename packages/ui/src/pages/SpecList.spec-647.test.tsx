// spec-647 t-3 — the Specs page as a person meets it: a list by default, phase tabs
// with counts, one filter row with a ⋯ menu, and a remembered List / Board toggle.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { DocSummary } from '../api/types';

const SPEC = 'mindset-prod/memex-building-itself/specs/spec-647';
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

const SPECS = [
  spec({ id: '1', handle: 'spec-1', title: 'Old build', status: 'build', boardKey: 'a0', lastActivity: at('2026-03-01T00:00:00.000Z') }),
  spec({ id: '2', handle: 'spec-2', title: 'Fresh draft', status: 'specify', draftAt: '2026-09-01T00:00:00.000Z', boardKey: 'a1', lastActivity: at('2026-09-01T00:00:00.000Z'), creator: { name: 'Me', email: 'me@example.test' } }),
  spec({ id: '3', handle: 'spec-3', title: 'Middle verify', status: 'verify', boardKey: 'a2', lastActivity: at('2026-06-01T00:00:00.000Z'), hasQaReport: true }),
  spec({ id: '4', handle: 'spec-4', title: 'Finished', status: 'done', boardKey: 'a3', openDecisions: 1 }),
  spec({ id: '5', handle: 'spec-5', title: 'Another build', status: 'build', boardKey: 'a4', openDecisions: 2, assignees: [{ userId: 'u', name: 'Owner', email: 'o@example.test' }] }),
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

describe('the list is the default (ac-1)', () => {
  it('opens as a list: one row per active Spec with handle, title, phase, owner, status and last active, in priority order', async () => {
    tagAc(ac(1));
    tagAc(ac(9));
    renderPage();
    await screen.findByTestId('spec-list');
    expect(screen.queryByTestId('kanban-board')).toBeNull();
    // Active hides Done. spec-664 (ac-12): the default order is the team's priority
    // order, the board's one order across phases; "Most recent" is a switch away.
    expect(rowTitles()).toEqual(['Old build', 'Fresh draft', 'Middle verify', 'Another build']);
    const row = screen.getAllByTestId('spec-row').find((r) => r.getAttribute('data-handle') === 'spec-5')!;
    expect(row).toHaveTextContent('spec-5');
    expect(within(row).getByTestId('spec-row-phase')).toHaveTextContent('Build');
    expect(within(row).getByTestId('spec-row-owner')).toHaveTextContent('Owner');
    expect(within(row).getByTestId('spec-status')).toHaveTextContent('2 decisions');
    expect(within(row).getByTestId('spec-row-active')).not.toBeEmptyDOMElement();
    expect(row.getAttribute('draggable')).not.toBe('true');
  });

  it('asks the server for what the sort and the single status read', async () => {
    tagAc(ac(1));
    renderPage();
    await screen.findByTestId('spec-list');
    expect(fetchDocsMock).toHaveBeenCalledWith('spec', {
      include: ['acHealth', 'assignees', 'lastActivity', 'openDecisions', 'qaReport'],
      signal: expect.any(AbortSignal),
    });
  });
});

describe('phase tabs (ac-2)', () => {
  it('each tab shows its count and exactly that many rows', async () => {
    tagAc(ac(2));
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('spec-list');
    // spec-664: Draft counts the Specs flagged draft (here one, in Specify); the phase
    // tabs count by phase only.
    const expected = { active: 4, draft: 1, specify: 1, build: 2, verify: 1, done: 1 } as const;
    for (const [tab, n] of Object.entries(expected)) {
      await user.click(screen.getByTestId(`phase-tab-${tab}`));
      expect(screen.getByTestId(`phase-tab-count-${tab}`)).toHaveTextContent(String(n));
      expect(screen.queryAllByTestId('spec-row')).toHaveLength(n);
      expect(screen.getByTestId(`phase-tab-${tab}`)).toHaveAttribute('aria-selected', 'true');
    }
    expect(screen.getByTestId('where').textContent).toContain('phase=done');
  });

  it('counts follow the filters', async () => {
    tagAc(ac(2));
    tagAc(ac(5));
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('spec-list');
    await user.click(screen.getByTestId('specs-filter-mine'));
    expect(screen.getByTestId('phase-tab-count-active')).toHaveTextContent('1');
    expect(rowTitles()).toEqual(['Fresh draft']);
  });
});

describe('List / Board toggle (ac-3)', () => {
  it('switches to the board and remembers the choice for the next visit', async () => {
    tagAc(ac(3));
    tagAc(ac(10));
    const user = userEvent.setup();
    const first = renderPage();
    await screen.findByTestId('spec-list');
    await user.click(screen.getByTestId('specs-view-board'));
    expect(screen.getByTestId('kanban-board')).toBeInTheDocument();
    expect(screen.queryByTestId('spec-list')).toBeNull();
    first.unmount();

    renderPage();
    expect(await screen.findByTestId('kanban-board')).toBeInTheDocument();
    expect(screen.getByTestId('specs-view-board')).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByTestId('specs-view-list'));
    expect(screen.getByTestId('spec-list')).toBeInTheDocument();
  });
});

describe('filter row and ⋯ menu (ac-5)', () => {
  it('offers search, Mine / Everyone and Tag in the row, and the rest behind ⋯', async () => {
    tagAc(ac(5));
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('spec-list');
    const row = screen.getByTestId('specs-filter-row');
    expect(within(row).getByTestId('search-palette-trigger-board')).toBeInTheDocument();
    expect(within(row).getByTestId('specs-filter-mine')).toBeInTheDocument();
    expect(within(row).getByTestId('specs-filter-everyone')).toBeInTheDocument();
    expect(within(row).getByTestId('tag-filter-toggle')).toBeInTheDocument();
    // The old header controls are gone from the page.
    expect(screen.queryByTestId('grounded-only-filter')).toBeNull();
    expect(screen.queryByTestId('archive-view-link')).toBeNull();
    expect(screen.queryByLabelText('Filter by assignee')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'More filters and views' }));
    const labels = screen.getAllByRole('menuitem').map((m) => m.textContent);
    expect(labels).toEqual(['Code-grounded only', 'Has QA report', 'Archived specs', 'Manage tags']);
  });

  it('Archived specs and Manage tags navigate from the menu', async () => {
    tagAc(ac(5));
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('spec-list');
    await user.click(screen.getByRole('button', { name: 'More filters and views' }));
    await user.click(screen.getByRole('menuitem', { name: 'Manage tags' }));
    // tenantPath reads window.location, which jsdom pins to "/", so the tenant prefix is absent here.
    expect(screen.getByTestId('where').textContent).toMatch(/\/specs\/tags$/);
  });

  it('Has QA report narrows the list and is reflected as ?qa=1', async () => {
    tagAc(ac(11));
    const user = userEvent.setup();
    renderPage();
    await screen.findByTestId('spec-list');
    await user.click(screen.getByRole('button', { name: 'More filters and views' }));
    await user.click(screen.getByRole('menuitem', { name: 'Has QA report' }));
    expect(rowTitles()).toEqual(['Middle verify']);
    expect(screen.getByTestId('where').textContent).toContain('qa=1');
  });

  it('a link to ?qa=1 opens with the filter on', async () => {
    tagAc(ac(11));
    renderPage('/ns/mx/specs?qa=1');
    await screen.findByTestId('spec-list');
    expect(rowTitles()).toEqual(['Middle verify']);
    expect(screen.getByTestId('clear-all-filters')).toBeInTheDocument();
  });

  it('the header has no Stats link: Insights has its own sidebar item (spec-664 ac-13)', async () => {
    renderPage();
    await screen.findByTestId('spec-list');
    expect(screen.queryByTestId('specs-stats-link')).toBeNull();
  });
});

describe('the board keeps the shared order (dec-2)', () => {
  it('board columns follow the board key, not activity', async () => {
    tagAc(ac(9));
    localStorage.setItem('memex:specs:view', 'board');
    renderPage();
    const build = await screen.findByTestId('kanban-column-build');
    await waitFor(() => expect(within(build).getAllByTestId('spec-card')).toHaveLength(2));
    const titles = within(build).getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(titles[0]).toContain('Old build');
    expect(titles[1]).toContain('Another build');
  });
});
