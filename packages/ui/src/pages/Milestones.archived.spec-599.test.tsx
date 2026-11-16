// spec-599 t-4 — the Milestones page's Archived tab and the archive / restore dialogs
// opened from it and from a Priorities row (dec-4, dec-5).
//
//   ac-9  an "Archived · n" tab beside Priorities and Done · n, with no intro text; each row
//         shows the name, ms-N and owner, the stage as the Priorities list's pips and label
//         (never a pill), the Spec count, "Archived [date] by [person]: [reason]" and Restore.
//   ac-1  a milestone is archived at any stage with a reason (the Priorities row's ⋯ menu),
//         and restored with a reason from the Archived tab.
//   ac-4  archived milestones appear only in the Archived view: never in Priorities or Done.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { ArchivedMilestoneItem, MilestoneList, MilestoneListItem, MilestonePerson } from '../api/milestones';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-599/acs/ac-${n}`;

// ── mocks ───────────────────────────────────────────────────────────────────

const api = vi.hoisted(() => ({
  fetchMilestoneList: vi.fn(),
  fetchArchivedMilestones: vi.fn(),
  archiveMilestone: vi.fn(),
  restoreMilestone: vi.fn(),
  rankMilestone: vi.fn(),
  createMilestone: vi.fn(),
}));
vi.mock('../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/milestones')>();
  return { ...actual, ...api };
});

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

const person = (userId: string, name: string): MilestonePerson => ({ userId, name, avatarLabel: null, avatarColor: null });

function item(n: number, overrides: Partial<MilestoneListItem> = {}): MilestoneListItem {
  return {
    id: `id-${n}`,
    handle: `ms-${n}`,
    title: `Milestone title ${n}`,
    position: n,
    rankKey: `a${n}`,
    stage: 'in_progress',
    targetDate: '2026-11-15',
    targetLabel: 'Due 15 Nov',
    startedAt: '2026-10-14T09:00:00.000Z',
    owner: person(`u-${n}`, `Owner ${n}`),
    assignees: [],
    tag: { id: `tag-${n}`, scope: 'milestone', value: `m${n}` },
    specCounts: { draft: 1, specify: 0, build: 1, verify: 0, done: 2, total: 4 },
    specsDone: { done: 2, total: 4, doneEarlier: 0 },
    statusText: '13 days to target',
    doneAt: null,
    done: null,
    paused: null,
    unpausedSpecs: [],
    pendingReasonCount: 0,
    ...overrides,
  };
}

function archivedItem(n: number, overrides: Partial<ArchivedMilestoneItem> = {}): ArchivedMilestoneItem {
  return {
    id: `id-${n}`,
    handle: `ms-${n}`,
    title: `Archived title ${n}`,
    stage: 'in_progress',
    owner: person('u-mira', 'Mira Holt'),
    tag: { id: `tag-${n}`, scope: 'milestone', value: `a${n}` },
    specCount: 4,
    archive: {
      at: '2026-10-30T09:00:00.000Z',
      byName: 'Mira Holt',
      reason: 'Dropped for now',
      text: 'Archived 30 Oct by Mira Holt: Dropped for now',
    },
    ...overrides,
  };
}

const archivedList = () => [
  archivedItem(3, {
    title: 'Board refresh',
    stage: 'done',
    specCount: 9,
    archive: {
      at: '2026-11-02T09:00:00.000Z',
      byName: 'Mira Holt',
      reason: 'Finished and reviewed',
      text: 'Archived 2 Nov by Mira Holt: Finished and reviewed',
    },
  }),
  archivedItem(6, { title: 'Voice notes' }),
  archivedItem(7, { title: 'Import tool', stage: 'plan', specCount: 1 }),
];

let prioritiesReply: () => MilestoneList;
let archivedReply: () => ArchivedMilestoneItem[];

function renderPage(path = '/milestones') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/milestones" element={<Milestones />} />
        <Route path="/milestones/:handle" element={<div data-testid="milestone-page-stub" />} />
      </Routes>
    </MemoryRouter>,
  );
}

const archivedPanel = () => screen.getByRole('tabpanel', { name: /^Archived/ });
const archivedRows = () => within(archivedPanel()).getAllByTestId('archived-milestone-row');

