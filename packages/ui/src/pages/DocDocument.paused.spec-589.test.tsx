// spec-589 t-9 (dec-2, ac-3, ac-11) — the tabbed Spec page shows the pause and why
// through the shared SpecTitleBanners, and offers Pause… / Unpause… to writers only.
// Its twin for the new-design page is SpecMapPage.paused.spec-589.test.tsx: both Spec
// pages must agree (the spec-535/521 "both Spec pages share" rule).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { DocWithGraph } from '../api/types';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-589/acs/ac-${n}`;

vi.mock('../components/SectionCard', () => ({ SectionCard: () => <div data-testid="section-card" /> }));
vi.mock('../components/AllComments', () => ({ AllComments: () => <div data-testid="all-comments" /> }));
vi.mock('../components/DecisionPanel', () => ({ DecisionPanel: () => <div data-testid="decision-panel" /> }));
vi.mock('../components/AcPanel', () => ({ AcPanel: () => <div data-testid="ac-panel" /> }));
vi.mock('../components/TaskPanel', () => ({ TaskPanel: () => <div data-testid="task-panel" /> }));
vi.mock('../components/IssuePanel', () => ({ IssuePanel: () => <div data-testid="issue-panel" /> }));
vi.mock('../components/DocOutline', () => ({ DocOutline: () => <div data-testid="doc-outline" /> }));
vi.mock('../components/TagPicker', () => ({ TagPicker: () => null }));
vi.mock('../components/BylineAssignees', () => ({ BylineAssignees: () => <div data-testid="byline-assignees" /> }));
vi.mock('../components/BylineSensitive', () => ({ BylineSensitive: () => <span>Sensitive</span> }));
vi.mock('../components/DoneSummary', () => ({ DoneSummary: () => <div data-testid="done-summary" /> }));

const access = vi.hoisted(() => ({ canWrite: true }));
vi.mock('../hooks/useMemexAccess', () => ({
  useMemexAccess: () => ({ canWrite: access.canWrite, isReadOnly: !access.canWrite }),
}));
vi.mock('../hooks/useDocRole', () => ({
  useDocRole: () => ({ myRole: 'editor', editors: [], loading: false, refetch: vi.fn() }),
}));
vi.mock('../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => {} }));
vi.mock('../hooks/useOrgScaffoldBlocks', () => ({ useOrgScaffoldBlocks: () => [] }));

const chat = { setDocId: vi.fn(), setDoc: vi.fn(), setOpenCommentCount: vi.fn(), sendMessage: vi.fn() };
vi.mock('../components/ChatContext', () => ({ useChat: () => chat }));

const REASON = `Waiting on the platform team to land the new queue. ${'z'.repeat(200)} END`;

const server = vi.hoisted(() => ({ paused: true, archived: false }));

function makeDoc(): DocWithGraph {
  return {
    id: 'doc-uuid',
    handle: 'spec-589',
    title: 'A paused Spec',
    docType: 'spec',
    status: 'specify',
    creator: { name: 'Wic', email: 'wic@example.com' },
    createdAt: '2026-06-01T00:00:00Z',
    statusChangedAt: '2026-06-04T00:00:00Z',
    narrativeLastConsolidatedAt: null,
    sections: [{ id: 's-1', seq: 1, title: 'Overview', body: 'x' }],
    decisions: [],
    tasks: [],
    tags: [],
    archivedAt: server.archived ? '2026-10-01T00:00:00Z' : null,
    ...(server.paused
      ? {
          pausedAt: '2026-10-20T09:00:00Z',
          pausedLatestAt: '2026-10-21T10:00:00Z',
          pausedByName: 'Robin',
          pauseReason: REASON,
        }
      : { pausedAt: null, pausedLatestAt: null, pausedByName: null, pauseReason: null }),
  } as unknown as DocWithGraph;
}

const api = vi.hoisted(() => ({
  fetchDoc: vi.fn(),
  pauseDoc: vi.fn(async () => undefined),
  unpauseDoc: vi.fn(async () => undefined),
}));
vi.mock('../api/client', () => ({
  NotFoundError: class NotFoundError extends Error {},
  fetchDoc: api.fetchDoc,
  fetchDocComments: () => Promise.resolve({ sections: [], decisions: [], tasks: [] }),
  fetchAcsForBrief: () => Promise.resolve([]),
  fetchIssues: () => Promise.resolve([]),
  fetchDocAssignees: () => Promise.resolve([]),
  archiveDoc: vi.fn(),
  updateDocStatus: vi.fn(),
  promoteToEditor: vi.fn(),
  demoteToReviewer: vi.fn(),
  pauseDoc: api.pauseDoc,
  unpauseDoc: api.unpauseDoc,
}));

import { DocDocument } from './DocDocument';
import { HeaderSlotProvider } from '../components/HeaderSlot';

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/n/m/specs/spec-589']}>
      <HeaderSlotProvider>
        <Routes>
          <Route path="/:ns/:mx/specs/:id" element={<DocDocument />} />
        </Routes>
      </HeaderSlotProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  access.canWrite = true;
  server.paused = true;
  server.archived = false;
  api.fetchDoc.mockImplementation(() => Promise.resolve(makeDoc()));
});

