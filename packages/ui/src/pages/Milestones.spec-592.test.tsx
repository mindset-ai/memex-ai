// spec-592 t-8 — stage filter chips on the Milestones page's Priorities tab (Design & UX §
// Stage filters; dec-5 point 4).
//
//   ac-2   the priority list can be filtered by stage.
//   ac-24  the chips are All plus each stage of MILESTONE_STAGES except Done, each with its
//          count, filtering the list already loaded without another request; a filtered
//          row keeps its priority number from the full list, the chosen stage survives a
//          reload through the URL (`?stage=`), and paused milestones stay under their stage.
//
// Moves while filtered (drag and the ⋯ menu) are relative to the VISIBLE neighbour: the
// list is handed the filtered rows, so rankMoves names the row the person sees above or
// below, and the optimistic order is placed over the whole list.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { MILESTONE_STAGES, type MilestoneList, type MilestoneListItem, type MilestonePerson } from '../api/milestones';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-592/acs/ac-${n}`;

// ── mocks (as the spec-591 page suite) ──────────────────────────────────────

const api = vi.hoisted(() => ({
  fetchMilestoneList: vi.fn(),
  rankMilestone: vi.fn(),
  createMilestone: vi.fn(),
}));
vi.mock('../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/milestones')>();
  return { ...actual, ...api };
});

vi.mock('../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => {} }));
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

function item(n: number, title: string, stage: MilestoneListItem['stage'], overrides: Partial<MilestoneListItem> = {}) {
  const row: MilestoneListItem = {
    id: `id-${n}`,
    handle: `ms-${n}`,
    title,
    position: n,
    rankKey: `a${n}`,
    stage,
    targetDate: null,
    targetLabel: 'No date',
    startedAt: stage === 'plan' ? null : '2026-10-10T09:00:00.000Z',
    owner: person(`u-${n}`, `Owner ${n}`),
    assignees: [],
    tag: { id: `tag-${n}`, scope: 'milestone', value: `m${n}` },
    specCounts: { draft: 0, specify: 0, build: 0, verify: 0, done: 0, total: 0 },
    specsDone: { done: 0, total: 0, doneEarlier: 0 },
    statusText: 'No Specs yet',
    doneAt: null,
    done: null,
    paused: null,
    unpausedSpecs: [],
    pendingReasonCount: 0,
  };
  return { ...row, ...overrides };
}

const PAUSE = {
  at: '2026-10-14T09:30:00.000Z',
  byName: 'Mira Holt',
  reason: 'Waiting on the design review',
  text: 'Paused 14 Oct by Mira Holt: Waiting on the design review',
  specs: [],
};

/** Priority order, mixed stages: Plan 3 · In progress 2 (one paused) · Sign off 0. */
const priorities = () => [
  item(1, 'Northwind launch', 'in_progress'),
  item(2, 'Harbour billing', 'plan'),
  item(3, 'Quarry search', 'plan'),
  item(4, 'Lantern payouts', 'in_progress', { paused: PAUSE }),
  item(5, 'Juniper export', 'plan'),
];

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.search}</div>;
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
      </Routes>
    </MemoryRouter>,
  );
}

const chips = () => within(screen.getByTestId('milestones-stage-chips')).getAllByRole('button');
const chip = (name: RegExp) => within(screen.getByTestId('milestones-stage-chips')).getByRole('button', { name });
const rows = () => screen.getAllByTestId('milestone-row');
const rowTitles = () => rows().map((r) => within(r).getByTestId('milestone-row-title').textContent);
const rowRanks = () => rows().map((r) => within(r).getByTestId('milestone-row-rank').textContent);
const label = (key: string) => MILESTONE_STAGES.find((s) => s.key === key)!.label;

beforeEach(() => {
  vi.clearAllMocks();
  access.canWrite = true;
  // Every test owns its rank reply: a write that never settles, so the optimistic order stays on screen (std-37).
  api.rankMilestone.mockReturnValue(new Promise(() => {}));
  api.fetchMilestoneList.mockImplementation(
    async (): Promise<MilestoneList> => ({ stage: null, items: priorities(), doneCount: 0, archivedCount: 0 }),
  );
});