beforeEach(() => {
  vi.clearAllMocks();
  stream.subscribers.clear();
  access.canWrite = true;
  prioritiesReply = () => ({
    stage: null,
    items: [item(1, { title: 'Northwind launch' }), item(2, { title: 'Harbour billing', stage: 'plan' })],
    doneCount: 1,
    archivedCount: 3,
  });
  archivedReply = archivedList;
  api.fetchMilestoneList.mockImplementation(async (stage?: string) =>
    stage === 'done'
      ? { stage: 'done', items: [item(5, { title: 'Lantern payouts', stage: 'done' })], doneCount: 1, archivedCount: 3 }
      : prioritiesReply(),
  );
  api.fetchArchivedMilestones.mockImplementation(async () => archivedReply());
});

// ── the tab ─────────────────────────────────────────────────────────────────

describe('spec-599 t-4: the Archived tab', () => {
  it('sits beside Priorities and Done, reading "Archived · n" from the Priorities reply on first load (ac-9)', async () => {
    tagAc(AC(9));
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('tab', { name: 'Done · 1' });
    const tabs = within(screen.getByRole('tablist')).getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Priorities', 'Done · 1', 'Archived · 3']);
    // The count is the Priorities reply's: nothing is fetched for the tab until it is opened.
    expect(api.fetchArchivedMilestones).not.toHaveBeenCalled();
    expect(api.fetchMilestoneList).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('tab', { name: 'Archived · 3' }));
    expect(await screen.findByRole('tab', { name: 'Archived · 3' })).toHaveAttribute('aria-selected', 'true');
    expect(api.fetchArchivedMilestones).toHaveBeenCalledTimes(1);
  });

  it('opens on the Archived tab from ?tab=archived', async () => {
    tagAc(AC(9));
    renderPage('/milestones?tab=archived');
    expect(await screen.findByRole('tab', { name: 'Archived · 3' })).toHaveAttribute('aria-selected', 'true');
    expect(await within(archivedPanel()).findAllByTestId('archived-milestone-row')).toHaveLength(3);
  });

  it('is reachable by the arrow keys, like the other tabs', async () => {
    tagAc(AC(9));
    const user = userEvent.setup();
    renderPage();
    const priorities = await screen.findByRole('tab', { name: 'Priorities' });
    priorities.focus();
    await user.keyboard('{End}');
    expect(screen.getByRole('tab', { name: /^Archived/ })).toHaveFocus();
    expect(screen.getByRole('tab', { name: /^Archived/ })).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Priorities' })).toHaveFocus();
  });

  it('lists each archived milestone: name, ms-N and owner, pips and stage, Specs, the archive line, Restore (ac-9)', async () => {
    tagAc(AC(9));
    renderPage('/milestones?tab=archived');
    const rows = await within(archivedPanel()).findAllByTestId('archived-milestone-row');
    const [board, voice, plan] = rows;

    expect(within(board).getByRole('link', { name: 'Board refresh' })).toHaveAttribute('href', expect.stringMatching(/\/milestones\/ms-3$/));
    expect(within(board).getByTestId('archived-milestone-meta')).toHaveTextContent('ms-3 · Mira Holt');
    expect(within(board).getByTestId('milestone-row-stage')).toHaveTextContent('Done');
    expect(within(board).getAllByTestId('milestone-stage-pip').map((p) => p.dataset.filled)).toEqual([
      'true',
      'true',
      'true',
      'true',
    ]);
    expect(within(board).getByTestId('archived-milestone-specs')).toHaveTextContent('9 Specs');
    expect(within(board).getByTestId('archived-milestone-line')).toHaveTextContent(
      'Archived 2 Nov by Mira Holt: Finished and reviewed',
    );
    expect(within(board).getByRole('button', { name: 'Restore Board refresh' })).toHaveTextContent('Restore');

    expect(within(voice).getAllByTestId('milestone-stage-pip').map((p) => p.dataset.filled)).toEqual([
      'true',
      'true',
      'false',
      'false',
    ]);
    expect(within(voice).getByTestId('milestone-row-stage')).toHaveTextContent('In progress');
    expect(within(plan).getByTestId('archived-milestone-specs')).toHaveTextContent('1 Spec');
    expect(within(plan).getByTestId('milestone-row-stage')).toHaveTextContent('Plan');
  });

  it('has no intro text and no pill: the rows sit straight under the tabs (ac-9)', async () => {
    tagAc(AC(9));
    renderPage('/milestones?tab=archived');
    await within(archivedPanel()).findAllByTestId('archived-milestone-row');
    const panel = archivedPanel();
    expect(panel.firstElementChild).toHaveAttribute('data-testid', 'archived-milestones-list');
    expect(within(panel).queryByTestId('warn-pill')).toBeNull();
    expect(panel.querySelector('[class*="rounded-full"]')).toBeNull();
  });

  it('a read-only visitor sees the rows without Restore (ac-9)', async () => {
    tagAc(AC(9));
    access.canWrite = false;
    renderPage('/milestones?tab=archived');
    await within(archivedPanel()).findAllByTestId('archived-milestone-row');
    expect(within(archivedPanel()).queryByRole('button', { name: /^Restore/ })).toBeNull();
  });

  it('says so when nothing is archived', async () => {
    tagAc(AC(9));
    archivedReply = () => [];
    prioritiesReply = () => ({ stage: null, items: [item(1)], doneCount: 1, archivedCount: 0 });
    renderPage('/milestones?tab=archived');
    expect(await screen.findByText('No milestones are archived.')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Archived · 0' })).toBeInTheDocument();
  });

  it('reads the listing again on a milestone change while open', async () => {
    tagAc(AC(9));
    renderPage('/milestones?tab=archived');
    await within(archivedPanel()).findAllByTestId('archived-milestone-row');
    archivedReply = () => archivedList().slice(1);
    await act(async () => emit([{ entity: 'milestone', action: 'restored' }]));
    await waitFor(() => expect(archivedRows()).toHaveLength(2));
  });
});

