// spec-590 t-15 — the Milestones page: one ranked list, re-ranked by drag or by each
// row's ⋯ menu, live over the change stream, and the switched-off page when Milestones
// is off (Design & UX § Milestones page).
//
//   ac-7   the list in priority order; a drag re-ranks; only the milestone moves.
//   ac-45  every row's ⋯ menu re-ranks with the keyboard alone, making the drag's write.
//   ac-19  the status text is the server's, shown unchanged, never worked out here.
//   ac-28  the page loads with ONE list request; nothing is fetched per row.
//   ac-2   + New milestone opens the dialog; a created milestone opens its own page.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { MILESTONES_DISABLED_MESSAGE } from '@memex/shared';
import type { MilestoneListItem, MilestonePerson } from '../api/milestones';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

// ── mocks ───────────────────────────────────────────────────────────────────

// The Priorities items each listing returns, stubbed per test (see fetchMilestoneList below).
const listItems = vi.hoisted(() => vi.fn());
const api = vi.hoisted(() => ({
  fetchMilestone: vi.fn(),
  rankMilestone: vi.fn(),
  createMilestone: vi.fn(),
}));
vi.mock('../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/milestones')>();
  // spec-591 t-13: the page reads Priorities through fetchMilestoneList() (its reply also
  // counts the Done milestones). These tests stub the items through `listItems`, so each
  // listing is still one counted call.
  return {
    ...actual,
    ...api,
    fetchMilestoneList: async () => ({ stage: null, items: await listItems(), doneCount: 0, archivedCount: 0 }),
  };
});