describe('spec-592 t-8: the stage chips', () => {
  it('shows All plus every stage but Done, labelled from MILESTONE_STAGES, each with its count (ac-24, ac-2)', async () => {
    tagAc(AC(24));
    tagAc(AC(2));
    renderPage();
    await screen.findAllByTestId('milestone-row');
    const expected = [
      'All 5',
      ...MILESTONE_STAGES.filter((s) => s.key !== 'done').map(
        (s) => `${s.label} ${{ plan: 3, in_progress: 2, sign_off: 0 }[s.key as 'plan' | 'in_progress' | 'sign_off']}`,
      ),
    ];
    expect(chips().map((c) => c.textContent?.replace(/\s+/g, ' ').trim())).toEqual(expected);
    expect(chips().map((c) => c.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false', 'false']);
    // Done keeps its own tab; there is no Paused chip (dec-5 point 4).
    expect(screen.queryByRole('button', { name: /^Done/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Paused/ })).not.toBeInTheDocument();
  });

  it('filters the loaded list without another request, rows keeping their numbers (ac-24, ac-2)', async () => {
    tagAc(AC(24));
    tagAc(AC(2));
    const user = userEvent.setup();
    renderPage();
    await screen.findAllByTestId('milestone-row');

    await user.click(chip(new RegExp(`^${label('plan')}`)));
    expect(rowTitles()).toEqual(['Harbour billing', 'Quarry search', 'Juniper export']);
    expect(rowRanks()).toEqual(['2', '3', '5']);
    expect(chip(new RegExp(`^${label('plan')}`))).toHaveAttribute('aria-pressed', 'true');
    expect(chip(/^All/)).toHaveAttribute('aria-pressed', 'false');

    await user.click(chip(/^All/));
    expect(rowRanks()).toEqual(['1', '2', '3', '4', '5']);
    expect(api.fetchMilestoneList).toHaveBeenCalledTimes(1);
    expect(api.fetchMilestoneList).toHaveBeenCalledWith();
  });

  it('keeps a paused milestone under its stage, with its Paused pill (ac-24)', async () => {
    tagAc(AC(24));
    const user = userEvent.setup();
    renderPage();
    await screen.findAllByTestId('milestone-row');
    await user.click(chip(new RegExp(`^${label('in_progress')}`)));
    expect(rowTitles()).toEqual(['Northwind launch', 'Lantern payouts']);
    expect(rowRanks()).toEqual(['1', '4']);
    expect(within(rows()[1]!).getByTestId('milestone-row-paused')).toHaveTextContent('Paused');
  });

  it('says so when a stage has no milestones (ac-24)', async () => {
    tagAc(AC(24));
    const user = userEvent.setup();
    renderPage();
    await screen.findAllByTestId('milestone-row');
    await user.click(chip(new RegExp(`^${label('sign_off')}`)));
    expect(screen.queryAllByTestId('milestone-row')).toHaveLength(0);
    expect(screen.getByTestId('milestones-stage-empty')).toHaveTextContent(`No milestones in ${label('sign_off')}.`);
  });
});

describe('spec-592 t-8: the chosen stage lives in the URL', () => {
  it('writes ?stage= beside ?tab=, and All removes it (ac-24)', async () => {
    tagAc(AC(24));
    const user = userEvent.setup();
    renderPage();
    await screen.findAllByTestId('milestone-row');
    await user.click(chip(new RegExp(`^${label('in_progress')}`)));
    expect(screen.getByTestId('location')).toHaveTextContent('?stage=in_progress');
    await user.click(screen.getByRole('tab', { name: /^Done/ }));
    expect(new URLSearchParams(screen.getByTestId('location').textContent ?? '').get('stage')).toBe('in_progress');
    await user.click(screen.getByRole('tab', { name: 'Priorities' }));
    await user.click(chip(/^All/));
    expect(screen.getByTestId('location').textContent).toBe('');
  });

  it('opens on the stage in the URL, as a reload or back does (ac-24, ac-2)', async () => {
    tagAc(AC(24));
    tagAc(AC(2));
    renderPage('/milestones?stage=plan');
    await waitFor(() => expect(rowTitles()).toEqual(['Harbour billing', 'Quarry search', 'Juniper export']));
    expect(chip(new RegExp(`^${label('plan')}`))).toHaveAttribute('aria-pressed', 'true');
  });

  it('reads an unknown or Done stage in the URL as All (ac-24)', async () => {
    tagAc(AC(24));
    renderPage('/milestones?stage=done');
    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(chip(/^All/)).toHaveAttribute('aria-pressed', 'true');
  });
});

// ── moves while filtered: relative to the visible neighbour ─────────────────

function dataTransfer() {
  const store = new Map<string, string>();
  return {
    effectAllowed: 'all',
    dropEffect: 'none',
    setData: (k: string, v: string) => store.set(k, v),
    getData: (k: string) => store.get(k) ?? '',
  };
}

/** Drag visible row `from` onto the upper or lower half of visible row `on` (jsdom: clientY sign picks the half). */
function dragOnto(from: number, on: number, half: 'upper' | 'lower') {
  const dt = dataTransfer();
  fireEvent.dragStart(rows()[from]!, { dataTransfer: dt });
  for (const type of ['dragOver', 'drop'] as const) {
    const target = rows()[on]!;
    const ev = createEvent[type](target, { dataTransfer: dt });
    Object.defineProperty(ev, 'clientY', { value: half === 'upper' ? -1 : 1 });
    fireEvent(target, ev);
  }
}

describe('spec-592 t-8: re-ranking while filtered', () => {
  it('a drag ranks against the visible neighbour, and the optimistic order keeps whole-list numbers (ac-24)', async () => {
    tagAc(AC(24));
    renderPage('/milestones?stage=plan');
    await waitFor(() => expect(rows()).toHaveLength(3));

    // Juniper export (#5) onto the upper half of Quarry search (#3): the gap below Harbour
    // billing, so after the visible row above it (the board's rule), never a hidden one.
    dragOnto(2, 1, 'upper');
    expect(api.rankMilestone).toHaveBeenCalledWith('ms-5', { after: 'ms-2' });
    expect(rowTitles()).toEqual(['Harbour billing', 'Juniper export', 'Quarry search']);
    expect(rowRanks()).toEqual(['2', '3', '4']);
  });

  it('a drag past hidden rows ranks after the visible row it was dropped below (ac-24)', async () => {
    tagAc(AC(24));
    renderPage('/milestones?stage=in_progress');
    await waitFor(() => expect(rows()).toHaveLength(2));

    // Northwind launch (#1) onto the lower half of Lantern payouts (#4); #2 and #3 are hidden Plan rows.
    dragOnto(0, 1, 'lower');
    expect(api.rankMilestone).toHaveBeenCalledWith('ms-1', { after: 'ms-4' });
    expect(rowTitles()).toEqual(['Lantern payouts', 'Northwind launch']);
    expect(rowRanks()).toEqual(['3', '4']);
  });

  it('the ⋯ menu moves up past the visible row above, skipping hidden ones (ac-24)', async () => {
    tagAc(AC(24));
    const user = userEvent.setup();
    renderPage('/milestones?stage=in_progress');
    await waitFor(() => expect(rows()).toHaveLength(2));

    await user.click(within(rows()[1]!).getByRole('button', { name: 'Actions for Lantern payouts' }));
    await user.click(screen.getByRole('menuitem', { name: 'Move up' }));
    expect(api.rankMilestone).toHaveBeenCalledWith('ms-4', { before: 'ms-1' });
    expect(rowTitles()).toEqual(['Lantern payouts', 'Northwind launch']);
    expect(rowRanks()).toEqual(['1', '2']);
  });

  it('Move to top ranks before the first visible row, not the top of the whole list (ac-24)', async () => {
    tagAc(AC(24));
    const user = userEvent.setup();
    renderPage('/milestones?stage=plan');
    await waitFor(() => expect(rows()).toHaveLength(3));

    // Juniper export (#5), the last Plan row; In progress #1 sits above every Plan row, hidden.
    await user.click(within(rows()[2]!).getByRole('button', { name: 'Actions for Juniper export' }));
    await user.click(screen.getByRole('menuitem', { name: 'Move to top' }));
    expect(api.rankMilestone).toHaveBeenCalledWith('ms-5', { before: 'ms-2' });
    expect(rowTitles()).toEqual(['Juniper export', 'Harbour billing', 'Quarry search']);
    expect(rowRanks()).toEqual(['2', '3', '4']);
  });

  it('Move to top with no stage chosen still ranks top (ac-24)', async () => {
    tagAc(AC(24));
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => expect(rows()).toHaveLength(5));
    await user.click(within(rows()[4]!).getByRole('button', { name: 'Actions for Juniper export' }));
    await user.click(screen.getByRole('menuitem', { name: 'Move to top' }));
    expect(api.rankMilestone).toHaveBeenCalledWith('ms-5', { top: true });
    expect(rowRanks()).toEqual(['1', '2', '3', '4', '5']);
    expect(rowTitles()[0]).toBe('Juniper export');
  });

  it('the first visible row offers no move up, though rows above it are hidden (ac-24)', async () => {
    tagAc(AC(24));
    const user = userEvent.setup();
    renderPage('/milestones?stage=plan');
    await waitFor(() => expect(rows()).toHaveLength(3));
    await user.click(within(rows()[0]!).getByRole('button', { name: 'Actions for Harbour billing' }));
    // spec-592 t-9: Pause milestone follows the move items; spec-599 t-4: Archive comes last.
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Move down', 'Pause milestone', 'Archive']);
    await user.click(screen.getByRole('menuitem', { name: 'Move down' }));
    expect(api.rankMilestone).toHaveBeenCalledWith('ms-2', { after: 'ms-3' });
  });
});
