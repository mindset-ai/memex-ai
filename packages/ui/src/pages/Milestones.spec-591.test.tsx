// spec-591 t-13 — the Milestones page's two tabs, Priorities and Done · n (dec-10;
// Design & UX § Milestones page: the Done tab).
//
//   ac-25  two tabs: Priorities (spec-590's ranked list, which leaves Done out) and
//          "Done · n", n the server's doneCount. Done lists the Done milestones in the
//          order the server sent them, newest first, with no drag and no rank. The tabs
//          are a keyboard-operable tablist, and `?tab=done` opens on Done. Empty: "No
//          milestones are done yet."
//   ac-6   a Done milestone appears on the Done tab: name and ms-N, the done date, the
//          target with "N days early / late", the counts line, exceptions and reopens,
//          every word the server's.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MilestoneDoneSummary, MilestoneListItem, MilestonePerson } from '../api/milestones';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;

// ── mocks ───────────────────────────────────────────────────────────────────

const api = vi.hoisted(() => ({
  fetchMilestones: vi.fn(),
  fetchMilestoneList: vi.fn(),
  rankMilestone: vi.fn(),
  createMilestone: vi.fn(),
}));
vi.mock('../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/milestones')>();
  return { ...actual, ...api };
});

const stream = vi.hoisted(() => ({ onEvent: null as null | ((changes: unknown) => void) }));
vi.mock('../hooks/useDocChangeStream', () => ({
  useDocChangeStream: (_docId: unknown, onEvent: (changes: unknown) => void) => {
    stream.onEvent = onEvent;
  },
}));

vi.mock('../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn() }) }));

const access = vi.hoisted(() => ({ canWrite: true }));
vi.mock('../hooks/useMemexAccess', () => ({ useMemexAccess: () => access }));

vi.mock('../components/AuthContext', () => ({
  useAuth: () => ({
    token: 't',
    user: { id: 'u-ada', name: 'Ada Quill', email: 'ada@example.test' },
    session: { memberships: [] },
  }),
}));
vi.mock('../components/PageHeader', () => ({
  PageHeader: ({ title, actions }: { title: string; actions?: React.ReactNode }) => (
    <header>
      <h1>{title}</h1>
      {actions}
    </header>
  ),
}));
vi.mock('../components/milestones/MilestonesSwitch', () => ({
  useMilestonesSwitch: () => ({ status: 'ready', enabled: true, tagGroup: 'milestone', update: () => {} }),
}));
vi.mock('../api/org', () => ({ listTeamMembersApi: vi.fn().mockResolvedValue([]) }));
vi.mock('../api/docs', () => ({ fetchMemexTags: vi.fn().mockResolvedValue([]) }));

import { Milestones } from './Milestones';

// ── fixtures (made-up people, std-31) ───────────────────────────────────────

const person = (userId: string, name: string): MilestonePerson => ({
  userId,
  name,
  avatarLabel: null,
  avatarColor: null,
});

function item(n: number, overrides: Partial<MilestoneListItem> = {}): MilestoneListItem {
  return {
    id: `id-${n}`,
    handle: `ms-${n}`,
    title: `Milestone title ${n}`,
    position: n,
    rankKey: `a${n}`,
    stage: 'in_progress',
    targetDate: null,
    targetLabel: 'No date',
    startedAt: null,
    owner: person(`u-${n}`, `Owner ${n}`),
    assignees: [],
    tag: { id: `tag-${n}`, scope: 'milestone', value: `m${n}` },
    specCounts: { draft: 0, specify: 0, build: 0, verify: 0, done: 0, total: 0 },
    specsDone: { done: 0, total: 0, doneEarlier: 0 },
    statusText: 'No Specs yet',
    doneAt: null,
    done: null,
    ...overrides,
  };
}

function summary(overrides: Partial<MilestoneDoneSummary> = {}): MilestoneDoneSummary {
  return {
    doneDateText: '24 Oct 2026',
    planned: 5,
    delivered: 4,
    wontDo: 1,
    moved: 0,
    removed: 0,
    archivedElsewhere: 0,
    exceptions: 0,
    reopenCount: 0,
    elapsedDays: 14,
    activeDays: 14,
    daysEarly: 6,
    targetText: '6 days early',
    summaryText: "Planned 5 · delivered 4 · 1 won't do · 0 moved",
    exceptionsText: null,
    reopenedText: null,
    ...overrides,
  };
}

function doneItem(n: number, title: string, overrides: Partial<MilestoneDoneSummary> = {}): MilestoneListItem {
  return item(n, {
    title,
    stage: 'done',
    targetDate: '2026-10-30',
    targetLabel: 'Due 30 Oct',
    statusText: `Done ${overrides.doneDateText ?? '24 Oct 2026'}`,
    doneAt: '2026-10-24T09:00:00.000Z',
    done: summary(overrides),
  });
}

const priorities = () => [item(1, { title: 'Northwind launch' }), item(2, { title: 'Harbour billing' })];

/** Newest first, as the server orders the Done listing. */
const doneList = () => [
  doneItem(7, 'Quarry search', {
    doneDateText: '26 Oct 2026',
    targetText: '2 days late',
    daysEarly: -2,
    summaryText: "Planned 3 · delivered 3 · 0 won't do · 1 moved · 1 removed",
    exceptions: 2,
    exceptionsText: '2 exceptions',
    reopenCount: 1,
    reopenedText: 'reopened once',
  }),
  doneItem(5, 'Lantern payouts', { doneDateText: '20 Oct 2026' }),
];

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

function renderPage(path = '/milestones') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="/milestones"
          element={
            <>
              <Milestones />
              <LocationProbe />
            </>
          }
        />
        <Route path="/milestones/:handle" element={<div data-testid="milestone-page-stub" />} />
      </Routes>
    </MemoryRouter>,
  );
}

