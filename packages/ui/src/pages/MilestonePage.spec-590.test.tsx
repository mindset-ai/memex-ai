// spec-590 t-16 — one milestone's page: the shell (Design & UX § The milestone page).
//
//   ac-2   the page shows ms-N, the tag, the owner (Change), the assignees (Edit) and the
//          target, a stage bar, and Open on board with the board's tag filter.
//   ac-18  a target can be set with no Specs; once started it can be changed, not cleared;
//          the server's refusal is shown as returned.
//   ac-20  no Assistant tab.
//   ac-12  In progress renders the progress view's slot (t-17), never the Plan view.
// Plus: switched off → the switched-off page; unknown or archived ms-N → not found;
// read-only visitors get no write affordances; the milestone's own stream refetches.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { MILESTONES_DISABLED_MESSAGE } from '@memex/shared';
import { milestoneDetail } from '../test/milestoneFixtures';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

const api = vi.hoisted(() => ({
  fetchMilestone: vi.fn(),
  updateMilestone: vi.fn(),
  startMilestone: vi.fn(),
  searchSpecsForMilestone: vi.fn(),
  addSpecToMilestone: vi.fn(),
  moveSpecToMilestone: vi.fn(),
  addMilestoneAc: vi.fn(),
  editMilestoneAc: vi.fn(),
}));
vi.mock('../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/milestones')>();
  return { ...actual, ...api };
});

const stream = vi.hoisted(() => ({ subs: [] as Array<{ docId: unknown; onEvent: (c: unknown) => void }> }));
vi.mock('../hooks/useDocChangeStream', () => ({
  useDocChangeStream: (docId: unknown, onEvent: (changes: unknown) => void) => {
    stream.subs.push({ docId, onEvent });
  },
}));