describe('spec-589 t-9: the tabbed Spec page shows the pause and why', () => {
  it('a paused Spec shows the paused banner with the full reason (ac-3, ac-11)', async () => {
    tagAc(AC(3));
    tagAc(AC(11));
    renderPage();
    const banner = await screen.findByTestId('spec-paused-banner');
    expect(banner.textContent).toContain(`Paused by Robin on 21 Oct 2026: ${REASON}`);
  });

  it('a writer unpauses from the banner and the page shows the Spec unpaused (ac-11)', async () => {
    tagAc(AC(11));
    renderPage();
    const banner = await screen.findByTestId('spec-paused-banner');
    expect(screen.queryByRole('button', { name: 'Pause…' })).toBeNull();
    fireEvent.click(within(banner).getByRole('button', { name: 'Unpause…' }));
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Unblocked' } });
    server.paused = false;
    fireEvent.click(screen.getByRole('button', { name: 'Unpause' }));
    await waitFor(() => expect(api.unpauseDoc).toHaveBeenCalledWith('doc-uuid', 'Unblocked'));
    await waitFor(() => expect(screen.queryByTestId('spec-paused-banner')).toBeNull());
    // a11y: the act is announced, and focus lands on the control that replaced the
    // one that went away.
    const pause = screen.getByRole('button', { name: 'Pause…' });
    await waitFor(() => expect(document.activeElement).toBe(pause));
    expect(screen.getByTestId('spec-pause-announcer').textContent).toBe('Spec unpaused');
  });

  it('a writer pauses an unpaused Spec from the byline and the banner appears (ac-11)', async () => {
    tagAc(AC(11));
    server.paused = false;
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Pause…' }));
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: REASON } });
    server.paused = true;
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(api.pauseDoc).toHaveBeenCalledWith('doc-uuid', REASON));
    const banner = await screen.findByTestId('spec-paused-banner');
    expect(banner.textContent).toContain(REASON);
    const unpause = within(banner).getByRole('button', { name: 'Unpause…' });
    await waitFor(() => expect(document.activeElement).toBe(unpause));
    expect(screen.getByTestId('spec-pause-announcer').textContent).toBe('Spec paused');
  });

  it('an archived Spec offers no Pause… (pausing it is refused until it is restored) (ac-11)', async () => {
    tagAc(AC(11));
    server.paused = false;
    server.archived = true;
    renderPage();
    await screen.findByTestId('spec-pause-announcer');
    await waitFor(() => expect(api.fetchDoc).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Pause…' })).toBeNull();
  });

  it('a read-only reader sees the pause but neither action (ac-3, ac-11)', async () => {
    tagAc(AC(3));
    tagAc(AC(11));
    access.canWrite = false;
    renderPage();
    expect((await screen.findByTestId('spec-paused-banner')).textContent).toContain(REASON);
    expect(screen.queryByRole('button', { name: 'Unpause…' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pause…' })).toBeNull();
  });
});