const tab = (name: RegExp | string) => screen.getByRole('tab', { name });

beforeEach(() => {
  vi.clearAllMocks();
  stream.onEvent = null;
  access.canWrite = true;
  api.fetchMilestones.mockResolvedValue(priorities());
  api.fetchMilestoneList.mockResolvedValue({ stage: 'done', items: doneList(), doneCount: 2 });
});

// ── the tabs ────────────────────────────────────────────────────────────────

describe('spec-591 t-13: the Priorities and Done tabs', () => {
  it('shows Priorities and "Done · n", n the server doneCount, with Priorities selected (ac-25)', async () => {
    tagAc(AC(25));
    renderPage();
    expect(await screen.findByRole('tab', { name: 'Done · 2' })).toBeInTheDocument();
    const list = screen.getByRole('tablist');
    expect(within(list).getAllByRole('tab').map((t) => t.textContent)).toEqual(['Priorities', 'Done · 2']);
    expect(tab('Priorities')).toHaveAttribute('aria-selected', 'true');
    expect(tab('Done · 2')).toHaveAttribute('aria-selected', 'false');
    expect(api.fetchMilestoneList).toHaveBeenCalledWith('done');
  });

  it('keeps the Priorities tab as spec-590 ranked list, with no Done milestone in it (ac-25)', async () => {
    tagAc(AC(25));
    renderPage();
    const panel = await screen.findByRole('tabpanel', { name: 'Priorities' });
    await waitFor(() => expect(within(panel).getAllByTestId('milestone-row')).toHaveLength(2));
    expect(within(panel).queryByText('Quarry search')).not.toBeInTheDocument();
    expect(within(panel).getAllByTestId('milestone-drag-handle')).toHaveLength(2);
  });

  it('lists the Done milestones in the order the server sent them, newest first, with no drag (ac-25)', async () => {
    tagAc(AC(25));
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('tab', { name: 'Done · 2' }));
    const panel = screen.getByRole('tabpanel', { name: 'Done · 2' });
    const rows = within(panel).getAllByTestId('done-milestone-row');
    expect(rows.map((r) => within(r).getByTestId('done-milestone-title').textContent)).toEqual([
      'Quarry search',
      'Lantern payouts',
    ]);
    expect(within(panel).queryByTestId('milestone-drag-handle')).not.toBeInTheDocument();
    expect(within(panel).queryByTestId('milestone-row-rank')).not.toBeInTheDocument();
    expect(screen.queryByRole('tabpanel', { name: 'Priorities' })).not.toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/milestones?tab=done');
  });

  it('opens on the Done tab from ?tab=done (ac-25)', async () => {
    tagAc(AC(25));
    renderPage('/milestones?tab=done');
    expect(await screen.findByRole('tab', { name: 'Done · 2' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findAllByTestId('done-milestone-row')).toHaveLength(2);
  });

  it('shows "No milestones are done yet." when none are (ac-25)', async () => {
    tagAc(AC(25));
    api.fetchMilestoneList.mockResolvedValue({ stage: 'done', items: [], doneCount: 0 });
    renderPage('/milestones?tab=done');
    expect(await screen.findByText('No milestones are done yet.')).toBeInTheDocument();
    expect(tab('Done · 0')).toBeInTheDocument();
    expect(screen.queryByTestId('done-milestone-row')).not.toBeInTheDocument();
  });

  it('fetches the Done list again when a milestone enters or leaves Priorities, not on a re-rank (ac-25)', async () => {
    tagAc(AC(25));
    renderPage();
    await screen.findByRole('tab', { name: 'Done · 2' });
    await waitFor(() => expect(screen.getAllByTestId('milestone-row')).toHaveLength(2));
    expect(api.fetchMilestoneList).toHaveBeenCalledTimes(1);

    // The same milestones in another order (a re-rank): the Done list stays as it is.
    api.fetchMilestones.mockResolvedValueOnce([...priorities()].reverse());
    await act(async () => stream.onEvent?.([{ entity: 'milestone', action: 'ranked' }]));
    await waitFor(() => expect(api.fetchMilestones).toHaveBeenCalledTimes(2));
    expect(api.fetchMilestoneList).toHaveBeenCalledTimes(1);

    // One milestone marked done elsewhere leaves Priorities: the Done list follows.
    api.fetchMilestones.mockResolvedValueOnce([priorities()[0]]);
    api.fetchMilestoneList.mockResolvedValueOnce({ stage: 'done', items: doneList(), doneCount: 3 });
    await act(async () => stream.onEvent?.([{ entity: 'milestone', action: 'done' }]));
    expect(await screen.findByRole('tab', { name: 'Done · 3' })).toBeInTheDocument();
    expect(api.fetchMilestoneList).toHaveBeenCalledTimes(2);
  });
});

describe('spec-591 t-13: the tabs by keyboard', () => {
  it('moves along the tabs with the arrow keys, Home and End; only the selected tab is in the Tab order (ac-25)', async () => {
    tagAc(AC(25));
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('tab', { name: 'Done · 2' });
    expect(tab('Priorities')).toHaveAttribute('tabindex', '0');
    expect(tab('Done · 2')).toHaveAttribute('tabindex', '-1');

    tab('Priorities').focus();
    await user.keyboard('{ArrowRight}');
    expect(tab('Done · 2')).toHaveFocus();
    expect(tab('Done · 2')).toHaveAttribute('aria-selected', 'true');
    expect(tab('Done · 2')).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('tabpanel', { name: 'Done · 2' })).toBeInTheDocument();

    await user.keyboard('{ArrowRight}'); // wraps
    expect(tab('Priorities')).toHaveFocus();
    await user.keyboard('{End}');
    expect(tab('Done · 2')).toHaveFocus();
    await user.keyboard('{Home}');
    expect(tab('Priorities')).toHaveFocus();
    await user.keyboard('{ArrowLeft}'); // wraps
    expect(tab('Done · 2')).toHaveFocus();
    expect(tab('Done · 2')).toHaveAttribute('aria-selected', 'true');
  });

  it('ties each tab to its panel (ac-25)', async () => {
    tagAc(AC(25));
    renderPage();
    const prio = await screen.findByRole('tab', { name: 'Priorities' });
    const panel = screen.getByRole('tabpanel', { name: 'Priorities' });
    expect(prio).toHaveAttribute('aria-controls', panel.id);
    expect(panel).toHaveAttribute('aria-labelledby', prio.id);
  });
});

