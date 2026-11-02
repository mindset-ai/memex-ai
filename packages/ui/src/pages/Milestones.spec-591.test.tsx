// spec-591 t-13 — the Milestones page's two tabs, Priorities and Done · n (dec-10;
// Design & UX § Milestones page: the Done tab).
//
//   ac-25  two tabs: Priorities (spec-590's ranked list, which leaves Done out) and
//          "Done · n", n the doneCount the Priorities reply carries, so the page still
//          loads with one request. Done lists the Done milestones in the order the server
//          sent them, newest first, with no drag and no rank; it is fetched only once the
//          Done tab is open, and kept live over the change stream while it is. `?tab=done`
//          opens on Done. Empty: "No milestones are done yet."
//   ac-6   a Done milestone appears on the Done tab: name and ms-N, the done date, the
//          target line, the counts line, exceptions and reopens, every word the server's.
// The tablist's keyboard and ARIA wiring is tested here too, untagged: it is the page's
// own contract, not an AC's.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MilestoneDoneSummary, MilestoneList, MilestoneListItem, MilestonePerson } from '../api/milestones';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;

// ── mocks ───────────────────────────────────────────────────────────────────

const api = vi.hoisted(() => ({
  fetchMilestoneList: vi.fn(),
  // spec-599 t-4: the Archived tab's listing, read only once that tab is opened.
  fetchArchivedMilestones: vi.fn(async () => []),
  rankMilestone: vi.fn(),
  createMilestone: vi.fn(),
}));
vi.mock('../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/milestones')>();
  return { ...actual, ...api };
});

// The page has two subscribers (Priorities and Done); each event reaches every mounted one.
const stream = vi.hoisted(() => ({ subscribers: new Set<(changes: unknown) => void>() }));
const emit = (changes: unknown) => stream.subscribers.forEach((s) => s(changes));
vi.mock('../hooks/useDocChangeStream', async () => {
  const { useEffect, useRef } = await import('react');
  return {
    useDocChangeStream: (_docId: unknown, onEvent: (changes: unknown) => void) => {
      const latest = useRef(onEvent);
      latest.current = onEvent;
      useEffect(() => {
        const subscriber = (changes: unknown) => latest.current(changes);
        stream.subscribers.add(subscriber);
        return () => {
          stream.subscribers.delete(subscriber);
        };
      }, []);
    },
  };
});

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
    <header data-testid="page-header">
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
    doneDateText: '20 Oct 2026',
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
    pausedDays: 0,
    daysEarly: 6,
    targetText: '6 days early',
    targetLine: 'Target 26 Oct 2026 · 6 days early',
    summaryText: "Planned 5 · delivered 4 · 1 won't do · 0 moved",
    exceptionsText: null,
    reopenedText: null,
    timeText: '14 days, 14 active',
    ...overrides,
  };
}

/** A Done row; its done date, target and days early or late agree with each other. */
function doneItem(
  n: number,
  title: string,
  dates: { doneAt: string; targetDate: string | null },
  overrides: Partial<MilestoneDoneSummary> = {},
): MilestoneListItem {
  const done = summary(overrides);
  return item(n, {
    title,
    stage: 'done',
    targetDate: dates.targetDate,
    targetLabel: dates.targetDate ? 'Due 26 Oct' : 'No date',
    statusText: `Done ${done.doneDateText}`,
    doneAt: dates.doneAt,
    done,
  });
}

const priorities = () => [item(1, { title: 'Northwind launch' }), item(2, { title: 'Harbour billing' })];

/** Newest first, as the server orders the Done listing. */
const doneList = () => [
  // Done 26 Oct against a 24 Oct target: 2 days late.
  doneItem(
    7,
    'Quarry search',
    { doneAt: '2026-10-26T09:00:00.000Z', targetDate: '2026-10-24' },
    {
      doneDateText: '26 Oct 2026',
      daysEarly: -2,
      targetText: '2 days late',
      targetLine: 'Target 24 Oct 2026 · 2 days late',
      summaryText: "Planned 3 · delivered 3 · 0 won't do · 1 moved · 1 removed",
      exceptions: 2,
      exceptionsText: '2 exceptions',
      reopenCount: 1,
      reopenedText: 'reopened once',
      timeText: '14 days, 14 active · reopened once',
    },
  ),
  // Done 20 Oct against a 26 Oct target: 6 days early.
  doneItem(5, 'Lantern payouts', { doneAt: '2026-10-20T09:00:00.000Z', targetDate: '2026-10-26' }),
];

let prioritiesReply: () => MilestoneList;
let doneReply: () => MilestoneList;
const doneCalls = () => api.fetchMilestoneList.mock.calls.filter(([stage]) => stage === 'done').length;
const prioritiesCalls = () => api.fetchMilestoneList.mock.calls.filter(([stage]) => stage === undefined).length;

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
  access.canWrite = true;
  prioritiesReply = () => ({ stage: null, items: priorities(), doneCount: 2, archivedCount: 0 });
  doneReply = () => ({ stage: 'done', items: doneList(), doneCount: 2 });
  api.fetchMilestoneList.mockImplementation(async (stage?: string) =>
    stage === 'done' ? doneReply() : prioritiesReply(),
  );
});

