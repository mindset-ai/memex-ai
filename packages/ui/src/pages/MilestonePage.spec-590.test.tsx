// spec-590 t-16 — one milestone's page: the shell (Design & UX § The milestone page).
//
//   ac-2   the page shows ms-N, the tag, the owner (Change), the assignees (Edit) and the
//          target, a stage bar, and Open on board with the board's tag filter.
//   ac-18  a target can be set with no Specs; once started it can be changed, not cleared;
//          the server's refusal is shown as returned.
//   ac-20  no Assistant tab.
//   ac-12  In progress renders the progress view's slot (t-17), never the Plan view,
//          and hands it `hold`.
//   ac-15  the need's chips appear on the page and create an ordinary section through
//          the real client call (POST …/milestones/ms-N/sections).
// Plus: switched off → the switched-off page; unknown ms-N → not found (an archived one renders
// read-only since spec-599 t-4: MilestonePage.archived.spec-599.test.tsx);
// read-only visitors get no write affordances; live over the milestone's own stream and
// over the Memex stream for member Specs only, one fetch per burst; a failed background
// refetch keeps the page with a note; no "Focus chat" on the need (dec-7).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { MILESTONES_DISABLED_MESSAGE } from '@memex/shared';
import { milestoneDetail, person } from '../test/milestoneFixtures';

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
  fetchMilestoneBurnup: vi.fn(),
}));
vi.mock('../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/milestones')>();
  return { ...actual, ...api };
});

// Subscribers kept by the doc id they subscribed with: a milestone id for its own
// stream, null for the Memex-wide one (undefined = not subscribed yet, never kept).
// Like the real hook, every mounted caller is its own subscriber (the shell and the In
// progress view both listen to the Memex-wide stream), each sees every event with its
// latest handler, and an unmount unsubscribes; a doc id with no subscriber left is gone.
type Subscriber = (changes: unknown) => void;
const stream = vi.hoisted(() => ({ byDoc: new Map<string | null, Set<Subscriber>>() }));
vi.mock('../hooks/useDocChangeStream', async () => {
  const { useEffect, useRef } = await import('react');
  return {
    useDocChangeStream: (docId: string | null | undefined, onEvent: Subscriber) => {
      const latest = useRef(onEvent);
      latest.current = onEvent;
      useEffect(() => {
        if (docId === undefined) return;
        const subscriber: Subscriber = (changes) => latest.current(changes);
        const subscribers = stream.byDoc.get(docId) ?? new Set<Subscriber>();
        subscribers.add(subscriber);
        stream.byDoc.set(docId, subscribers);
        return () => {
          subscribers.delete(subscriber);
          if (subscribers.size === 0 && stream.byDoc.get(docId) === subscribers) stream.byDoc.delete(docId);
        };
      }, [docId]);
    },
  };
});
function emit(docId: string | null, changes: unknown) {
  const subscribers = stream.byDoc.get(docId);
  if (!subscribers || subscribers.size === 0) throw new Error(`no subscriber on ${String(docId)}`);
  for (const subscriber of [...subscribers]) subscriber(changes);
}
/**
 * Waits until the page has subscribed to `docId`'s stream. A findBy can resolve on the
 * DOM commit before React flushes the passive effects that subscribe; on a loaded CI
 * runner, the heavier In progress view (spec-592's burn-up) widened that gap enough for
 * an emit to find no subscriber.
 */
async function subscribed(docId: string | null) {
  await waitFor(() => expect(stream.byDoc.get(docId)?.size ?? 0).toBeGreaterThan(0));
}

// The real In progress view renders; its props are recorded to assert the seam.
const progress = vi.hoisted(() => ({ props: null as unknown }));
vi.mock('../components/milestones/page/progress/MilestoneProgressView', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../components/milestones/page/progress/MilestoneProgressView')>();
  return {
    MilestoneProgressView: (props: Parameters<typeof actual.MilestoneProgressView>[0]) => {
      progress.props = props;
      return actual.MilestoneProgressView(props);
    },
  };
});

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
import { HeaderSlotProvider, useHeaderSlotContent } from '../components/HeaderSlot';

/** The doc-page header bar's right side, as AppShell's DocPageHeader renders it. */
function HeaderBar() {
  return <div data-testid="doc-header-slot">{useHeaderSlotContent()}</div>;
}