// spec-591 t-13: the page has two subscribers (the Priorities list and the Done tab), so
// `stream.onEvent` hands each event to every mounted one, as the shared stream does.
const stream = vi.hoisted(() => ({
  onEvent: null as null | ((changes: unknown) => void),
  docIds: [] as unknown[],
  subscribers: new Set<(changes: unknown) => void>(),
}));
vi.mock('../hooks/useDocChangeStream', async () => {
  const { useEffect, useRef } = await import('react');
  return {
    useDocChangeStream: (docId: unknown, onEvent: (changes: unknown) => void) => {
      stream.docIds.push(docId);
      stream.onEvent = (changes) => stream.subscribers.forEach((s) => s(changes));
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

const track = vi.hoisted(() => vi.fn());
vi.mock('../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));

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
vi.mock('../api/org', () => ({
  listTeamMembersApi: vi.fn().mockResolvedValue([
    { userId: 'u-ada', email: 'ada@example.test', name: 'Ada Quill', role: 'member', joinedAt: '2026-01-01' },
  ]),
}));
vi.mock('../api/docs', () => ({
  fetchMemexTags: vi.fn().mockResolvedValue([]),
  // spec-603 t-9: the New milestone dialog reads the catalogue with its bindings.
  fetchMemexTagsWithCounts: vi.fn().mockResolvedValue([]),
}));

import { Milestones } from './Milestones';
import { MilestonesDisabledError } from '../api/milestones';
import { ApiError } from '../api/errors';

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
    stage: 'plan',
    targetDate: null,
    targetLabel: 'No date',
    startedAt: null,
    owner: person(`u-${n}`, `Owner ${n}`),
    assignees: [],
    tag: { id: `tag-${n}`, scope: 'milestone', value: `m${n}` },
    specCounts: { draft: 0, specify: 0, build: 0, verify: 0, done: 0, total: 0 },
    specsDone: { done: 0, total: 0, doneEarlier: 0 },
    statusText: 'No Specs yet',
    // spec-591: not Done, so no completion and no Done tab summary.
    doneAt: null,
    done: null,
    ...overrides,
  };
}

const three = () => [
  item(1, { title: 'Northwind launch' }),
  item(2, { title: 'Harbour billing' }),
  item(3, { title: 'Quarry search' }),
];

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/milestones']}>
      <Routes>
        <Route path="/milestones" element={<Milestones />} />
        <Route path="/milestones/:handle" element={<div data-testid="milestone-page-stub" />} />
      </Routes>
    </MemoryRouter>,
  );
}

const rows = () => screen.getAllByTestId('milestone-row');
const rowTitles = () => rows().map((r) => within(r).getByTestId('milestone-row-title').textContent);

beforeEach(() => {
  vi.clearAllMocks();
  stream.onEvent = null;
  stream.docIds = [];
  access.canWrite = true;
});
afterEach(() => {
  vi.useRealTimers();
});

// ── the list ────────────────────────────────────────────────────────────────

describe('spec-590 t-15: the Milestones list', () => {
  it('shows the empty state with + New milestone when there are no milestones', async () => {
    tagAc(AC(7));
    listItems.mockResolvedValueOnce([]);
    renderPage();
    expect(await screen.findByText('No milestones yet')).toBeInTheDocument();
    expect(screen.getByTestId('milestones-empty')).toHaveTextContent(/milestone/i);
    expect(screen.getByRole('button', { name: '+ New milestone' })).toBeInTheDocument();
    expect(screen.queryByTestId('milestone-row')).not.toBeInTheDocument();
  });

  it('lists the milestones in rank order, numbered from 1, in one labelled list', async () => {
    tagAc(AC(7));
    listItems.mockResolvedValueOnce(three());
    renderPage();
    const list = await screen.findByRole('list', { name: 'Milestones in priority order' });
    expect(within(list).getAllByTestId('milestone-row')).toHaveLength(3);
    expect(rowTitles()).toEqual(['Northwind launch', 'Harbour billing', 'Quarry search']);
    expect(rows().map((r) => within(r).getByTestId('milestone-row-rank').textContent)).toEqual(['1', '2', '3']);
  });

  it('shows every column: handle, name, avatars, stage, Specs bar with n/N done, target and status', async () => {
    tagAc(AC(7));
    tagAc(AC(2));
    listItems.mockResolvedValueOnce([
      item(4, {
        title: 'Northwind launch',
        position: 1,
        stage: 'in_progress',
        targetDate: '2026-10-30',
        targetLabel: 'Due 30 Oct',
        owner: person('u-o', 'Mira Holt'),
        assignees: [person('u-a', 'Tobin Vale'), person('u-b', 'Ines Okafor')],
        specCounts: { draft: 1, specify: 0, build: 2, verify: 1, done: 2, total: 6 },
        specsDone: { done: 2, total: 6, doneEarlier: 0 },
        statusText: '9 days to target',
      }),
    ]);
    renderPage();
    const row = (await screen.findAllByTestId('milestone-row'))[0]!;
    expect(within(row).getByTestId('milestone-row-rank')).toHaveTextContent('1');
    expect(within(row).getByRole('link', { name: /Northwind launch/ })).toHaveAttribute('href', '/milestones/ms-4');
    expect(within(row).getByText('ms-4')).toBeInTheDocument();
    expect(within(row).getByRole('img', { name: 'Mira Holt' })).toBeInTheDocument();
    expect(within(row).getByRole('img', { name: 'Tobin Vale' })).toBeInTheDocument();
    expect(within(row).getByRole('img', { name: 'Ines Okafor' })).toBeInTheDocument();
    expect(within(row).getByTestId('milestone-row-stage')).toHaveTextContent('In progress');
    expect(within(row).getByTestId('milestone-row-specs')).toHaveTextContent('2/6 done');
    expect(within(row).getByRole('img', { name: /1 draft.*2 build.*1 verify.*2 done/ })).toBeInTheDocument();
    expect(within(row).getByTestId('milestone-row-target')).toHaveTextContent('Due 30 Oct');
    expect(within(row).getByTestId('milestone-row-status')).toHaveTextContent('9 days to target');
    // The handle is pointer-only: hidden from assistive technology, whose path is the ⋯ menu.
    expect(within(row).getByTestId('milestone-drag-handle')).toHaveAttribute('aria-hidden', 'true');
  });

  it('a Plan milestone reads Plan, and No date when it has no target', async () => {
    tagAc(AC(7));
    listItems.mockResolvedValueOnce([item(1, { statusText: 'Needs a target date' })]);
    renderPage();
    const row = (await screen.findAllByTestId('milestone-row'))[0]!;
    expect(within(row).getByTestId('milestone-row-stage')).toHaveTextContent('Plan');
    expect(within(row).getByTestId('milestone-row-target')).toHaveTextContent('No date');
    expect(within(row).getByTestId('milestone-row-status')).toHaveTextContent('Needs a target date');
  });

  it("shows the server's status text unchanged, never a count worked out from the target (ac-19)", async () => {
    tagAc(AC(19));
    // The target is long past, so a client-side computation would say "Overdue by …";
    // the server's words are what must show, verbatim.
    const statusText = 'Due today';
    listItems.mockResolvedValueOnce([
      item(1, { stage: 'in_progress', targetDate: '2001-02-03', targetLabel: 'Due 3 Feb', statusText }),
      item(2, { stage: 'in_progress', targetDate: '2001-02-03', targetLabel: 'Due 3 Feb', statusText: 'Overdue by 4 days' }),
    ]);
    renderPage();
    const [first, second] = await screen.findAllByTestId('milestone-row');
    expect(within(first!).getByTestId('milestone-row-status').textContent).toBe(statusText);
    expect(within(second!).getByTestId('milestone-row-status').textContent).toBe('Overdue by 4 days');
    expect(within(first!).getByTestId('milestone-row-target').textContent).toBe('Due 3 Feb');
  });

  it('loads with one list request and never fetches a milestone per row (ac-28)', async () => {
    tagAc(AC(28));
    listItems.mockResolvedValueOnce(three());
    renderPage();
    await screen.findAllByTestId('milestone-row');
    expect(listItems).toHaveBeenCalledTimes(1);
    expect(api.fetchMilestone).not.toHaveBeenCalled();
  });

  it('shows the switched-off page when the list call says Milestones is off', async () => {
    tagAc(AC(7));
    listItems.mockRejectedValueOnce(new MilestonesDisabledError(MILESTONES_DISABLED_MESSAGE));
    renderPage();
    expect(await screen.findByTestId('milestones-switched-off')).toHaveTextContent(MILESTONES_DISABLED_MESSAGE);
    expect(screen.queryByTestId('milestones-list')).not.toBeInTheDocument();
  });

  it('a read-only visitor sees the list without drag, ⋯ menus or + New milestone', async () => {
    tagAc(AC(7));
    access.canWrite = false;
    listItems.mockResolvedValueOnce(three());
    renderPage();
    await screen.findAllByTestId('milestone-row');
    expect(rows()[0]).not.toHaveAttribute('draggable', 'true');
    expect(screen.queryByRole('button', { name: /Actions for/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '+ New milestone' })).not.toBeInTheDocument();
  });
});

// ── re-rank: the ⋯ menu, keyboard only (ac-45) ──────────────────────────────

async function focusMenuOf(user: ReturnType<typeof userEvent.setup>, title: string) {
  // Tab through the page until the row's ⋯ button has focus: no pointer anywhere.
  const name = `Actions for ${title}`;
  for (let i = 0; i < 40; i += 1) {
    await user.tab();
    if ((document.activeElement as HTMLElement | null)?.getAttribute('aria-label') === name) return;
  }
  throw new Error(`never reached ${name} by Tab`);
}
describe('spec-590 t-15: re-rank from the ⋯ menu, keyboard only', () => {

  it('Move up calls rank before the row above, then shows the note and announces the move', async () => {
    tagAc(AC(45));
    tagAc(AC(7));
    const user = userEvent.setup();
    listItems.mockResolvedValue(three());
    api.rankMilestone.mockResolvedValueOnce({ id: 'id-2', handle: 'ms-2', rankKey: 'a0', from: 2, to: 1 });
    renderPage();
    await screen.findAllByTestId('milestone-row');

    await focusMenuOf(user, 'Harbour billing');
    await user.keyboard('{Enter}{ArrowDown}{Enter}'); // Move to top → Move up

    expect(api.rankMilestone).toHaveBeenCalledWith('ms-2', { before: 'ms-1' });
    expect(await screen.findByTestId('milestones-rerank-note')).toHaveTextContent(
      'Only ms-2 moved. Its Specs keep their places on the boards.',
    );
    expect(screen.getByTestId('milestones-announcer')).toHaveTextContent('ms-2 moved to position 1');
    expect(screen.getByTestId('milestones-announcer')).toHaveAttribute('aria-live', 'polite');
    expect(track).toHaveBeenCalledWith('milestones.rerank_drag');
  });

  it('Move to top calls rank top, and Move down calls rank after the row below', async () => {
    tagAc(AC(45));
    const user = userEvent.setup();
    listItems.mockResolvedValue(three());
    api.rankMilestone.mockResolvedValue({ id: 'id-3', handle: 'ms-3', rankKey: 'a0', from: 3, to: 1 });
    renderPage();
    await screen.findAllByTestId('milestone-row');

    await focusMenuOf(user, 'Quarry search');
    await user.keyboard('{Enter}{Enter}');
    expect(api.rankMilestone).toHaveBeenLastCalledWith('ms-3', { top: true });

    await waitFor(() => expect(listItems).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(rowTitles()[0]).toBe('Northwind launch')); // the server's order again
    await focusMenuOf(user, 'Northwind launch');
    await user.keyboard('{Enter}');
    // spec-592 t-9: Pause milestone follows the move items; spec-599 t-4: Archive comes last.
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Move down', 'Pause milestone', 'Archive']);
    await user.keyboard('{Enter}');
    expect(api.rankMilestone).toHaveBeenLastCalledWith('ms-1', { after: 'ms-2' });
  });

  it('moves the row at once, then reloads the list from the server', async () => {
    tagAc(AC(7));
    const user = userEvent.setup();
    let resolveRank!: (v: unknown) => void;
    listItems.mockResolvedValueOnce(three());
    api.rankMilestone.mockReturnValueOnce(new Promise((r) => (resolveRank = r)));
    renderPage();
    await screen.findAllByTestId('milestone-row');

    await focusMenuOf(user, 'Quarry search');
    await user.keyboard('{Enter}{Enter}');
    expect(rowTitles()).toEqual(['Quarry search', 'Northwind launch', 'Harbour billing']);
    expect(rows().map((r) => within(r).getByTestId('milestone-row-rank').textContent)).toEqual(['1', '2', '3']);

    listItems.mockResolvedValueOnce([
      item(3, { title: 'Quarry search', position: 1 }),
      item(1, { title: 'Northwind launch', position: 2 }),
      item(2, { title: 'Harbour billing', position: 3 }),
    ]);
    await act(async () => resolveRank({ id: 'id-3', handle: 'ms-3', rankKey: 'a0', from: 3, to: 1 }));
    await waitFor(() => expect(listItems).toHaveBeenCalledTimes(2));
  });

  it('a refused move puts the row back and shows the server message', async () => {
    tagAc(AC(7));
    const user = userEvent.setup();
    listItems.mockResolvedValue(three());
    api.rankMilestone.mockRejectedValueOnce(new ApiError(400, 'ms-1 is archived and cannot be ranked against'));
    renderPage();
    await screen.findAllByTestId('milestone-row');

    await focusMenuOf(user, 'Harbour billing');
    await user.keyboard('{Enter}{ArrowDown}{Enter}');

    expect(await screen.findByRole('alert')).toHaveTextContent('ms-1 is archived and cannot be ranked against');
    expect(rowTitles()).toEqual(['Northwind launch', 'Harbour billing', 'Quarry search']);
    expect(screen.queryByTestId('milestones-rerank-note')).not.toBeInTheDocument();
  });
});

// ── re-rank: drag (ac-7) ────────────────────────────────────────────────────

function dataTransfer() {
  const store = new Map<string, string>();
  return {
    effectAllowed: 'all',
    dropEffect: 'none',
    setData: (k: string, v: string) => store.set(k, v),
    getData: (k: string) => store.get(k) ?? '',
  };
}

/** Drag row `from`, then drop it on the upper or lower half of row `on` (the board's helper, spec-455). */
function dragOnto(
  from: number,
  on: number,
  half: 'upper' | 'lower',
  steps: ReadonlyArray<'dragOver' | 'drop'> = ['dragOver', 'drop'],
) {
  const dt = dataTransfer();
  fireEvent.dragStart(rows()[from]!, { dataTransfer: dt });
  // jsdom drag events carry no pointer position and every rect is zeros, so a negative
  // clientY is a row's upper half and a positive one its lower half.
  for (const type of steps) {
    const target = rows()[on]!;
    const ev = createEvent[type](target, { dataTransfer: dt });
    Object.defineProperty(ev, 'clientY', { value: half === 'upper' ? -1 : 1 });
    fireEvent(target, ev);
  }
}

describe('spec-590 t-15: re-rank by drag', () => {
  it('dropping a row on the upper half of the first row ranks it before that row', async () => {
    tagAc(AC(7));
    listItems.mockResolvedValue(three());
    api.rankMilestone.mockResolvedValueOnce({ id: 'id-3', handle: 'ms-3', rankKey: 'a0', from: 3, to: 1 });
    renderPage();
    await screen.findAllByTestId('milestone-row');

    dragOnto(2, 0, 'upper');

    expect(api.rankMilestone).toHaveBeenCalledWith('ms-3', { before: 'ms-1' });
    expect(track).toHaveBeenCalledWith('milestones.rerank_drag');
    expect(await screen.findByTestId('milestones-rerank-note')).toHaveTextContent(
      'Only ms-3 moved. Its Specs keep their places on the boards.',
    );
  });

  it('dropping on the lower half of a row ranks it after that row', async () => {
    tagAc(AC(7));
    listItems.mockResolvedValue(three());
    api.rankMilestone.mockResolvedValueOnce({ id: 'id-1', handle: 'ms-1', rankKey: 'a9', from: 1, to: 2 });
    renderPage();
    await screen.findAllByTestId('milestone-row');

    dragOnto(0, 1, 'lower');
    expect(api.rankMilestone).toHaveBeenCalledWith('ms-1', { after: 'ms-2' });
  });

  it('a drop where the row already sits writes nothing and tracks nothing', async () => {
    tagAc(AC(7));
    listItems.mockResolvedValue(three());
    renderPage();
    await screen.findAllByTestId('milestone-row');

    dragOnto(1, 0, 'lower'); // the gap just above itself
    expect(api.rankMilestone).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
  });
});

// ── live ────────────────────────────────────────────────────────────────────

describe('spec-590 t-15: live over the change stream', () => {
  it("subscribes to the Memex's stream and refetches the one list on a milestone event", async () => {
    tagAc(AC(28));
    listItems.mockResolvedValue(three());
    renderPage();
    await screen.findAllByTestId('milestone-row');
    expect(stream.docIds.every((d) => d === null)).toBe(true);

    await act(async () => stream.onEvent?.([{ entity: 'comment', action: 'created' }]));
    expect(listItems).toHaveBeenCalledTimes(1);

    await act(async () => stream.onEvent?.([{ entity: 'milestone', action: 'created' }]));
    await waitFor(() => expect(listItems).toHaveBeenCalledTimes(2));

    await act(async () => stream.onEvent?.(null)); // a reconnect: refetch everything
    await waitFor(() => expect(listItems).toHaveBeenCalledTimes(3));
    expect(api.fetchMilestone).not.toHaveBeenCalled();
  });
});

// ── New milestone ───────────────────────────────────────────────────────────

describe('spec-590 t-15: + New milestone', () => {
  it('opens the dialog, and a created milestone opens its own page', async () => {
    tagAc(AC(2));
    const user = userEvent.setup();
    listItems.mockResolvedValue([]);
    api.createMilestone.mockResolvedValueOnce({
      id: 'id-9',
      memexId: 'mx',
      handle: 'ms-9',
      title: 'Lantern rollout',
      tag: { id: 'tag-9', scope: 'milestone', value: 'lantern' },
      rankKey: 'a9',
      joinedSpecHandles: [],
    });
    renderPage();
    await user.click(await screen.findByRole('button', { name: '+ New milestone' }));
    const dialog = await screen.findByRole('dialog', { name: 'New milestone' });
    await user.type(within(dialog).getByLabelText('Name'), 'Lantern rollout');
    // t-28: the tag defaults to a slug of the Name, shown as its pill.
    await waitFor(() => expect(dialog.querySelector('form')).toHaveAttribute('aria-busy', 'false'));
    expect(within(dialog).getByTestId('new-milestone-tag-field')).toHaveTextContent('· will be created');
    await user.click(within(dialog).getByRole('button', { name: 'Create milestone' }));

    expect(await screen.findByTestId('milestone-page-stub')).toBeInTheDocument();
    expect(api.createMilestone).toHaveBeenCalledWith({
      title: 'Lantern rollout',
      ownerUserId: 'u-ada',
      tag: { kind: 'new', value: 'lantern-rollout' },
    });
  });
});

describe('spec-590 t-28: the page aligns with the prototype', () => {
  it('+ New milestone uses the default md size, and the page aligns left with a max width', async () => {
    tagAc(AC(7));
    listItems.mockResolvedValueOnce(three());
    renderPage();
    await screen.findAllByTestId('milestone-row');
    const button = screen.getByTestId('new-milestone-button');
    expect(button).toHaveClass('text-sm');
    expect(button).not.toHaveClass('text-xs');
    const page = screen.getByTestId('milestones-page');
    expect(page).toHaveClass('max-w-6xl');
    expect(page).not.toHaveClass('mx-auto');
  });

  it('each milestone is its own card under one column header, with the drop line in the gap between cards', async () => {
    tagAc(AC(7));
    listItems.mockResolvedValue(three());
    renderPage();
    await screen.findAllByTestId('milestone-row');
    for (const r of rows()) expect(r).toHaveClass('rounded-lg', 'border');
    expect(screen.getByTestId('milestones-list')).toHaveClass('space-y-1.5');
    expect(screen.getByTestId('milestones-list-header')).toHaveTextContent(/#.*Milestone.*Stage.*Specs.*Target.*Status/);
    dragOnto(2, 0, 'lower', ['dragOver']); // the gap between the first two cards
    // Shown on the top edge of the lower card, lifted into the gap above it.
    const line = within(rows()[1]!).getByTestId('milestone-drop-indicator');
    expect(line).toHaveClass('-top-1');
  });

  it('a drop in the gap between two cards, on the list itself, re-ranks where the line was drawn', async () => {
    tagAc(AC(7));
    listItems.mockResolvedValue(three());
    api.rankMilestone.mockResolvedValueOnce({ id: 'id-3', handle: 'ms-3', rankKey: 'a1', from: 3, to: 2 });
    renderPage();
    await screen.findAllByTestId('milestone-row');
    const dt = dataTransfer();
    fireEvent.dragStart(rows()[2]!, { dataTransfer: dt });
    const overRow = createEvent.dragOver(rows()[0]!, { dataTransfer: dt });
    Object.defineProperty(overRow, 'clientY', { value: 1 }); // the lower half of the first card
    fireEvent(rows()[0]!, overRow);
    const list = screen.getByTestId('milestones-list');
    // The pointer leaves the card for the gap: the events now land on the <ol> itself.
    const overGap = createEvent.dragOver(list, { dataTransfer: dt });
    fireEvent(list, overGap);
    expect(overGap.defaultPrevented).toBe(true);
    fireEvent(list, createEvent.drop(list, { dataTransfer: dt }));
    expect(api.rankMilestone).toHaveBeenCalledWith('ms-3', { after: 'ms-1' });
    expect(api.rankMilestone).toHaveBeenCalledTimes(1);
  });

  it('a drop on a card is made once, not again by the list around it', async () => {
    tagAc(AC(7));
    listItems.mockResolvedValue(three());
    api.rankMilestone.mockResolvedValueOnce({ id: 'id-3', handle: 'ms-3', rankKey: 'a0', from: 3, to: 1 });
    renderPage();
    await screen.findAllByTestId('milestone-row');
    dragOnto(2, 0, 'upper');
    expect(api.rankMilestone).toHaveBeenCalledTimes(1);
  });
});

// ── review follow-ups ───────────────────────────────────────────────────────

const ranked = (handle: string, from: number, to: number) => ({ id: `id-${handle}`, handle, rankKey: 'k', from, to });
const deferred = () => {
  let resolve!: (v: unknown) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};
/** A real browser drops focus to <body> when React re-inserts the moved row; jsdom does not, so drop it here. */
const dropFocus = () => act(() => (document.activeElement as HTMLElement | null)?.blur());
const menuButton = (title: string) => screen.getByRole('button', { name: `Actions for ${title}` });

describe('spec-590 t-15 review: focus follows the moved row (ac-45)', () => {
  it("after Move down, focus is back on the moved row's ⋯ button when the list re-renders", async () => {
    tagAc(AC(45));
    const user = userEvent.setup();
    const rank = deferred();
    listItems.mockResolvedValueOnce(three());
    api.rankMilestone.mockReturnValueOnce(rank.promise);
    renderPage();
    await screen.findAllByTestId('milestone-row');

    await focusMenuOf(user, 'Harbour billing');
    await user.keyboard('{Enter}{ArrowDown}{ArrowDown}{Enter}'); // Move down (spec-592 t-9: Pause milestone is last)
    expect(api.rankMilestone).toHaveBeenCalledWith('ms-2', { after: 'ms-3' });
    expect(menuButton('Harbour billing')).toHaveFocus();

    dropFocus();
    expect(document.body).toHaveFocus();
    listItems.mockResolvedValueOnce([
      item(1, { title: 'Northwind launch', position: 1 }),
      item(3, { title: 'Quarry search', position: 2 }),
      item(2, { title: 'Harbour billing', position: 3 }),
    ]);
    await act(async () => rank.resolve(ranked('ms-2', 2, 3)));
    await waitFor(() => expect(listItems).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(menuButton('Harbour billing')).toHaveFocus());
  });

  it("after a refused Move up rolls back, focus is back on the row's ⋯ button", async () => {
    tagAc(AC(45));
    const user = userEvent.setup();
    const rank = deferred();
    listItems.mockResolvedValue(three());
    api.rankMilestone.mockReturnValueOnce(rank.promise);
    renderPage();
    await screen.findAllByTestId('milestone-row');

    await focusMenuOf(user, 'Harbour billing');
    await user.keyboard('{Enter}{ArrowDown}{Enter}'); // Move up
    expect(rowTitles()[0]).toBe('Harbour billing');
    dropFocus();
    await act(async () => rank.reject(new ApiError(400, 'Refused for the test')));
    expect(rowTitles()).toEqual(['Northwind launch', 'Harbour billing', 'Quarry search']);
    await waitFor(() => expect(menuButton('Harbour billing')).toHaveFocus());
  });

  it('never takes focus back once the person has moved on', async () => {
    tagAc(AC(45));
    const user = userEvent.setup();
    const rank = deferred();
    listItems.mockResolvedValue(three());
    api.rankMilestone.mockReturnValueOnce(rank.promise);
    renderPage();
    await screen.findAllByTestId('milestone-row');

    await focusMenuOf(user, 'Harbour billing');
    await user.keyboard('{Enter}{ArrowDown}{Enter}');
    await focusMenuOf(user, 'Quarry search');
    await act(async () => rank.resolve(ranked('ms-2', 2, 1)));
    await waitFor(() => expect(listItems).toHaveBeenCalledTimes(2));
    expect(menuButton('Quarry search')).toHaveFocus();
  });
});

describe('spec-590 t-15 review: what a move reports', () => {
  it('a rank that changed nothing shows no note and announces nothing', async () => {
    tagAc(AC(7));
    const user = userEvent.setup();
    listItems.mockResolvedValue(three());
    api.rankMilestone.mockResolvedValueOnce(ranked('ms-2', 2, 2));
    renderPage();
    await screen.findAllByTestId('milestone-row');
    await focusMenuOf(user, 'Harbour billing');
    await user.keyboard('{Enter}{ArrowDown}{Enter}');
    await waitFor(() => expect(listItems).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('milestones-rerank-note')).not.toBeInTheDocument();
    expect(screen.getByTestId('milestones-announcer')).toBeEmptyDOMElement();
  });

  it('two quick moves: only the later one reports, and the list is read once they settle', async () => {
    tagAc(AC(7));
    tagAc(AC(45));
    const user = userEvent.setup();
    const first = deferred();
    const second = deferred();
    listItems.mockResolvedValue(three());
    api.rankMilestone.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    renderPage();
    await screen.findAllByTestId('milestone-row');

    await focusMenuOf(user, 'Quarry search');
    await user.keyboard('{Enter}{Enter}'); // to top: Quarry, Northwind, Harbour
    await focusMenuOf(user, 'Harbour billing');
    await user.keyboard('{Enter}{Enter}'); // to top: Harbour, Quarry, Northwind
    expect(api.rankMilestone).toHaveBeenNthCalledWith(1, 'ms-3', { top: true });
    expect(api.rankMilestone).toHaveBeenNthCalledWith(2, 'ms-2', { top: true });
    expect(rowTitles()).toEqual(['Harbour billing', 'Quarry search', 'Northwind launch']);

    await act(async () => first.resolve(ranked('ms-3', 3, 1)));
    expect(screen.queryByTestId('milestones-rerank-note')).not.toBeInTheDocument();
    expect(listItems).toHaveBeenCalledTimes(1);

    await act(async () => second.resolve(ranked('ms-2', 3, 1)));
    expect(await screen.findByTestId('milestones-rerank-note')).toHaveTextContent('Only ms-2 moved.');
    await waitFor(() => expect(listItems).toHaveBeenCalledTimes(2));
  });

  it('an overtaken move that is refused still shows its refusal, without undoing the later move', async () => {
    tagAc(AC(7));
    const user = userEvent.setup();
    const first = deferred();
    const second = deferred();
    listItems.mockResolvedValue(three());
    api.rankMilestone.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    renderPage();
    await screen.findAllByTestId('milestone-row');

    await focusMenuOf(user, 'Quarry search');
    await user.keyboard('{Enter}{Enter}');
    await focusMenuOf(user, 'Harbour billing');
    await user.keyboard('{Enter}{Enter}');
    await act(async () => first.reject(new ApiError(400, 'ms-3 could not move')));
    expect(await screen.findByRole('alert')).toHaveTextContent('ms-3 could not move');
    expect(rowTitles()).toEqual(['Harbour billing', 'Quarry search', 'Northwind launch']);
  });

  it('a live event during an in-flight move does not refetch over it; the move reads the list when it settles', async () => {
    tagAc(AC(28));
    const user = userEvent.setup();
    const rank = deferred();
    listItems.mockResolvedValue(three());
    api.rankMilestone.mockReturnValueOnce(rank.promise);
    renderPage();
    await screen.findAllByTestId('milestone-row');

    await focusMenuOf(user, 'Quarry search');
    await user.keyboard('{Enter}{Enter}');
    await act(async () => stream.onEvent?.([{ entity: 'milestone', action: 'ranked' }]));
    expect(listItems).toHaveBeenCalledTimes(1);
    expect(rowTitles()[0]).toBe('Quarry search');

    await act(async () => rank.resolve(ranked('ms-3', 3, 1)));
    await waitFor(() => expect(listItems).toHaveBeenCalledTimes(2));
  });
});

describe('spec-590 t-15 review: document events refetch at most about once a second', () => {
  it('a burst of document changes makes one refetch, not one per change', async () => {
    tagAc(AC(28));
    // The refetch throttle is a 1s window; fake the clock instead of waiting it out.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    listItems.mockResolvedValue(three());
    renderPage();
    await screen.findAllByTestId('milestone-row');

    await act(async () => {
      stream.onEvent?.([{ entity: 'document', action: 'updated' }]);
      stream.onEvent?.([{ entity: 'document', action: 'updated' }]);
      stream.onEvent?.([{ entity: 'document', action: 'updated' }]);
    });
    expect(listItems).toHaveBeenCalledTimes(1); // within a second of the first load
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(listItems).toHaveBeenCalledTimes(2);
    await act(() => vi.advanceTimersByTimeAsync(1200));
    expect(listItems).toHaveBeenCalledTimes(2);
  });
});