// ── the tabs ────────────────────────────────────────────────────────────────

describe('spec-591 t-13: the Priorities and Done tabs', () => {
  it('shows Priorities and "Done · n", n from the Priorities reply, in one request (ac-25)', async () => {
    tagAc(AC(25));
    renderPage();
    expect(await screen.findByRole('tab', { name: 'Done · 2' })).toBeInTheDocument();
    const list = screen.getByRole('tablist');
    // spec-599 t-4: the Archived tab follows Done; its count shows once it is opened.
    expect(within(list).getAllByRole('tab').map((t) => t.textContent)).toEqual(['Priorities', 'Done · 2', 'Archived · 0']);
    expect(tab('Priorities')).toHaveAttribute('aria-selected', 'true');
    expect(tab('Done · 2')).toHaveAttribute('aria-selected', 'false');
    expect(api.fetchMilestoneList).toHaveBeenCalledTimes(1);
    expect(api.fetchMilestoneList).toHaveBeenCalledWith();
  });

  it('keeps the Priorities tab as spec-590 ranked list, with no Done milestone in it (ac-25)', async () => {
    tagAc(AC(25));
    renderPage();
    const panel = await screen.findByRole('tabpanel', { name: 'Priorities' });
    await waitFor(() => expect(within(panel).getAllByTestId('milestone-row')).toHaveLength(2));
    expect(within(panel).queryByText('Quarry search')).not.toBeInTheDocument();
    expect(within(panel).getAllByTestId('milestone-drag-handle')).toHaveLength(2);
  });

  it('fetches the Done list when Done is opened, and lists it newest first as sent, with no drag (ac-25)', async () => {
    tagAc(AC(25));
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('tab', { name: 'Done · 2' }));
    expect(api.fetchMilestoneList).toHaveBeenCalledWith('done');
    const panel = screen.getByRole('tabpanel', { name: 'Done · 2' });
    const rows = await within(panel).findAllByTestId('done-milestone-row');
    expect(rows.map((r) => within(r).getByTestId('done-milestone-title').textContent)).toEqual([
      'Quarry search',
      'Lantern payouts',
    ]);
    expect(within(panel).queryByTestId('milestone-drag-handle')).not.toBeInTheDocument();
    expect(within(panel).queryByTestId('milestone-row-rank')).not.toBeInTheDocument();
    expect(screen.queryByRole('tabpanel', { name: 'Priorities' })).not.toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/milestones?tab=done');
  });

  it('opens on the Done tab from ?tab=done and fetches it straight away (ac-25)', async () => {
    tagAc(AC(25));
    renderPage('/milestones?tab=done');
    expect(await screen.findByRole('tab', { name: 'Done · 2' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findAllByTestId('done-milestone-row')).toHaveLength(2);
    expect(doneCalls()).toBe(1);
  });

  it('shows "No milestones are done yet." when none are (ac-25)', async () => {
    tagAc(AC(25));
    prioritiesReply = () => ({ stage: null, items: priorities(), doneCount: 0, archivedCount: 0 });
    doneReply = () => ({ stage: 'done', items: [], doneCount: 0 });
    renderPage('/milestones?tab=done');
    expect(await screen.findByText('No milestones are done yet.')).toBeInTheDocument();
    expect(tab('Done · 0')).toBeInTheDocument();
    expect(screen.queryByTestId('done-milestone-row')).not.toBeInTheDocument();
  });

  it('offers + New milestone in the header on the Done tab, even with no live milestones (ac-25)', async () => {
    tagAc(AC(25));
    prioritiesReply = () => ({ stage: null, items: [], doneCount: 2, archivedCount: 0 });
    renderPage('/milestones?tab=done');
    await screen.findAllByTestId('done-milestone-row');
    const header = screen.getByTestId('page-header');
    expect(within(header).getByRole('button', { name: '+ New milestone' })).toBeInTheDocument();
  });
});

describe('spec-591 t-13: the Done list stays live while it is open', () => {
  it('refetches on a milestone change, such as a title edit, while Done is open (ac-25)', async () => {
    tagAc(AC(25));
    renderPage('/milestones?tab=done');
    await screen.findAllByTestId('done-milestone-row');
    expect(doneCalls()).toBe(1);

    doneReply = () => ({
      stage: 'done',
      items: [{ ...doneList()[0], title: 'Quarry search, renamed' }, doneList()[1]],
      doneCount: 2,
    });
    await act(async () => emit([{ entity: 'milestone', action: 'updated' }]));
    expect(await screen.findByText('Quarry search, renamed')).toBeInTheDocument();
    expect(doneCalls()).toBe(2);
  });

  it('refetches on a reconnect while Done is open (ac-25)', async () => {
    tagAc(AC(25));
    renderPage('/milestones?tab=done');
    await screen.findAllByTestId('done-milestone-row');
    await act(async () => emit(null));
    await waitFor(() => expect(doneCalls()).toBe(2));
  });

  it('ignores changes that are not milestone changes (ac-25)', async () => {
    tagAc(AC(25));
    renderPage('/milestones?tab=done');
    await screen.findAllByTestId('done-milestone-row');
    await act(async () => emit([{ entity: 'comment', action: 'created' }]));
    expect(doneCalls()).toBe(1);
  });

  it('makes no Done request while Done is closed, and refetches on the next open after a change (ac-25)', async () => {
    tagAc(AC(25));
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('tab', { name: 'Done · 2' });
    await act(async () => emit([{ entity: 'milestone', action: 'done' }]));
    await act(async () => emit(null));
    await waitFor(() => expect(prioritiesCalls()).toBe(3));
    expect(doneCalls()).toBe(0);

    await user.click(tab('Done · 2'));
    await screen.findAllByTestId('done-milestone-row');
    expect(doneCalls()).toBe(1);

    // Closed again with nothing changed: reopening shows what it had, with no new request.
    await user.click(tab('Priorities'));
    await user.click(tab('Done · 2'));
    expect(doneCalls()).toBe(1);

    // Closed, then a milestone change: only marked stale; the next open fetches again.
    await user.click(tab('Priorities'));
    await act(async () => emit([{ entity: 'milestone', action: 'reopened' }]));
    expect(doneCalls()).toBe(1);
    await user.click(tab('Done · 2'));
    await waitFor(() => expect(doneCalls()).toBe(2));
  });
});

describe('spec-591 t-13: the tabs by keyboard', () => {
  it('moves along the tabs with the arrow keys, Home and End; only the selected tab is in the Tab order', async () => {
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

    // spec-599 t-4: the Archived tab is the last one now.
    await user.keyboard('{ArrowRight}');
    expect(tab(/^Archived/)).toHaveFocus();
    await user.keyboard('{ArrowRight}'); // wraps
    expect(tab('Priorities')).toHaveFocus();
    await user.keyboard('{End}');
    expect(tab(/^Archived/)).toHaveFocus();
    await user.keyboard('{Home}');
    expect(tab('Priorities')).toHaveFocus();
    await user.keyboard('{ArrowLeft}'); // wraps
    expect(tab(/^Archived/)).toHaveFocus();
    expect(tab(/^Archived/)).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{ArrowLeft}');
    expect(tab('Done · 2')).toHaveFocus();
  });

  it('ties each tab to its panel, and the panel is focusable', async () => {
    renderPage();
    const prio = await screen.findByRole('tab', { name: 'Priorities' });
    const panel = screen.getByRole('tabpanel', { name: 'Priorities' });
    expect(prio).toHaveAttribute('aria-controls', panel.id);
    expect(panel).toHaveAttribute('aria-labelledby', prio.id);
    expect(panel).toHaveAttribute('tabindex', '0');
  });
});

// ── a Done row ──────────────────────────────────────────────────────────────

describe('spec-591 t-13: a Done row', () => {
  it('shows name, ms-N, done date, the target line, the counts, exceptions and reopens, as sent (ac-6)', async () => {
    tagAc(AC(6));
    tagAc(AC(25));
    renderPage('/milestones?tab=done');
    const [first, second] = await screen.findAllByTestId('done-milestone-row');
    expect(within(first).getByRole('link', { name: 'Quarry search' })).toHaveAttribute('href', '/milestones/ms-7');
    expect(first).toHaveTextContent('ms-7');
    expect(within(first).getByTestId('done-milestone-date')).toHaveTextContent('Done 26 Oct 2026');
    expect(within(first).getByTestId('done-milestone-target')).toHaveTextContent('Target 24 Oct 2026 · 2 days late');
    expect(within(first).getByTestId('done-milestone-summary')).toHaveTextContent(
      "Planned 3 · delivered 3 · 0 won't do · 1 moved · 1 removed",
    );
    expect(within(first).getByTestId('done-milestone-exceptions')).toHaveTextContent('2 exceptions');
    // t-25: the reopens ride the record's time line, as sent.
    expect(within(first).getByTestId('done-milestone-time')).toHaveTextContent('14 days, 14 active · reopened once');

    // No exceptions and no reopens: neither line.
    expect(within(second).getByTestId('done-milestone-date')).toHaveTextContent('Done 20 Oct 2026');
    expect(within(second).getByTestId('done-milestone-target')).toHaveTextContent('Target 26 Oct 2026 · 6 days early');
    expect(within(second).queryByTestId('done-milestone-exceptions')).not.toBeInTheDocument();
    expect(within(second).getByTestId('done-milestone-time')).toHaveTextContent(/^14 days, 14 active$/);
  });

  it('says "No target date" when the record had none, as sent (ac-6)', async () => {
    tagAc(AC(6));
    const undated = doneItem(
      9,
      'Open-ended work',
      { doneAt: '2026-10-20T09:00:00.000Z', targetDate: null },
      { daysEarly: 0, targetText: 'On target', targetLine: 'No target date' },
    );
    doneReply = () => ({ stage: 'done', items: [undated], doneCount: 1 });
    renderPage('/milestones?tab=done');
    const [row] = await screen.findAllByTestId('done-milestone-row');
    expect(within(row).getByTestId('done-milestone-target')).toHaveTextContent('No target date');
  });
});