// ── where archived milestones show (ac-4) ───────────────────────────────────

// A pin, not ac-4's proof: the lists render what the (mocked) server sends, so this only
// shows the page adds no archived row of its own. ac-4 is proven by the server's list tests
// and spec-599 t-6's e2e journey; untagged on purpose.
describe('spec-599 t-4: archived milestones show only in the Archived view', () => {
  it('Priorities and Done list what the server lists, and the archived ones only under Archived', async () => {
    const user = userEvent.setup();
    renderPage();
    const priorities = await screen.findByRole('tabpanel', { name: 'Priorities' });
    await waitFor(() => expect(within(priorities).getAllByTestId('milestone-row')).toHaveLength(2));
    for (const title of ['Board refresh', 'Voice notes', 'Import tool']) {
      expect(screen.queryByText(title)).toBeNull();
    }

    await user.click(screen.getByRole('tab', { name: 'Done · 1' }));
    const done = screen.getByRole('tabpanel', { name: 'Done · 1' });
    await within(done).findAllByTestId('done-milestone-row');
    expect(within(done).queryByText('Board refresh')).toBeNull();

    await user.click(screen.getByRole('tab', { name: /^Archived/ }));
    await within(archivedPanel()).findAllByTestId('archived-milestone-row');
    expect(within(archivedPanel()).getByText('Board refresh')).toBeInTheDocument();
    expect(within(archivedPanel()).queryByText('Northwind launch')).toBeNull();
  });
});

// ── restore from the Archived tab (ac-1, dec-5) ─────────────────────────────