// ── a Done row ──────────────────────────────────────────────────────────────

describe('spec-591 t-13: a Done row', () => {
  it('shows name, ms-N, done date, target and days early or late, the counts, exceptions and reopens, as sent (ac-6)', async () => {
    tagAc(AC(6));
    tagAc(AC(25));
    renderPage('/milestones?tab=done');
    const [first, second] = await screen.findAllByTestId('done-milestone-row');
    expect(within(first).getByRole('link', { name: 'Quarry search' })).toHaveAttribute('href', '/milestones/ms-7');
    expect(first).toHaveTextContent('ms-7');
    expect(within(first).getByTestId('done-milestone-date')).toHaveTextContent('Done 26 Oct 2026');
    expect(within(first).getByTestId('done-milestone-target')).toHaveTextContent('Due 30 Oct · 2 days late');
    expect(within(first).getByTestId('done-milestone-summary')).toHaveTextContent(
      "Planned 3 · delivered 3 · 0 won't do · 1 moved · 1 removed",
    );
    expect(within(first).getByTestId('done-milestone-exceptions')).toHaveTextContent('2 exceptions');
    expect(within(first).getByTestId('done-milestone-reopened')).toHaveTextContent('reopened once');

    // No exceptions and no reopens: neither line.
    expect(within(second).getByTestId('done-milestone-target')).toHaveTextContent('Due 30 Oct · 6 days early');
    expect(within(second).queryByTestId('done-milestone-exceptions')).not.toBeInTheDocument();
    expect(within(second).queryByTestId('done-milestone-reopened')).not.toBeInTheDocument();
  });
});