function renderPage(handle = 'ms-4') {
  window.history.pushState({}, '', `/acme/launchpad/milestones/${handle}`);
  return render(
    <MemoryRouter initialEntries={[`/acme/launchpad/milestones/${handle}`]}>
      <HeaderSlotProvider>
        <HeaderBar />
        <Routes>
          <Route path="/:ns/:mx/milestones/:handle" element={<MilestonePage />} />
        </Routes>
      </HeaderSlotProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  track.mockReset();
  stream.byDoc.clear();
  progress.props = null;
  access.canWrite = true;
  api.searchSpecsForMilestone.mockResolvedValue([]);
  // The In progress view's burn-up stays loading: this suite is about the shell, and a
  // real read would go to the network.
  api.fetchMilestoneBurnup.mockReturnValue(new Promise(() => {}));
});
afterEach(() => {
  vi.useRealTimers();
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

  it('puts Open on board in the header bar as a neutral default-size button (t-30 item 14, ac-2)', async () => {
    tagAc(AC(2));
    api.fetchMilestone.mockResolvedValue(milestoneDetail());
    renderPage();

    await screen.findByTestId('milestone-header');
    const bar = screen.getByTestId('doc-header-slot');
    const link = await within(bar).findByTestId('milestone-open-on-board');
    expect(link).toHaveTextContent('Open on board');
    expect(link.className).toContain('bg-btn-secondary');
    expect(link.className).toContain('text-sm');
    expect(within(screen.getByTestId('milestone-page')).queryByTestId('milestone-open-on-board')).toBeNull();
  });

  it('puts the metadata line above a larger title, on the Spec page width (t-30 items 13 and 15, ac-2)', async () => {
    tagAc(AC(2));
    api.fetchMilestone.mockResolvedValue(milestoneDetail());
    renderPage();

    const header = await screen.findByTestId('milestone-header');
    const meta = within(header).getByTestId('milestone-header-meta');
    const title = within(header).getByRole('heading', { level: 1, name: 'Spring launch' });
    expect(meta.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const id of [
      'milestone-handle',
      'milestone-header-tag',
      'milestone-header-owner',
      'milestone-header-assignees',
      'milestone-header-target',
    ]) {
      expect(within(meta).getByTestId(id)).toBeInTheDocument();
    }
    expect(title.className).toContain('text-2xl');
    // Doc-page chrome: no centred max-width column (the sidebar is gone).
    expect(screen.getByTestId('milestone-page').className).not.toMatch(/mx-auto|max-w-6xl/);
  });

  it('has a stage bar with Plan, In progress, Sign off and Done (spec-591), marking the current stage (ac-2)', async () => {
    tagAc(AC(2));
    api.fetchMilestone.mockResolvedValue(milestoneDetail());
    renderPage();

    const bar = await screen.findByRole('tablist', { name: 'Milestone stage' });
    const steps = within(bar).getAllByRole('tab');
    expect(steps.map((s) => within(s).getByTestId('milestone-stage-name').textContent)).toEqual([
      'Plan',
      'In progress',
      'Sign off',
      'Done',
    ]);
    expect(steps[0]).toHaveAttribute('aria-current', 'step');
    expect(steps[1]).not.toHaveAttribute('aria-current');
  });

  it('draws the stages as slanted segments, the current one filled and labelled "Current stage" (t-30 item 16, ac-2)', async () => {
    tagAc(AC(2));
    api.fetchMilestone.mockResolvedValue(
      milestoneDetail({ stage: 'in_progress', startedAt: '2026-10-10T09:00:00.000Z' }),
    );
    renderPage();

    const bar = await screen.findByRole('tablist', { name: 'Milestone stage' });
    const [plan, inProgress] = within(bar).getAllByRole('tab');
    expect(inProgress).toHaveAttribute('aria-current', 'step');
    expect(within(inProgress!).getByText('Current stage')).toBeInTheDocument();
    expect(within(plan!).queryByText('Current stage')).toBeNull();
    expect(inProgress!.className).toContain('bg-accent');
    expect(plan!.className).not.toContain('bg-accent');
    for (const step of [plan!, inProgress!]) expect(step.className).toContain('clip-path:polygon');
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

describe('header edits (the shared people picker, t-30 item 15)', () => {
  it('Change owner picks one person by search and saves them through updateMilestone (ac-2)', async () => {
    tagAc(AC(2));
    api.fetchMilestone.mockResolvedValue(milestoneDetail());
    api.updateMilestone.mockResolvedValue({ id: 'id-4', handle: 'ms-4', title: 'Spring launch', changed: ['owner'] });
    const user = userEvent.setup();
    renderPage();

    const owner = await screen.findByTestId('milestone-header-owner');
    expect(within(owner).getByRole('group', { name: 'Owner' })).toBeInTheDocument();
    await user.click(within(owner).getByRole('button', { name: 'Change owner' }));
    await user.type(within(owner).getByRole('textbox', { name: 'Filter people' }), 'cy');
    await user.click(await within(owner).findByRole('option', { name: 'Cy Ferrow' }));

    await waitFor(() => expect(api.updateMilestone).toHaveBeenCalledWith('ms-4', { ownerUserId: 'u-cy', expectedRevision: 0 }));
    await waitFor(() => expect(api.fetchMilestone).toHaveBeenCalledTimes(2));
    // Single mode: the owner is never removed, only replaced. No radios.
    expect(within(owner).queryByRole('button', { name: /^Remove/ })).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('Edit assignees adds by search and saves the whole list through updateMilestone (ac-2)', async () => {
    tagAc(AC(2));
    api.fetchMilestone.mockResolvedValue(milestoneDetail());
    api.updateMilestone.mockResolvedValue({ id: 'id-4', handle: 'ms-4', title: 'Spring launch', changed: ['assignees'] });
    const user = userEvent.setup();
    renderPage();

    const assignees = await screen.findByTestId('milestone-header-assignees');
    await user.click(within(assignees).getByRole('button', { name: 'Edit assignees' }));
    await user.click(await within(assignees).findByRole('option', { name: 'Cy Ferrow' }));

    await waitFor(() =>
      expect(api.updateMilestone).toHaveBeenCalledWith('ms-4', { assigneeUserIds: ['u-bo', 'u-cy'], expectedRevision: 0 }),
    );
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('removes an assignee with x and shows a refusal as the server said it (ac-2)', async () => {
    tagAc(AC(2));
    api.fetchMilestone.mockResolvedValue(milestoneDetail());
    api.updateMilestone.mockRejectedValueOnce(new ApiError(400, 'An assignee must be a member of this org'));
    const user = userEvent.setup();
    renderPage();

    const assignees = await screen.findByTestId('milestone-header-assignees');
    await user.click(within(assignees).getByRole('button', { name: 'Remove Bo Tamsin' }));
    await waitFor(() => expect(api.updateMilestone).toHaveBeenCalledWith('ms-4', { assigneeUserIds: [], expectedRevision: 0 }));
    const error = await screen.findByTestId('milestone-header-error');
    expect(error).toHaveTextContent('An assignee must be a member of this org');
    // The refused removal is rolled back: Bo is still a chip.
    expect(within(assignees).getByRole('button', { name: 'Remove Bo Tamsin' })).toBeInTheDocument();
    // The error is tied to both people groups.
    for (const name of ['Owner', 'Assignees']) {
      const group = screen.getByRole('group', { name });
      expect(group).toHaveAttribute('aria-invalid', 'true');
      expect(group.getAttribute('aria-describedby')).toBe(error.id);
    }
  });

  it('two quick removals each build on the last write, never on the stale milestone (ac-2)', async () => {
    tagAc(AC(2));
    // The first read, then a reload that has not landed yet: the page keeps the old props.
    api.fetchMilestone
      .mockResolvedValueOnce(milestoneDetail({ assignees: [person('u-bo', 'Bo Tamsin'), person('u-cy', 'Cy Ferrow')] }))
      .mockReturnValue(new Promise(() => {}));
    api.updateMilestone
      .mockResolvedValueOnce({ id: 'id-4', handle: 'ms-4', title: 'Spring launch', changed: ['assignees'], revision: 1 })
      .mockResolvedValueOnce({ id: 'id-4', handle: 'ms-4', title: 'Spring launch', changed: ['assignees'], revision: 2 });
    const user = userEvent.setup();
    renderPage();

    const assignees = await screen.findByTestId('milestone-header-assignees');
    await user.click(within(assignees).getByRole('button', { name: 'Remove Bo Tamsin' }));
    await waitFor(() => expect(api.updateMilestone).toHaveBeenCalledTimes(1));
    expect(api.updateMilestone).toHaveBeenLastCalledWith('ms-4', { assigneeUserIds: ['u-cy'], expectedRevision: 0 });
    await waitFor(() =>
      expect(within(assignees).getByRole('button', { name: 'Remove Cy Ferrow' })).not.toBeDisabled(),
    );
    expect(within(assignees).queryByRole('button', { name: 'Remove Bo Tamsin' })).toBeNull();

    await user.click(within(assignees).getByRole('button', { name: 'Remove Cy Ferrow' }));
    await waitFor(() => expect(api.updateMilestone).toHaveBeenCalledTimes(2));
    expect(api.updateMilestone).toHaveBeenLastCalledWith('ms-4', { assigneeUserIds: [], expectedRevision: 1 });
  });

  it('two quick adds each build on the last write (ac-2)', async () => {
    tagAc(AC(2));
    api.fetchMilestone.mockResolvedValueOnce(milestoneDetail()).mockReturnValue(new Promise(() => {}));
    api.updateMilestone
      .mockResolvedValueOnce({ id: 'id-4', handle: 'ms-4', title: 'Spring launch', changed: ['assignees'], revision: 1 })
      .mockResolvedValueOnce({ id: 'id-4', handle: 'ms-4', title: 'Spring launch', changed: ['assignees'], revision: 2 });
    const user = userEvent.setup();
    renderPage();

    const assignees = await screen.findByTestId('milestone-header-assignees');
    const pill = within(assignees).getByRole('button', { name: 'Edit assignees' });
    await user.click(pill);
    await user.click(await within(assignees).findByRole('option', { name: 'Cy Ferrow' }));
    await waitFor(() => expect(api.updateMilestone).toHaveBeenCalledTimes(1));
    expect(api.updateMilestone).toHaveBeenLastCalledWith('ms-4', { assigneeUserIds: ['u-bo', 'u-cy'], expectedRevision: 0 });
    await waitFor(() => expect(pill).not.toHaveAttribute('aria-disabled'));

    await user.click(pill);
    // Cy is chosen now, so is not offered again.
    expect(within(assignees).queryByRole('option', { name: 'Cy Ferrow' })).toBeNull();
    await user.click(await within(assignees).findByRole('option', { name: 'Ada Quill' }));
    await waitFor(() => expect(api.updateMilestone).toHaveBeenCalledTimes(2));
    expect(api.updateMilestone).toHaveBeenLastCalledWith('ms-4', { assigneeUserIds: ['u-bo', 'u-cy', 'u-ada'], expectedRevision: 1 });
  });

  it('shows a departed assignee as a chip, "no longer a member" once the roster is known, and × removes them (ac-2)', async () => {
    tagAc(AC(2));
    api.fetchMilestone.mockResolvedValue(
      milestoneDetail({ assignees: [person('u-bo', 'Bo Tamsin'), person('u-gone', 'Dee Former')] }),
    );
    api.updateMilestone.mockResolvedValue({ id: 'id-4', handle: 'ms-4', title: 'Spring launch', changed: ['assignees'] });
    const user = userEvent.setup();
    renderPage();

    const assignees = await screen.findByTestId('milestone-header-assignees');
    // Before the roster is read, nothing is claimed about membership (std-50).
    expect(assignees).toHaveTextContent('Dee Former');
    expect(assignees).not.toHaveTextContent('no longer a member');

    await user.click(within(assignees).getByRole('button', { name: 'Edit assignees' }));
    await within(assignees).findByRole('option', { name: 'Cy Ferrow' });
    await user.keyboard('{Escape}');
    expect(assignees).toHaveTextContent('Dee Former (no longer a member)');
    expect(assignees).not.toHaveTextContent('Bo Tamsin (no longer a member)');

    await user.click(within(assignees).getByRole('button', { name: 'Remove Dee Former (no longer a member)' }));
    await waitFor(() => expect(api.updateMilestone).toHaveBeenCalledWith('ms-4', { assigneeUserIds: ['u-bo'], expectedRevision: 0 }));
  });

  it('adding while a departed assignee is still there shows the server refusal as returned (ac-2)', async () => {
    tagAc(AC(2));
    api.fetchMilestone.mockResolvedValue(milestoneDetail({ assignees: [person('u-gone', 'Dee Former')] }));
    api.updateMilestone.mockRejectedValue(new ApiError(400, 'u-gone is not a member of this org'));
    const user = userEvent.setup();
    renderPage();

    const assignees = await screen.findByTestId('milestone-header-assignees');
    await user.click(within(assignees).getByRole('button', { name: 'Edit assignees' }));
    await user.click(await within(assignees).findByRole('option', { name: 'Cy Ferrow' }));
    await waitFor(() =>
      expect(api.updateMilestone).toHaveBeenCalledWith('ms-4', { assigneeUserIds: ['u-gone', 'u-cy'], expectedRevision: 0 }),
    );
    expect(await screen.findByTestId('milestone-header-error')).toHaveTextContent('u-gone is not a member of this org');
    // Rolled back: Cy is not left showing as an assignee.
    expect(within(assignees).queryByRole('button', { name: 'Remove Cy Ferrow' })).toBeNull();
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

  it('shows the ordinary not-found for an unknown ms-N', async () => {
    tagAc(AC(2));
    api.fetchMilestone.mockRejectedValue(new NotFoundError('Not found'));
    renderPage('ms-99');
    expect(await screen.findByTestId('milestone-not-found')).toHaveTextContent('Milestone not found');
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
      '+ Add a reference: a Claude artifact, a Markdown file, a doc or a link',
    ]) {
      expect(screen.queryByRole('button', { name }), name).toBeNull();
    }
    expect(screen.queryByRole('searchbox', { name: 'Search Specs to add' })).toBeNull();
    expect(screen.queryByRole('button', { name: /edit/i })).toBeNull();
    // The people are chips only: no ×, no pill.
    expect(screen.queryAllByRole('button', { name: /^Remove / })).toHaveLength(0);
    for (const id of ['milestone-header-owner', 'milestone-header-assignees']) {
      expect(within(screen.getByTestId(id)).queryAllByRole('button'), id).toHaveLength(0);
    }
    expect(within(screen.getByTestId('milestone-header-assignees')).getByText('Bo Tamsin')).toBeInTheDocument();
    // Reading stays: the need, the ACs and the Specs.
    expect(screen.getByTestId('milestone-acs')).toBeInTheDocument();
    expect(screen.getByTestId('milestone-specs')).toBeInTheDocument();
  });
});

describe('the Plan view layout (t-30)', () => {
  it('puts the Start box at the top of the right column, above the Spec search (item 21, ac-6)', async () => {
    tagAc(AC(6));
    tagAc(AC(12));
    api.fetchMilestone.mockResolvedValue(milestoneDetail());
    renderPage();

    const start = await screen.findByTestId('milestone-start-box');
    const column = screen.getByTestId('milestone-plan-right');
    expect(column.firstElementChild).toBe(start);
    const search = screen.getByRole('searchbox', { name: 'Search Specs to add' });
    expect(start.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('labels the columns with the prototype headings and helper lines (item 17, ac-2)', async () => {
    tagAc(AC(2));
    api.fetchMilestone.mockResolvedValue(milestoneDetail());
    renderPage();

    const need = await screen.findByTestId('milestone-need');
    expect(within(need).getByRole('heading', { name: 'Need' })).toBeInTheDocument();
    // spec-608 t-9: the owner's plain copy.
    expect(need).toHaveTextContent('What this milestone is for: the problem, who it helps, and what is out of scope.');
    for (const name of ['Need', 'Milestone acceptance', 'Specs in order of work', 'References']) {
      expect(screen.getByRole('heading', { name }).className).toContain('uppercase');
    }
  });
});

describe('the need on the page (ac-15)', () => {
  it('offers the chips and creates a section through the real client call, then reloads', async () => {
    tagAc(AC(15));
    api.fetchMilestone.mockResolvedValue(milestoneDetail());
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ id: 'sec-1', seq: 1, position: 1, sectionType: 'problem', title: 'Problem space', description: null, content: 'Teams copy numbers by hand.' }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    renderPage();

    const chips = await screen.findByTestId('milestone-section-chips');
    expect(within(chips).getAllByRole('button').map((b) => b.textContent)).toEqual([
      '+ Problem space',
      '+ Who it’s for',
      '+ Design goals',
      '+ Use cases',
      '+ Out of scope',
      '+ Open questions',
      '+ Your own section',
    ]);
    // Nothing in the need nags about a section it does not have.
    expect(within(screen.getByTestId('milestone-need')).queryByText(/missing|required/i)).toBeNull();

    await user.click(within(chips).getByRole('button', { name: 'Problem space' }));
    const form = screen.getByRole('form', { name: 'New section: Problem space' });
    await user.type(within(form).getByLabelText('Content'), 'Teams copy numbers by hand.');
    api.fetchMilestone.mockResolvedValue(
      milestoneDetail({
        sections: [
          { id: 'sec-1', seq: 1, position: 1, sectionType: 'problem', title: 'Problem space', description: null, content: 'Teams copy numbers by hand.' },
        ],
      }),
    );
    await user.click(within(form).getByRole('button', { name: 'Add section' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/acme/launchpad/milestones/ms-4/sections');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({
      sectionType: 'problem',
      title: 'Problem space',
      content: 'Teams copy numbers by hand.',
    });
    // The reload shows the new section, and its chip is gone.
    const card = await screen.findByTestId('section-card');
    expect(card).toHaveTextContent('Teams copy numbers by hand.');
    expect(within(screen.getByTestId('milestone-section-chips')).queryByRole('button', { name: 'Problem space' })).toBeNull();
    vi.unstubAllGlobals();
  });

  it('renders the need sections without the chat-focus control (dec-7, ac-20)', async () => {
    tagAc(AC(20));
    api.fetchMilestone.mockResolvedValue(
      milestoneDetail({
        sections: [{ id: 'sec-1', seq: 1, position: 1, sectionType: 'problem', title: 'Problem space', description: null, content: 'Body.' }],
      }),
    );
    renderPage();
    await screen.findByTestId('section-card');
    expect(screen.queryByTitle('Focus chat on this section')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Focus chat' })).toBeNull();
  });
});

describe('live updates', () => {
  it("takes the milestone's own events from its own stream", async () => {
    tagAc(AC(2));
    api.fetchMilestone.mockResolvedValue(milestoneDetail());
    renderPage();
    await screen.findByTestId('milestone-header');
    // The subscription lands in an effect that can run a tick after the header paints
    // under full-suite load; wait for it rather than asserting it synchronously.
    await waitFor(() => expect(stream.byDoc.has('id-4')).toBe(true));

    api.fetchMilestone.mockResolvedValue(milestoneDetail({ title: 'Spring launch, revised' }));
    await subscribed('id-4');
    await act(async () => {
      emit('id-4', [{ entity: 'milestone', action: 'updated' }]);
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Spring launch, revised' })).toBeInTheDocument();
  });

  it('on the Memex stream, refetches only for a member Spec, throttled, in Plan (ac-13)', async () => {
    tagAc(AC(13));
    // The refetch throttle is a 1s window; fake the clock instead of waiting it out.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.fetchMilestone.mockResolvedValue(milestoneDetail());
    renderPage();
    await screen.findByTestId('milestone-header');
    expect(api.fetchMilestone).toHaveBeenCalledTimes(1);

    await subscribed(null);
    await act(async () => {
      emit(null, [{ entity: 'document', action: 'status_changed', docId: 'some-other-doc' }]);
      emit(null, [{ entity: 'comment', action: 'created', docId: 'spec-id-11' }]);
    });
    await act(() => vi.advanceTimersByTimeAsync(1200));
    expect(api.fetchMilestone).toHaveBeenCalledTimes(1);

    const text = '1 Spec is already in Build or Verify while this milestone is in Plan. Start milestone to record the plan.';
    api.fetchMilestone.mockResolvedValue(milestoneDetail({ planWarning: { count: 1, text } }));
    await subscribed(null);
    await act(async () => {
      emit(null, [{ entity: 'document', action: 'status_changed', docId: 'spec-id-11' }]);
      emit(null, [{ entity: 'document', action: 'updated', docId: 'spec-id-12' }]);
    });
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(await screen.findByTestId('milestone-plan-warning')).toHaveTextContent(text);
    // Two member events in one burst: one fetch.
    expect(api.fetchMilestone).toHaveBeenCalledTimes(2);
  });

  it('does the same for an In progress milestone (its facts follow member phase moves)', async () => {
    tagAc(AC(2));
    // The refetch throttle is a 1s window; fake the clock instead of waiting it out.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const started = { stage: 'in_progress' as const, startedAt: '2026-10-10T09:00:00.000Z', statusText: '9 days to target' };
    api.fetchMilestone.mockResolvedValue(milestoneDetail(started));
    renderPage();
    await screen.findByTestId('milestone-progress-view');

    await subscribed(null);
    await act(async () => {
      emit(null, [{ entity: 'document', action: 'status_changed', docId: 'not-a-member' }]);
    });
    await act(() => vi.advanceTimersByTimeAsync(1200));
    expect(api.fetchMilestone).toHaveBeenCalledTimes(1);

    api.fetchMilestone.mockResolvedValue(milestoneDetail({ ...started, statusText: '8 days to target' }));
    await subscribed(null);
    await act(async () => {
      emit(null, [{ entity: 'document', action: 'status_changed', docId: 'spec-id-12' }]);
    });
    await act(() => vi.advanceTimersByTimeAsync(1000));
    await waitFor(() => expect(screen.getByTestId('milestone-header-status')).toHaveTextContent('8 days to target'));
  });

  it("makes one fetch for a write and the stream's echo of it", async () => {
    tagAc(AC(2));
    api.fetchMilestone.mockResolvedValue(milestoneDetail());
    api.updateMilestone.mockResolvedValue({ id: 'id-4', handle: 'ms-4', title: 'Spring launch', changed: ['owner'] });
    const user = userEvent.setup();
    renderPage();

    const owner = await screen.findByTestId('milestone-header-owner');
    await user.click(within(owner).getByRole('button', { name: 'Change owner' }));
    await user.click(await within(owner).findByRole('option', { name: 'Cy Ferrow' }));
    await waitFor(() => expect(api.updateMilestone).toHaveBeenCalled());
    await subscribed('id-4');
    await act(async () => {
      emit('id-4', [{ entity: 'milestone', action: 'updated' }]);
    });
    await new Promise((r) => setTimeout(r, 700));
    expect(api.fetchMilestone).toHaveBeenCalledTimes(2);
  });

  it('keeps the page, and what was typed, when a background refetch fails, with a note', async () => {
    tagAc(AC(2));
    api.fetchMilestone.mockResolvedValue(milestoneDetail());
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: '+ Add milestone AC' }));
    await user.type(screen.getByLabelText('New milestone AC'), 'Half-written AC');

    api.fetchMilestone.mockRejectedValue(new ApiError(500, 'Server is having a moment'));
    await subscribed('id-4');
    await act(async () => {
      emit('id-4', [{ entity: 'section', action: 'created' }]);
    });
    const note = await screen.findByTestId('milestone-refresh-error');
    expect(note).toHaveAttribute('role', 'status');
    expect(note).toHaveTextContent("Couldn't refresh this milestone");
    expect(note).toHaveTextContent('Server is having a moment');
    expect(screen.getByTestId('milestone-header')).toBeInTheDocument();
    expect(screen.getByLabelText('New milestone AC')).toHaveValue('Half-written AC');

    api.fetchMilestone.mockResolvedValue(milestoneDetail());
    await user.click(within(note).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByTestId('milestone-refresh-error')).toBeNull());
  });

  it('a failed FIRST load is the error screen', async () => {
    tagAc(AC(2));
    api.fetchMilestone.mockRejectedValue(new ApiError(500, 'Server is having a moment'));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Server is having a moment');
    expect(screen.queryByTestId('milestone-header')).toBeNull();
  });
});

describe('the In progress seam (t-17)', () => {
  it('hands the progress view a hold that pauses live refetches until released', async () => {
    tagAc(AC(12));
    api.fetchMilestone.mockResolvedValue(
      milestoneDetail({ stage: 'in_progress', startedAt: '2026-10-10T09:00:00.000Z', statusText: '9 days to target' }),
    );
    renderPage();
    await screen.findByTestId('milestone-progress-view');
    const props = progress.props as { hold: () => () => void; onChanged: () => void; canWrite: boolean };
    expect(typeof props.hold).toBe('function');
    expect(props.canWrite).toBe(true);

    let release: () => void = () => {};
    act(() => {
      release = props.hold();
    });
    await subscribed('id-4');
    await act(async () => {
      emit('id-4', [{ entity: 'milestone', action: 'updated' }]);
    });
    await new Promise((r) => setTimeout(r, 600));
    expect(api.fetchMilestone).toHaveBeenCalledTimes(1);
    act(() => release());
    await waitFor(() => expect(api.fetchMilestone).toHaveBeenCalledTimes(2));
  });
});