describe('spec-599 t-4: Restore from the Archived tab', () => {
  it('opens "Restore ms-N: [title]" with its stage and tag, and restores with the reason (ac-1)', async () => {
    tagAc(AC(1));
    tagAc(AC(9));
    const user = userEvent.setup();
    api.restoreMilestone.mockResolvedValueOnce({
      id: 'id-6',
      handle: 'ms-6',
      stage: 'in_progress',
      rankKey: 'z',
      position: 3,
      tagId: 'tag-6',
    });
    renderPage('/milestones?tab=archived');
    await within(archivedPanel()).findAllByTestId('archived-milestone-row');

    await user.click(screen.getByRole('button', { name: 'Restore Voice notes' }));
    const dialog = screen.getByRole('dialog', { name: 'Restore ms-6: Voice notes' });
    expect(within(dialog).getByTestId('milestone-restore-text')).toHaveTextContent(
      'It comes back In progress, at the bottom of the Milestones list, with its tag milestone::a6.',
    );
    expect(within(dialog).getByLabelText('Reason')).toHaveFocus();

    // The reason is required: nothing is sent without one.
    await user.click(within(dialog).getByRole('button', { name: 'Restore milestone' }));
    expect(api.restoreMilestone).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Give a reason.');

    archivedReply = () => archivedList().filter((m) => m.handle !== 'ms-6');
    await user.type(within(dialog).getByLabelText('Reason'), '  Back on the roadmap  ');
    await user.click(within(dialog).getByRole('button', { name: 'Restore milestone' }));
    expect(api.restoreMilestone).toHaveBeenCalledWith('ms-6', 'Back on the roadmap');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // The Archived listing and Priorities are read again; focus lands on the Archived panel.
    await waitFor(() => expect(archivedRows()).toHaveLength(2));
    await waitFor(() => expect(archivedPanel()).toHaveFocus());
    expect(screen.getByTestId('milestones-announcer')).toHaveTextContent(
      'ms-6 restored. It is at the bottom of the Priorities list.',
    );
    expect(api.fetchMilestoneList.mock.calls.filter(([stage]) => stage === undefined).length).toBeGreaterThan(1);
  });

  it('a Done milestone comes back on the Done tab, and the dialog says so (ac-1)', async () => {
    tagAc(AC(1));
    const user = userEvent.setup();
    api.restoreMilestone.mockResolvedValueOnce({ id: 'id-3', handle: 'ms-3', stage: 'done', rankKey: 'z', position: null, tagId: 'tag-3' });
    renderPage('/milestones?tab=archived');
    await within(archivedPanel()).findAllByTestId('archived-milestone-row');
    await user.click(screen.getByRole('button', { name: 'Restore Board refresh' }));
    const dialog = screen.getByRole('dialog', { name: 'Restore ms-3: Board refresh' });
    expect(within(dialog).getByTestId('milestone-restore-text')).toHaveTextContent(
      'It comes back Done, on the Done tab, with its tag milestone::a3.',
    );
    await user.type(within(dialog).getByLabelText('Reason'), 'Needed for the audit');
    await user.click(within(dialog).getByRole('button', { name: 'Restore milestone' }));
    expect(api.restoreMilestone).toHaveBeenCalledWith('ms-3', 'Needed for the audit');
    await waitFor(() =>
      expect(screen.getByTestId('milestones-announcer')).toHaveTextContent('ms-3 restored. It is on the Done tab.'),
    );
  });

  it('shows a refusal in the server words and keeps what was typed (ac-1)', async () => {
    tagAc(AC(1));
    const user = userEvent.setup();
    api.restoreMilestone.mockRejectedValueOnce(new Error('A tag named milestone::a6 already exists.'));
    renderPage('/milestones?tab=archived');
    await within(archivedPanel()).findAllByTestId('archived-milestone-row');
    await user.click(screen.getByRole('button', { name: 'Restore Voice notes' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText('Reason'), 'Back');
    await user.click(within(dialog).getByRole('button', { name: 'Restore milestone' }));
    expect(await within(dialog).findByTestId('milestone-archive-error')).toHaveTextContent(
      'A tag named milestone::a6 already exists.',
    );
    expect(within(dialog).getByLabelText('Reason')).toHaveValue('Back');
  });
});

// ── archive from a Priorities row (ac-1, dec-4) ─────────────────────────────

describe('spec-599 t-4: the Done list is read again after an archive or restore made here', () => {
  it('a Done listing already read is read again on its next open after an archive', async () => {
    tagAc(AC(1));
    const user = userEvent.setup();
    api.archiveMilestone.mockResolvedValueOnce({ id: 'id-2', handle: 'ms-2', archivedAt: '2026-11-02T10:00:00.000Z' });
    renderPage();
    await user.click(await screen.findByRole('tab', { name: 'Done · 1' }));
    await screen.findAllByTestId('done-milestone-row');
    const doneReads = () => api.fetchMilestoneList.mock.calls.filter(([stage]) => stage === 'done').length;
    expect(doneReads()).toBe(1);
    await user.click(screen.getByRole('tab', { name: 'Priorities' }));
    await user.click(screen.getByRole('button', { name: 'Actions for Harbour billing' }));
    await user.click(screen.getByRole('menuitem', { name: 'Archive' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByLabelText('Reason'), 'Never started');
    await user.click(within(dialog).getByRole('button', { name: 'Archive milestone' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(screen.getByRole('tab', { name: /^Done/ }));
    await waitFor(() => expect(doneReads()).toBe(2));
  });
});

describe("spec-599 t-4: Archive from a Priorities row's ⋯ menu", () => {
  it('offers Archive after the other acts and archives a milestone that is not Done, with a reason (ac-1)', async () => {
    tagAc(AC(1));
    const user = userEvent.setup();
    api.archiveMilestone.mockResolvedValueOnce({ id: 'id-1', handle: 'ms-1', archivedAt: '2026-11-02T10:00:00.000Z' });
    renderPage();
    await screen.findAllByTestId('milestone-row');

    await user.click(screen.getByRole('button', { name: 'Actions for Northwind launch' }));
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Move down', 'Pause milestone', 'Archive']);
    await user.click(screen.getByRole('menuitem', { name: 'Archive' }));

    const dialog = screen.getByRole('dialog', { name: 'Archive ms-1: Northwind launch' });
    expect(within(dialog).getByTestId('milestone-archive-text')).toHaveTextContent(
      'It leaves the Milestones page, and its tag milestone::m1 is archived with it. Its 4 Specs keep the tag. Nothing is deleted.',
    );
    expect(within(dialog).getByTestId('milestone-archive-not-done')).toHaveTextContent(
      "2 of its 4 Specs aren't Done. They stay on the board in their phase.",
    );

    prioritiesReply = () => ({
      stage: null,
      items: [item(2, { title: 'Harbour billing', stage: 'plan' })],
      doneCount: 1,
      archivedCount: 4,
    });
    await user.type(within(dialog).getByLabelText('Reason'), 'Superseded');
    await user.click(within(dialog).getByRole('button', { name: 'Archive milestone' }));
    expect(api.archiveMilestone).toHaveBeenCalledWith('ms-1', 'Superseded');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(screen.getAllByTestId('milestone-row')).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole('tabpanel', { name: 'Priorities' })).toHaveFocus());
    expect(screen.getByTestId('milestones-announcer')).toHaveTextContent('ms-1 archived. It is on the Archived tab.');
    // The tab's n follows the re-read Priorities reply.
    expect(screen.getByRole('tab', { name: 'Archived · 4' })).toBeInTheDocument();
  });

  it('archives a Plan milestone too: any stage (ac-1)', async () => {
    tagAc(AC(1));
    const user = userEvent.setup();
    api.archiveMilestone.mockResolvedValueOnce({ id: 'id-2', handle: 'ms-2', archivedAt: '2026-11-02T10:00:00.000Z' });
    renderPage();
    await screen.findAllByTestId('milestone-row');
    await user.click(screen.getByRole('button', { name: 'Actions for Harbour billing' }));
    await user.click(screen.getByRole('menuitem', { name: 'Archive' }));
    const dialog = screen.getByRole('dialog', { name: 'Archive ms-2: Harbour billing' });
    await user.type(within(dialog).getByLabelText('Reason'), 'Never started');
    await user.click(within(dialog).getByRole('button', { name: 'Archive milestone' }));
    expect(api.archiveMilestone).toHaveBeenCalledWith('ms-2', 'Never started');
  });

  it('Cancel archives nothing', async () => {
    tagAc(AC(1));
    const user = userEvent.setup();
    renderPage();
    await screen.findAllByTestId('milestone-row');
    await user.click(screen.getByRole('button', { name: 'Actions for Harbour billing' }));
    await user.click(screen.getByRole('menuitem', { name: 'Archive' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.archiveMilestone).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Actions for Harbour billing' })).toHaveFocus();
  });
});
