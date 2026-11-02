// spec-599 t-4 — an archived milestone's page, and Archive / Restore from the page (dec-4, dec-5).
//
//   ac-9  an archived milestone's page renders: the normal page at the stage it was archived
//         in, read-only (no Edit, ⋯ menu, drag, Start, Move to Sign off, Pause or Reopen),
//         under a one-line "Archived [date] by [person]: [reason]" banner with Restore. The
//         stage bar still opens every stage reached. In progress: no countdown pill, the
//         Target tile reads the server's "Archived n days before target".
//   ac-1  a live milestone is archived from the page header's ⋯ menu with a reason, and an
//         archived one is restored from its banner with a reason; the page is live again.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MilestoneArchive, MilestoneBurnup, MilestoneDetail } from '../api/milestones';
import { memberSpec, milestoneDetail, milestoneDone, milestoneSignOff } from '../test/milestoneFixtures';
import { leftover, signOffIssue } from '../test/signOffFixtures';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-599/acs/ac-${n}`;

const api = vi.hoisted(() => ({
  fetchMilestone: vi.fn(),
  fetchMilestoneBurnup: vi.fn(),
  fetchMilestoneHistory: vi.fn(),
  searchSpecsForMilestone: vi.fn(),
  archiveMilestone: vi.fn(),
  restoreMilestone: vi.fn(),
  unpauseMilestone: vi.fn(),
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
  useAuth: () => ({ token: 't', user: { id: 'u-ada', name: 'Ada Quill', email: 'ada@example.test' } }),
}));
vi.mock('../components/ChatContext', () => ({ useChat: () => ({ addContextChip: () => {} }) }));
vi.mock('../components/milestones/useMemexAdmin', () => ({
  useMemexAdmin: () => ({ isOrgAdmin: false, settingsHref: null }),
}));
vi.mock('../api/org', () => ({ listTeamMembersApi: vi.fn().mockResolvedValue([]) }));

import { MilestonePage } from './MilestonePage';
import { HeaderSlotProvider, useHeaderSlotContent } from '../components/HeaderSlot';

function HeaderBar() {
  return <div data-testid="doc-header-slot">{useHeaderSlotContent()}</div>;
}

function renderPage(handle = 'ms-4') {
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

// Made-up people (std-31).
const ARCHIVE: MilestoneArchive = {
  at: '2026-10-30T09:00:00.000Z',
  byName: 'Mira Holt',
  reason: 'Dropped for now',
  text: 'Archived 30 Oct by Mira Holt: Dropped for now',
};

function inProgress(overrides: Partial<MilestoneDetail> = {}): MilestoneDetail {
  return milestoneDetail({
    stage: 'in_progress',
    startedAt: '2026-10-14T09:00:00.000Z',
    targetDate: '2026-11-15',
    targetLabel: 'Due 15 Nov',
    statusText: '13 days to target',
    specs: [memberSpec(11, 'build'), memberSpec(12, 'done'), memberSpec(13, 'draft')],
    facts: {
      ...milestoneDetail().facts,
      target: { targetDate: '2026-11-15', daysToTarget: 13, daysText: '13 days to target', label: 'Due 15 Nov' },
    },
    ...overrides,
  });
}

const archived = (overrides: Partial<MilestoneDetail> = {}) =>
  inProgress({ archivedAt: ARCHIVE.at, archived: ARCHIVE, ...overrides });

function burnup(overrides: Partial<MilestoneBurnup> = {}): MilestoneBurnup {
  return {
    handle: 'ms-4',
    stage: 'in_progress',
    startedAt: '2026-10-14T09:00:00.000Z',
    doneAt: null,
    until: ARCHIVE.at,
    archived: {
      at: ARCHIVE.at,
      date: '2026-10-30',
      byName: 'Mira Holt',
      reason: 'Dropped for now',
      daysBeforeTarget: 16,
      targetText: 'Archived 16 days before target',
    },
    range: { start: '2026-10-14', end: '2026-11-15', today: '2026-11-02' },
    originalPlan: { date: '2026-10-14', specCount: 3, targetDate: '2026-11-15' },
    target: { date: '2026-11-15', daysToTarget: 13 },
    points: [{ date: '2026-10-14', inScope: 3, reachedVerify: 0, done: 0 }],
    current: { inScope: 3, reachedVerify: 1, done: 1 },
    empty: false,
    drops: [],
    pauses: [],
    ...overrides,
  };
}

const banner = () => screen.getByTestId('milestone-archived-banner');

/** Every button and menu item inside the stage's view, by accessible name. */
function panelControls(): string[] {
  const panel = document.getElementById('milestone-stage-panel')!;
  return [
    ...within(panel).queryAllByRole('button'),
    ...within(panel).queryAllByRole('menuitem'),
    ...within(panel).queryAllByRole('textbox'),
    ...within(panel).queryAllByRole('searchbox'),
    ...within(panel).queryAllByRole('combobox'),
  ].map((el) => el.getAttribute('aria-label') ?? el.textContent ?? '');
}

/** A started milestone's history entry that still needs a reason (spec-593). */
function pendingEvent(seq: number) {
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    kind: 'spec_left' as const,
    milestoneHandle: 'ms-4',
    specId: `spec-id-${seq}`,
    specHandle: `spec-${seq}`,
    fromValue: null,
    toValue: null,
    reason: null,
    actorUserId: 'u-ada',
    actorName: 'Ada Quill',
    channel: 'rest_ui',
    createdAt: '2026-10-20T12:00:00.000Z',
    reasonAddedByName: null,
    reasonAddedAt: null,
    reasonAddedChannel: null,
    pending: true,
    specLinkable: true,
  };
}

const NEED = [
  { id: 'sec-1', seq: 1, position: 1, sectionType: 'problem', title: 'Problem', description: null, content: 'Teams lose track.' },
];
const REFERENCES = [{ kind: 'link' as const, label: 'Research notes', url: 'https://example.test/notes' }];

/**
 * What an archived page's stage view may still offer: reading aids only, nothing that writes.
 * In progress keeps Scope changes' history filter; Sign off keeps the Scope changes disclosure.
 */
const READ_ONLY_CONTROLS: Record<'plan' | 'in_progress' | 'sign_off', string[]> = {
  plan: [],
  in_progress: ['All changes', 'Needs a reason (1)'],
  sign_off: ['Scope changes'],
};

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  access.canWrite = true;
  api.searchSpecsForMilestone.mockResolvedValue([]);
  api.fetchMilestoneHistory.mockResolvedValue({ events: [], page: 1, pageSize: 20, total: 0, pageCount: 1, hasMore: false });
  api.fetchMilestoneBurnup.mockResolvedValue(burnup());
});

// ── the archived page (ac-9) ────────────────────────────────────────────────

describe('spec-599 t-4: an archived milestone opens read-only at its stage', () => {
  it('renders the page with the one-line Archived banner and Restore above it (ac-9)', async () => {
    tagAc(AC(9));
    api.fetchMilestone.mockResolvedValue(archived());
    renderPage();
    expect(await screen.findByTestId('milestone-archived-banner')).toHaveTextContent(
      'Archived 30 Oct by Mira Holt: Dropped for now',
    );
    expect(within(banner()).getByText('Archived').tagName).toBe('STRONG');
    expect(within(banner()).getByRole('button', { name: 'Restore' })).toBeInTheDocument();
    // The banner sits above the header.
    const header = screen.getByTestId('milestone-header');
    expect(banner().compareDocumentPosition(header) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByTestId('milestone-not-found')).toBeNull();
    expect(screen.getByTestId('milestone-progress-view')).toBeInTheDocument();
  });

  it('offers nothing to change: no Edit, ⋯ menu, drag, Move to Sign off, Pause or countdown pill (ac-9)', async () => {
    tagAc(AC(9));
    api.fetchMilestone.mockResolvedValue(archived());
    renderPage();
    await screen.findByTestId('milestone-archived-banner');
    for (const name of ['Change owner', 'Edit assignees', 'Change target date', 'Pause milestone', 'Milestone actions']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect(screen.queryByTestId('milestone-move-to-sign-off')).toBeNull();
    expect(screen.queryByTestId('milestone-header-status')).toBeNull();
    expect(screen.queryAllByRole('button', { name: /^Actions for/ })).toHaveLength(0);
    expect(document.querySelector('[draggable="true"]')).toBeNull();
  });

  it('has no Open on board while archived: an archived tag is a board filter only from Manage Tags (dec-1, ac-9)', async () => {
    tagAc(AC(9));
    api.fetchMilestone.mockResolvedValue(archived());
    renderPage();
    await screen.findByTestId('milestone-archived-banner');
    expect(screen.queryByTestId('milestone-open-on-board')).toBeNull();
  });

  it('In progress: the Target tile reads the server words "Archived n days before target" (ac-9)', async () => {
    tagAc(AC(9));
    api.fetchMilestone.mockResolvedValue(archived());
    renderPage();
    const tile = await screen.findByTestId('milestone-fact-target');
    await waitFor(() =>
      expect(within(tile).getByTestId('milestone-fact-detail')).toHaveTextContent('Archived 16 days before target'),
    );
    expect(within(tile).getByTestId('milestone-fact-value')).toHaveTextContent('Due 15 Nov');
    expect(tile).not.toHaveAttribute('data-overdue');
    expect(api.fetchMilestoneBurnup).toHaveBeenCalledTimes(1);
  });

  it('the stage bar still opens every reached stage, read-only (ac-9)', async () => {
    tagAc(AC(9));
    const user = userEvent.setup();
    api.fetchMilestone.mockResolvedValue(archived());
    renderPage();
    await screen.findByTestId('milestone-archived-banner');
    const bar = screen.getByRole('tablist', { name: 'Milestone stage' });
    expect(within(bar).getByRole('tab', { name: /Sign off/ })).toBeDisabled();
    await user.click(within(bar).getByRole('tab', { name: /Plan/ }));
    expect(await screen.findByTestId('milestone-plan-view')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start milestone' })).toBeNull();
    expect(screen.queryByRole('button', { name: '+ Add milestone AC' })).toBeNull();
    expect(screen.getByTestId('milestone-archived-banner')).toBeInTheDocument();
  });

  it('archived in Plan: the Plan view, with no Start (ac-9)', async () => {
    tagAc(AC(9));
    api.fetchMilestone.mockResolvedValue(
      milestoneDetail({ archivedAt: ARCHIVE.at, archived: ARCHIVE, startBlockers: [] }),
    );
    renderPage();
    await screen.findByTestId('milestone-archived-banner');
    expect(screen.getByTestId('milestone-plan-view')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start milestone' })).toBeNull();
    expect(api.fetchMilestoneBurnup).not.toHaveBeenCalled();
  });

  it('archived in Sign off: no countdown pill, no reasons banner, no leftover, issue or Mark done acts (ac-9)', async () => {
    tagAc(AC(9));
    const signOff = milestoneSignOff({
      leftovers: [leftover(12, 'build'), leftover(11, 'verify')],
      issues: [signOffIssue(2, 'spec-11', 'verify')],
      nothingLeftText: null,
    });
    api.fetchMilestone.mockResolvedValue(archived({ stage: 'sign_off', signOff, pendingReasonCount: 2 }));
    renderPage();
    await screen.findByTestId('milestone-archived-banner');
    expect(screen.getByTestId('signoff-leftover-spec-12')).toBeInTheDocument();
    expect(screen.queryByTestId('milestone-header-status')).toBeNull();
    expect(screen.queryByTestId('milestone-reasons-banner')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mark milestone done' })).toBeNull();
    expect(screen.queryByRole('button', { name: "Won't do: spec-12" })).toBeNull();
    expect(screen.queryByRole('button', { name: /Back to In progress/ })).toBeNull();
    expect(panelControls()).toEqual(READ_ONLY_CONTROLS.sign_off);
  });

  it('archived in Plan: no need Edit or chips, no Add reference, no agent handoff, no Spec search, no Start box (ac-9)', async () => {
    tagAc(AC(9));
    api.fetchMilestone.mockResolvedValue(
      milestoneDetail({ archivedAt: ARCHIVE.at, archived: ARCHIVE, sections: NEED, references: REFERENCES }),
    );
    renderPage();
    await screen.findByTestId('milestone-archived-banner');
    expect(screen.getByText('Teams lose track.')).toBeInTheDocument();
    expect(screen.getByText('Research notes')).toBeInTheDocument();
    expect(screen.queryByTestId('milestone-agent-handoff')).toBeNull();
    expect(screen.queryByTestId('milestone-start-box')).toBeNull();
    expect(screen.queryByText(/Ready to start/)).toBeNull();
    expect(screen.queryByText('Records the plan as it stands. Nothing is built or run.')).toBeNull();
    expect(panelControls()).toEqual(READ_ONLY_CONTROLS.plan);
  });

  it('archived In progress: no reasons banner, no advance strip, no Add reason (ac-9)', async () => {
    tagAc(AC(9));
    api.fetchMilestone.mockResolvedValue(
      archived({ pendingReasonCount: 1, history: { events: [pendingEvent(21)], total: 1, remaining: 0 } }),
    );
    renderPage();
    await screen.findByTestId('milestone-archived-banner');
    expect(screen.getByTestId('milestone-scope-change')).toBeInTheDocument();
    expect(screen.queryByTestId('milestone-reasons-banner')).toBeNull();
    expect(screen.queryByTestId('milestone-advance-strip')).toBeNull();
    expect(screen.queryByRole('button', { name: /Add reason/ })).toBeNull();
    expect(panelControls()).toEqual(READ_ONLY_CONTROLS.in_progress);
  });

  it('archived in Sign off, opened at In progress: the Target tile reads the burn-up, with no chart (ac-9)', async () => {
    tagAc(AC(9));
    const user = userEvent.setup();
    api.fetchMilestone.mockResolvedValue(archived({ stage: 'sign_off', signOff: milestoneSignOff() }));
    renderPage();
    await screen.findByTestId('milestone-archived-banner');
    await user.click(within(screen.getByRole('tablist', { name: 'Milestone stage' })).getByRole('tab', { name: /In progress/ }));
    const tile = await screen.findByTestId('milestone-fact-target');
    await waitFor(() =>
      expect(within(tile).getByTestId('milestone-fact-detail')).toHaveTextContent('Archived 16 days before target'),
    );
    expect(screen.queryByTestId('milestone-burnup')).toBeNull();
    expect(api.fetchMilestoneBurnup).toHaveBeenCalledTimes(1);
  });

  it('the Target tile offers Try again when its burn-up read fails, and recovers (ac-9)', async () => {
    tagAc(AC(9));
    const user = userEvent.setup();
    api.fetchMilestoneBurnup.mockReset();
    api.fetchMilestoneBurnup.mockRejectedValueOnce(new Error('Network down')).mockResolvedValue(burnup());
    api.fetchMilestone.mockResolvedValue(archived());
    renderPage();
    const retry = await screen.findByTestId('milestone-fact-target-retry');
    expect(retry).toHaveTextContent("Couldn't read how it stood against the target.");
    await user.click(within(retry).getByRole('button', { name: 'Try again' }));
    const tile = screen.getByTestId('milestone-fact-target');
    await waitFor(() =>
      expect(within(tile).getByTestId('milestone-fact-detail')).toHaveTextContent('Archived 16 days before target'),
    );
    expect(screen.queryByTestId('milestone-fact-target-retry')).toBeNull();
  });

  it('keeps Unpause for a writer: unpause is never refused (spec-592 dec-5 §3), and no Pause (ac-9)', async () => {
    tagAc(AC(9));
    const user = userEvent.setup();
    const paused = {
      at: '2026-10-25T09:00:00.000Z',
      byName: 'Mira Holt',
      reason: 'Waiting',
      text: 'Paused 25 Oct by Mira Holt: Waiting',
      specs: [],
    };
    api.fetchMilestone.mockResolvedValue(archived({ paused }));
    renderPage();
    await screen.findByTestId('milestone-archived-banner');
    expect(screen.queryByTestId('milestone-pause-button')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Unpause' }));
    expect(screen.getByRole('dialog', { name: /^Unpause ms-4/ })).toBeInTheDocument();
  });

  it('a read-only visitor gets no Unpause on an archived page either', async () => {
    tagAc(AC(9));
    access.canWrite = false;
    const paused = { at: '2026-10-25T09:00:00.000Z', byName: 'Mira Holt', reason: 'Waiting', text: 'Paused 25 Oct by Mira Holt: Waiting', specs: [] };
    api.fetchMilestone.mockResolvedValue(archived({ paused }));
    renderPage();
    await screen.findByTestId('milestone-archived-banner');
    expect(screen.queryByRole('button', { name: 'Unpause' })).toBeNull();
  });

  it('archived when Done: the Done record, with no Reopen (ac-9)', async () => {
    tagAc(AC(9));
    api.fetchMilestone.mockResolvedValue(
      archived({ stage: 'done', doneAt: '2026-10-24T09:00:00.000Z', statusText: 'Done 24 Oct 2026', done: milestoneDone() }),
    );
    renderPage();
    await screen.findByTestId('milestone-archived-banner');
    expect(screen.getByTestId('milestone-done-view')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reopen milestone' })).toBeNull();
  });

  it('a read-only visitor sees the banner without Restore (ac-9)', async () => {
    tagAc(AC(9));
    access.canWrite = false;
    api.fetchMilestone.mockResolvedValue(archived());
    renderPage();
    await screen.findByTestId('milestone-archived-banner');
    expect(within(banner()).queryByRole('button', { name: 'Restore' })).toBeNull();
  });
});

// ── the archive and restore dialogs while sending ───────────────────────────

describe('spec-599 t-4: the dialog stays while its act is in flight', () => {
  it('disables Cancel and ignores Esc until the restore answers', async () => {
    tagAc(AC(1));
    const user = userEvent.setup();
    let answer: (v: unknown) => void = () => {};
    api.restoreMilestone.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    api.fetchMilestone.mockResolvedValueOnce(archived()).mockResolvedValue(inProgress());
    renderPage();
    await screen.findByTestId('milestone-archived-banner');
    await user.click(within(banner()).getByRole('button', { name: 'Restore' }));
    const dialog = screen.getByRole('dialog', { name: 'Restore ms-4: Spring launch' });
    await user.type(within(dialog).getByLabelText('Reason'), 'Back');
    await user.click(within(dialog).getByRole('button', { name: 'Restore milestone' }));
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog', { name: 'Restore ms-4: Spring launch' })).toBeInTheDocument();
    answer({ id: 'id-4', handle: 'ms-4', stage: 'in_progress', rankKey: 'z', position: 5, tagId: 'tag-4' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

// ── restore from the banner, archive from the header (ac-1) ─────────────────

describe('spec-599 t-4: Restore and Archive from the milestone page', () => {
  it('Restore opens "Restore ms-N: [title]", restores with the reason, and the page is live again (ac-1)', async () => {
    tagAc(AC(1));
    tagAc(AC(9));
    const user = userEvent.setup();
    api.fetchMilestone.mockResolvedValueOnce(archived()).mockResolvedValue(inProgress());
    api.restoreMilestone.mockResolvedValueOnce({ id: 'id-4', handle: 'ms-4', stage: 'in_progress', rankKey: 'z', position: 5, tagId: 'tag-4' });
    renderPage();
    await screen.findByTestId('milestone-archived-banner');

    await user.click(within(banner()).getByRole('button', { name: 'Restore' }));
    const dialog = screen.getByRole('dialog', { name: 'Restore ms-4: Spring launch' });
    expect(within(dialog).getByTestId('milestone-restore-text')).toHaveTextContent(
      'It comes back In progress, at the bottom of the Milestones list, with its tag milestone::spring-launch.',
    );
    await user.type(within(dialog).getByLabelText('Reason'), 'Back on the roadmap');
    await user.click(within(dialog).getByRole('button', { name: 'Restore milestone' }));
    expect(api.restoreMilestone).toHaveBeenCalledWith('ms-4', 'Back on the roadmap');

    await waitFor(() => expect(screen.queryByTestId('milestone-archived-banner')).toBeNull(), { timeout: 3000 });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Change owner' })).toBeInTheDocument());
    expect(screen.getByTestId('milestone-header-status')).toHaveTextContent('13 days to target');
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Spring launch' })).toHaveFocus());
    // Live again: Open on board is back.
    expect(screen.getByTestId('milestone-open-on-board')).toBeInTheDocument();
  });

  it('Restore on a Done milestone says it comes back on the Done tab (ac-1)', async () => {
    tagAc(AC(1));
    const user = userEvent.setup();
    api.fetchMilestone.mockResolvedValue(
      archived({ stage: 'done', doneAt: '2026-10-24T09:00:00.000Z', statusText: 'Done 24 Oct 2026', done: milestoneDone() }),
    );
    renderPage();
    await screen.findByTestId('milestone-archived-banner');
    await user.click(within(banner()).getByRole('button', { name: 'Restore' }));
    expect(screen.getByTestId('milestone-restore-text')).toHaveTextContent(
      'It comes back Done, on the Done tab, with its tag milestone::spring-launch.',
    );
  });

  it("archives from the header's ⋯ menu: the Done copy for a Done milestone, then the archived page (ac-1)", async () => {
    tagAc(AC(1));
    const user = userEvent.setup();
    const done = milestoneDetail({
      stage: 'done',
      doneAt: '2026-10-24T09:00:00.000Z',
      statusText: 'Done 24 Oct 2026',
      specs: [memberSpec(11, 'done'), memberSpec(12, 'done')],
      done: milestoneDone(),
    });
    api.fetchMilestone.mockResolvedValueOnce(done).mockResolvedValue({ ...done, archivedAt: ARCHIVE.at, archived: ARCHIVE });
    api.archiveMilestone.mockResolvedValueOnce({ id: 'id-4', handle: 'ms-4', archivedAt: ARCHIVE.at });
    renderPage();
    await screen.findByTestId('milestone-done-view');

    await user.click(screen.getByRole('button', { name: 'Milestone actions' }));
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Archive']);
    await user.click(screen.getByRole('menuitem', { name: 'Archive' }));
    const dialog = screen.getByRole('dialog', { name: 'Archive ms-4: Spring launch' });
    expect(within(dialog).getByTestId('milestone-archive-text')).toHaveTextContent(
      'It leaves the Milestones page, and its tag milestone::spring-launch is archived with it. Its 2 Specs keep the tag. Nothing is deleted.',
    );
    expect(within(dialog).queryByTestId('milestone-archive-not-done')).toBeNull();

    await user.type(within(dialog).getByLabelText('Reason'), 'Finished and reviewed');
    await user.click(within(dialog).getByRole('button', { name: 'Archive milestone' }));
    expect(api.archiveMilestone).toHaveBeenCalledWith('ms-4', 'Finished and reviewed');

    // The page stays, now archived: the banner shows and takes focus, with Restore in it.
    const shown = await screen.findByTestId('milestone-archived-banner', {}, { timeout: 2000 });
    await waitFor(() => expect(shown).toHaveFocus());
    expect(screen.queryByRole('button', { name: 'Milestone actions' })).toBeNull();
  });

  it('a milestone not Done: the dialog adds how many Specs are not Done (ac-1)', async () => {
    tagAc(AC(1));
    const user = userEvent.setup();
    api.fetchMilestone.mockResolvedValue(inProgress());
    renderPage();
    await screen.findByTestId('milestone-progress-view');
    await user.click(screen.getByRole('button', { name: 'Milestone actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Archive' }));
    const dialog = screen.getByRole('dialog', { name: 'Archive ms-4: Spring launch' });
    expect(within(dialog).getByTestId('milestone-archive-text')).toHaveTextContent('Its 3 Specs keep the tag.');
    expect(within(dialog).getByTestId('milestone-archive-not-done')).toHaveTextContent(
      "2 of its 3 Specs aren't Done. They stay on the board in their phase.",
    );
  });

  it('a read-only visitor gets no ⋯ menu in the header', async () => {
    tagAc(AC(9));
    access.canWrite = false;
    api.fetchMilestone.mockResolvedValue(inProgress());
    renderPage();
    await screen.findByTestId('milestone-progress-view');
    expect(screen.queryByRole('button', { name: 'Milestone actions' })).toBeNull();
  });
});
