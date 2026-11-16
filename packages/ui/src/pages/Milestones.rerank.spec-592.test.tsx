// spec-592 t-10 — the re-rank follow-up on the Milestones page (Design & UX § The re-rank
// follow-up).
//
//   ac-4   after a milestone is re-ranked the page says its Specs have not moved and
//          offers a copy-ready prompt that asks an agent to reorder the boards to match.
//   ac-25  that offer appears only after a re-rank that changed the order, and carries the
//          moved milestone's canonical ref and the position the server reports.
//
// The note's own wiring (the shared PromptButton, by id) is asserted beside it, in
// components/milestones/list/RerankNote.spec-592.test.tsx.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MilestoneListItem, MilestonePerson } from '../api/milestones';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-592/acs/ac-${n}`;

// ── mocks (as the spec-590 page suite) ──────────────────────────────────────

const listItems = vi.hoisted(() => vi.fn());
const api = vi.hoisted(() => ({ rankMilestone: vi.fn(), createMilestone: vi.fn() }));
vi.mock('../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/milestones')>();
  return {
    ...actual,
    ...api,
    fetchMilestoneList: async () => ({ stage: null, items: await listItems(), doneCount: 0, archivedCount: 0 }),
  };
});

vi.mock('../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => {} }));
vi.mock('../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn() }) }));
vi.mock('../hooks/useOrgScaffoldBlocks', () => ({ useOrgScaffoldBlocks: () => [] }));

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

function item(n: number, title: string): MilestoneListItem {
  return {
    id: `id-${n}`,
    handle: `ms-${n}`,
    title,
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
    doneAt: null,
    done: null,
    paused: null,
    unpausedSpecs: [],
    pendingReasonCount: 0,
  };
}

const three = () => [item(1, 'Northwind launch'), item(2, 'Harbour billing'), item(3, 'Quarry search')];
const ranked = (handle: string, from: number, to: number) => ({ id: `id-${handle}`, handle, rankKey: 'a0', from, to });

const OPEN = 'Copy prompt: reorder the boards to match. Paste it into a coding agent connected to Memex.';

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/milestones']}>
      <Routes>
        <Route path="/milestones" element={<Milestones />} />
      </Routes>
    </MemoryRouter>,
  );
}

async function moveToTop(user: ReturnType<typeof userEvent.setup>, title: string) {
  await user.click(screen.getByRole('button', { name: `Actions for ${title}` }));
  await user.click(screen.getByRole('menuitem', { name: 'Move to top' }));
}

let previousPath = '/';
beforeEach(() => {
  vi.clearAllMocks();
  access.canWrite = true;
  // The tenant comes from the address, as on every tenant page.
  previousPath = window.location.pathname;
  window.history.replaceState({}, '', '/acme/launchpad/milestones');
});
afterEach(() => {
  window.history.replaceState({}, '', previousPath);
});

describe('spec-592 t-10: the re-rank follow-up on the page', () => {
  it('after a move that changed the order, the note offers the reorder prompt for that milestone and position (ac-4, ac-25)', async () => {
    tagAc(AC(4));
    tagAc(AC(25));
    const user = userEvent.setup();
    listItems.mockResolvedValue(three());
    api.rankMilestone.mockResolvedValueOnce(ranked('ms-3', 3, 1));
    renderPage();
    await screen.findAllByTestId('milestone-row');
    expect(screen.queryByRole('button', { name: OPEN })).not.toBeInTheDocument();

    await moveToTop(user, 'Quarry search');

    const note = await screen.findByTestId('milestones-rerank-note');
    expect(note).toHaveTextContent('Only ms-3 moved. Its Specs keep their places on the boards.');
    expect(note).toHaveTextContent('Paste it into a coding agent connected to Memex.');

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await user.click(within(note).getByRole('button', { name: OPEN }));
    const dialog = await screen.findByRole('dialog');
    const prompt = dialog.querySelector('pre')!.textContent!;
    expect(prompt).toContain('Memex (acme/launchpad)');
    expect(prompt).toContain('acme/launchpad/milestones/ms-3');
    expect(prompt).toMatch(/moved to priority 1\b/);

    await user.click(within(dialog).getByRole('button', { name: 'Copy prompt' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(prompt));
    expect(within(dialog).getByTestId('copy-confirmation')).toBeInTheDocument();
  });

  it('a rank that changed nothing offers no prompt (ac-25)', async () => {
    tagAc(AC(25));
    const user = userEvent.setup();
    listItems.mockResolvedValue(three());
    api.rankMilestone.mockResolvedValueOnce(ranked('ms-2', 2, 2));
    renderPage();
    await screen.findAllByTestId('milestone-row');

    await moveToTop(user, 'Harbour billing');

    await waitFor(() => expect(listItems).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('milestones-rerank-note')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: OPEN })).not.toBeInTheDocument();
  });

  it('dismissing the note takes the prompt with it (ac-4)', async () => {
    tagAc(AC(4));
    const user = userEvent.setup();
    listItems.mockResolvedValue(three());
    api.rankMilestone.mockResolvedValueOnce(ranked('ms-3', 3, 1));
    renderPage();
    await screen.findAllByTestId('milestone-row');

    await moveToTop(user, 'Quarry search');
    const note = await screen.findByTestId('milestones-rerank-note');
    await user.click(within(note).getByRole('button', { name: 'Dismiss' }));

    expect(screen.queryByTestId('milestones-rerank-note')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: OPEN })).not.toBeInTheDocument();
  });
});
