// spec-589 t-9 (dec-2, ac-3, ac-11) — the new-design Spec page (useNewDesign) shows the
// pause and why through the shared SpecTitleBanners, and offers Pause… / Unpause… to
// writers only. Its twin for the tabbed page is DocDocument.paused.spec-589.test.tsx:
// both Spec pages must agree (the spec-535/521 "both Spec pages share" rule).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { SpecViewModel, SpecViewState } from './specViewModel';

const AC = 'mindset-prod/memex-building-itself/specs/spec-589/acs';

const state = vi.hoisted(() => ({ current: null as unknown as SpecViewState, reload: vi.fn() }));
vi.mock('./specViewModel', async (orig) => ({
  ...(await orig<typeof import('./specViewModel')>()),
  useSpecViewModel: () => ({ ...state.current, reload: state.reload }),
}));
vi.mock('../components/BylineAssignees', () => ({ BylineAssignees: () => <span>+ Assign</span> }));
vi.mock('../components/TagPicker', () => ({ TagPicker: () => <span>+ Tag</span> }));
vi.mock('../components/BylineSensitive', () => ({ BylineSensitive: () => <span>Sensitive</span> }));
vi.mock('../hooks/useOrgScaffoldBlocks', () => ({ useOrgScaffoldBlocks: () => [] }));
const access = vi.hoisted(() => ({ canWrite: true }));
vi.mock('../hooks/useMemexAccess', () => ({ useMemexAccess: () => ({ canWrite: access.canWrite }) }));
vi.mock('../hooks/usePresence', () => ({ usePresence: () => ({ rows: [] }) }));
vi.mock('../hooks/usePresenceHeartbeat', () => ({ usePresenceHeartbeat: () => {} }));
vi.mock('../hooks/useDocRole', () => ({ useDocRole: () => ({ myRole: 'editor', loading: false }) }));
vi.mock('../hooks/useSwitchPosture', () => ({ useSwitchPosture: () => vi.fn() }));
const chat = vi.hoisted(() => ({
  addContextChip: vi.fn(), setDocId: vi.fn(), setDoc: vi.fn(), setNextStep: vi.fn(), setOpenCommentCount: vi.fn(),
  setSpecMapNavigation: vi.fn(),
  scaffoldNav: null as null | { target: { surface?: string; ref?: string }; seq: number },
}));
vi.mock('../components/ChatContext', () => ({ useChat: () => chat }));
vi.mock('../components/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', name: 'Tester' } }) }));
vi.mock('../components/insights/StatsView', () => ({ StatsView: () => <div data-testid="spec-stats-view" /> }));
const api = vi.hoisted(() => ({
  pauseDoc: vi.fn(async () => undefined),
  unpauseDoc: vi.fn(async () => undefined),
}));
vi.mock('../api/client', async (orig) => ({
  ...(await orig<typeof import('../api/client')>()),
  fetchDocAssignees: vi.fn(async () => []),
  pauseDoc: api.pauseDoc,
  unpauseDoc: api.unpauseDoc,
}));

import { SpecMapPage } from './SpecMapPage';

const REASON = `Waiting on the platform team to land the new queue. ${'y'.repeat(200)} END`;

function model(paused: boolean): SpecViewModel {
  return {
    doc: {
      id: 'doc', handle: 'spec-7', title: 'A Spec', docType: 'spec', status: 'build',
      createdAt: '2026-09-01T00:00:00Z', tags: [],
      ...(paused
        ? {
            pausedAt: '2026-10-20T09:00:00Z',
            pausedLatestAt: '2026-10-21T10:00:00Z',
            pausedByName: 'Robin',
            pauseReason: REASON,
          }
        : { pausedAt: null, pausedLatestAt: null, pausedByName: null, pauseReason: null }),
    } as unknown as SpecViewModel['doc'],
    sections: [], qaReports: [], decisions: [], acs: [], tasks: [], issues: [],
    commentsByItemId: new Map(), links: [],
  };
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/ns/mx/specs/spec-7']}>
      <Routes>
        <Route path="/:namespace/:memex/specs/:id" element={<SpecMapPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  access.canWrite = true;
  state.reload.mockReset();
  api.pauseDoc.mockClear();
  api.unpauseDoc.mockClear();
});

describe('spec-589 t-9: the new Spec page shows the pause and why', () => {
  it('a paused Spec shows the paused banner with the full reason (ac-3, ac-11)', () => {
    tagAc(`${AC}/ac-3`);
    tagAc(`${AC}/ac-11`);
    state.current = { status: 'ready', model: model(true) };
    renderPage();
    const banner = screen.getByTestId('spec-paused-banner');
    expect(banner.textContent).toContain(`Paused by Robin on 21 Oct 2026: ${REASON}`);
  });

  it('a writer unpauses from the banner and the page reloads (ac-11)', async () => {
    tagAc(`${AC}/ac-11`);
    state.current = { status: 'ready', model: model(true) };
    renderPage();
    // Pause… is not offered on a Spec that is already paused.
    expect(screen.queryByRole('button', { name: 'Pause…' })).toBeNull();
    fireEvent.click(within(screen.getByTestId('spec-paused-banner')).getByRole('button', { name: 'Unpause…' }));
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Unblocked' } });
    fireEvent.click(screen.getByRole('button', { name: 'Unpause' }));
    await waitFor(() => expect(api.unpauseDoc).toHaveBeenCalledWith('doc', 'Unblocked'));
    await waitFor(() => expect(state.reload).toHaveBeenCalled());
  });

  it('a writer pauses an unpaused Spec from the byline and the page reloads (ac-11)', async () => {
    tagAc(`${AC}/ac-11`);
    state.current = { status: 'ready', model: model(false) };
    renderPage();
    expect(screen.queryByTestId('spec-paused-banner')).toBeNull();
    fireEvent.click(within(screen.getByTestId('spec-byline')).getByRole('button', { name: 'Pause…' }));
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Reprioritised' } });
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(api.pauseDoc).toHaveBeenCalledWith('doc', 'Reprioritised'));
    await waitFor(() => expect(state.reload).toHaveBeenCalled());
  });

  it('a read-only reader sees the pause but neither action (ac-3, ac-11)', () => {
    tagAc(`${AC}/ac-3`);
    tagAc(`${AC}/ac-11`);
    access.canWrite = false;
    state.current = { status: 'ready', model: model(true) };
    renderPage();
    expect(screen.getByTestId('spec-paused-banner').textContent).toContain(REASON);
    expect(screen.queryByRole('button', { name: 'Unpause…' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pause…' })).toBeNull();
  });

  it('a read-only reader of an unpaused Spec is offered no Pause… (ac-11)', () => {
    tagAc(`${AC}/ac-11`);
    access.canWrite = false;
    state.current = { status: 'ready', model: model(false) };
    renderPage();
    expect(screen.queryByRole('button', { name: 'Pause…' })).toBeNull();
  });
});