const track = vi.hoisted(() => vi.fn());
vi.mock('../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));

const access = vi.hoisted(() => ({ canWrite: true }));
vi.mock('../hooks/useMemexAccess', () => ({ useMemexAccess: () => access }));

vi.mock('../components/AuthContext', () => ({
  useAuth: () => ({ token: 't', user: { id: 'u-ada', name: 'Ada Quill', email: 'ada@example.test' } }),
}));
vi.mock('../components/ChatContext', () => ({ useChat: () => ({ addContextChip: () => {} }) }));
vi.mock('../components/PageHeader', () => ({
  PageHeader: ({ title, actions }: { title: string; actions?: React.ReactNode }) => (
    <header>
      <h1>{title}</h1>
      {actions}
    </header>
  ),
}));
vi.mock('../components/milestones/useMemexAdmin', () => ({
  useMemexAdmin: () => ({ isOrgAdmin: false, settingsHref: null }),
}));
vi.mock('../api/org', () => ({
  listTeamMembersApi: vi.fn().mockResolvedValue([
    { userId: 'u-ada', email: 'ada@example.test', name: 'Ada Quill', role: 'member', joinedAt: '2026-01-01' },
    { userId: 'u-bo', email: 'bo@example.test', name: 'Bo Tamsin', role: 'member', joinedAt: '2026-01-01' },
    { userId: 'u-cy', email: 'cy@example.test', name: 'Cy Ferrow', role: 'member', joinedAt: '2026-01-01' },
  ]),
}));

import { MilestonePage } from './MilestonePage';
import { ApiError, NotFoundError } from '../api/errors';
import { MilestonesDisabledError } from '../api/milestones';

function renderPage(handle = 'ms-4') {
  window.history.pushState({}, '', `/acme/launchpad/milestones/${handle}`);
  return render(
    <MemoryRouter initialEntries={[`/acme/launchpad/milestones/${handle}`]}>
      <Routes>
        <Route path="/:ns/:mx/milestones/:handle" element={<MilestonePage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  track.mockReset();
  stream.subs = [];
  access.canWrite = true;
  api.searchSpecsForMilestone.mockResolvedValue([]);
});

describe('the milestone page shell', () => {
  it('shows ms-N, the title, the tag pill, the owner, the assignees and the target (ac-2)', async () => {
    tagAc(AC(2));
    api.fetchMilestone.mockResolvedValue(milestoneDetail());
    renderPage();

    const header = await screen.findByTestId('milestone-header');
    expect(screen.getByRole('heading', { level: 1, name: 'Spring launch' })).toBeInTheDocument();
    expect(within(header).getByTestId('milestone-handle')).toHaveTextContent('ms-4');
    expect(within(header).getByTestId('tag-chip')).toHaveTextContent('milestone::spring-launch');
    expect(within(header).getByTestId('milestone-header-owner')).toHaveTextContent('Ada Quill');
    expect(within(header).getByTestId('milestone-header-assignees')).toHaveTextContent('Bo Tamsin');
    expect(within(header).getByTestId('milestone-header-target')).toHaveTextContent('Due 30 Oct');
    expect(api.fetchMilestone).toHaveBeenCalledWith('ms-4');
  });

  it('links Open on board to the Specs board filtered by the tag (ac-2)', async () => {
    tagAc(AC(2));
    api.fetchMilestone.mockResolvedValue(milestoneDetail());
    renderPage();

    const link = await screen.findByRole('link', { name: 'Open on board' });
    expect(link).toHaveAttribute('href', '/acme/launchpad/specs?tags=milestone%3A%3Aspring-launch');
  });

  it('has a stage bar with Plan and In progress, marking the current stage (ac-2)', async () => {
    tagAc(AC(2));
    api.fetchMilestone.mockResolvedValue(milestoneDetail());
    renderPage();

    const bar = await screen.findByRole('list', { name: 'Stage' });
    const steps = within(bar).getAllByRole('listitem');
    expect(steps.map((s) => s.textContent)).toEqual(['Plan', 'In progress']);
    expect(steps[0]).toHaveAttribute('aria-current', 'step');
    expect(steps[1]).not.toHaveAttribute('aria-current');
  });

  it('has no Assistant tab (ac-20)', async () => {
    tagAc(AC(20));
    api.fetchMilestone.mockResolvedValue(milestoneDetail());
    renderPage();

    await screen.findByTestId('milestone-header');
    expect(screen.queryByRole('tab', { name: /assistant/i })).toBeNull();
    expect(screen.queryByText(/assistant/i)).toBeNull();
  });

  it('renders the Plan view in Plan, and the In-progress slot once started (ac-12)', async () => {
    tagAc(AC(12));
    api.fetchMilestone.mockResolvedValue(milestoneDetail());
    const { unmount } = renderPage();
    expect(await screen.findByTestId('milestone-plan-view')).toBeInTheDocument();
    expect(screen.queryByTestId('milestone-progress-view')).toBeNull();
    unmount();

    api.fetchMilestone.mockResolvedValue(
      milestoneDetail({ stage: 'in_progress', startedAt: '2026-10-10T09:00:00.000Z', statusText: '9 days to target' }),
    );
    renderPage();
    expect(await screen.findByTestId('milestone-progress-view')).toBeInTheDocument();
    expect(screen.queryByTestId('milestone-plan-view')).toBeNull();
    // In progress, the days-to-target pill sits beside the title.
    expect(screen.getByTestId('milestone-header-status')).toHaveTextContent('9 days to target');
  });
});

describe('header edits', () => {
  it('Change owner saves the chosen person through updateMilestone (ac-2)', async () => {
    tagAc(AC(2));
    api.fetchMilestone.mockResolvedValue(milestoneDetail());
    api.updateMilestone.mockResolvedValue({ id: 'id-4', handle: 'ms-4', title: 'Spring launch', changed: ['owner'] });
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Change owner' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change owner' });
    await user.click(await within(dialog).findByRole('radio', { name: 'Cy Ferrow' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(api.updateMilestone).toHaveBeenCalledWith('ms-4', { ownerUserId: 'u-cy' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.fetchMilestone).toHaveBeenCalledTimes(2);
  });

  it('Edit assignees saves the whole list through updateMilestone (ac-2)', async () => {
    tagAc(AC(2));
    api.fetchMilestone.mockResolvedValue(milestoneDetail());
    api.updateMilestone.mockResolvedValue({ id: 'id-4', handle: 'ms-4', title: 'Spring launch', changed: ['assignees'] });
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Edit assignees' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit assignees' });
    expect(await within(dialog).findByRole('checkbox', { name: 'Bo Tamsin' })).toBeChecked();
    await user.click(within(dialog).getByRole('checkbox', { name: 'Cy Ferrow' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(api.updateMilestone).toHaveBeenCalledWith('ms-4', { assigneeUserIds: ['u-bo', 'u-cy'] }),
    );
  });

  it('sets a target on a milestone with no Specs (ac-18)', async () => {
    tagAc(AC(18));
    api.fetchMilestone.mockResolvedValue(
      milestoneDetail({ specs: [], targetDate: null, targetLabel: 'No date', startBlockers: ['Add at least one Spec', 'Set a target date'] }),
    );
    api.updateMilestone.mockResolvedValue({ id: 'id-4', handle: 'ms-4', title: 'Spring launch', changed: ['target'] });
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Set target date' }));
    const dialog = await screen.findByRole('dialog', { name: 'Target date' });
    await user.type(within(dialog).getByLabelText('Target date'), '2026-11-20');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(api.updateMilestone).toHaveBeenCalledWith('ms-4', { targetDate: '2026-11-20' }));
  });

  it('offers Clear in Plan, never once started; a refusal is shown as returned (ac-18)', async () => {
    tagAc(AC(18));
    api.fetchMilestone.mockResolvedValue(milestoneDetail());
    api.updateMilestone.mockResolvedValue({ id: 'id-4', handle: 'ms-4', title: 'Spring launch', changed: ['target'] });
    const user = userEvent.setup();
    const { unmount } = renderPage();

    await user.click(await screen.findByRole('button', { name: 'Change target date' }));
    let dialog = await screen.findByRole('dialog', { name: 'Target date' });
    await user.click(within(dialog).getByRole('button', { name: 'Clear target date' }));
    await waitFor(() => expect(api.updateMilestone).toHaveBeenCalledWith('ms-4', { targetDate: null }));
    unmount();

    api.fetchMilestone.mockResolvedValue(
      milestoneDetail({ stage: 'in_progress', startedAt: '2026-10-10T09:00:00.000Z' }),
    );
    api.updateMilestone.mockRejectedValue(new ApiError(400, 'A target date must be a calendar date, YYYY-MM-DD'));
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Change target date' }));
    dialog = await screen.findByRole('dialog', { name: 'Target date' });
    expect(within(dialog).queryByRole('button', { name: 'Clear target date' })).toBeNull();
    await user.clear(within(dialog).getByLabelText('Target date'));
    await user.type(within(dialog).getByLabelText('Target date'), '2026-12-01');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('A target date must be a calendar date, YYYY-MM-DD');
  });
});

describe('what the page shows instead', () => {
  it('shows the switched-off page when Milestones is off', async () => {
    tagAc(AC(2));
    api.fetchMilestone.mockRejectedValue(new MilestonesDisabledError(MILESTONES_DISABLED_MESSAGE));
    renderPage();
    expect(await screen.findByTestId('milestones-switched-off')).toHaveTextContent(MILESTONES_DISABLED_MESSAGE);
  });

  it('shows the ordinary not-found for an unknown ms-N and for an archived one', async () => {
    tagAc(AC(2));
    api.fetchMilestone.mockRejectedValue(new NotFoundError('Not found'));
    const { unmount } = renderPage('ms-99');
    expect(await screen.findByTestId('milestone-not-found')).toHaveTextContent('Milestone not found');
    unmount();

    api.fetchMilestone.mockReset();
    api.fetchMilestone.mockResolvedValue(milestoneDetail({ archivedAt: '2026-10-12T10:00:00.000Z' }));
    renderPage();
    expect(await screen.findByTestId('milestone-not-found')).toBeInTheDocument();
    expect(screen.queryByTestId('milestone-header')).toBeNull();
  });

  it('gives a read-only visitor no write affordances (ac-2)', async () => {
    tagAc(AC(2));
    access.canWrite = false;
    api.fetchMilestone.mockResolvedValue(milestoneDetail());
    renderPage();

    await screen.findByTestId('milestone-header');
    for (const name of [
      'Change owner',
      'Edit assignees',
      'Change target date',
      'Start milestone',
      '+ Add milestone AC',
      '+ Add a reference',
    ]) {
      expect(screen.queryByRole('button', { name }), name).toBeNull();
    }
    expect(screen.queryByRole('searchbox', { name: 'Search Specs to add' })).toBeNull();
    expect(screen.queryByRole('button', { name: /edit/i })).toBeNull();
    // Reading stays: the need, the ACs and the Specs.
    expect(screen.getByTestId('milestone-acs')).toBeInTheDocument();
    expect(screen.getByTestId('milestone-specs')).toBeInTheDocument();
  });
});

describe('live updates', () => {
  it("refetches on the milestone's own stream, never the whole Memex's", async () => {
    tagAc(AC(2));
    api.fetchMilestone.mockResolvedValue(milestoneDetail());
    renderPage();
    await screen.findByTestId('milestone-header');

    const own = stream.subs.filter((s) => s.docId === 'id-4');
    expect(own.length).toBeGreaterThan(0);
    expect(stream.subs.some((s) => s.docId === null)).toBe(false);

    api.fetchMilestone.mockResolvedValue(milestoneDetail({ title: 'Spring launch, revised' }));
    await act(async () => {
      own[own.length - 1]!.onEvent([{ entity: 'milestone', action: 'updated' }]);
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Spring launch, revised' })).toBeInTheDocument();
  });
});

