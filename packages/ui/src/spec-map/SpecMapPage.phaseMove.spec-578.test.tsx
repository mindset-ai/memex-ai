import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { SpecViewModel, SpecViewState } from './specViewModel';

// spec-578 t-19 (dec-18, ac-53): the new Spec page moves the phase as the tabbed page
// does — today's TransitionSentence on the level row, and the phase block's handoff lines.
const AC53 = 'mindset-prod/memex-building-itself/specs/spec-578/acs/ac-53';

const state = vi.hoisted(() => ({ current: null as unknown as SpecViewState, reload: vi.fn() }));
vi.mock('./specViewModel', async (orig) => ({
  ...(await orig<typeof import('./specViewModel')>()),
  useSpecViewModel: () => ({ ...state.current, reload: state.reload }),
}));
vi.mock('../components/BylineAssignees', () => ({ BylineAssignees: () => <span>+ Assign</span> }));
vi.mock('../components/TagPicker', () => ({ TagPicker: () => <span>+ Tag</span> }));
vi.mock('../components/BylineSensitive', () => ({ BylineSensitive: () => <span>Sensitive</span> }));
const access = vi.hoisted(() => ({ canWrite: true, role: 'editor' as 'editor' | 'reviewer' }));
vi.mock('../hooks/useMemexAccess', () => ({ useMemexAccess: () => ({ canWrite: access.canWrite }) }));
vi.mock('../hooks/useDocRole', () => ({ useDocRole: () => ({ myRole: access.role, loading: false }) }));
vi.mock('../hooks/usePresence', () => ({ usePresence: () => ({ rows: [] }) }));
vi.mock('../hooks/usePresenceHeartbeat', () => ({ usePresenceHeartbeat: () => {} }));
vi.mock('../hooks/useSwitchPosture', () => ({ useSwitchPosture: () => vi.fn() }));
vi.mock('../hooks/useOrgScaffoldBlocks', () => ({ useOrgScaffoldBlocks: () => [] }));
const chat = vi.hoisted(() => ({
  addContextChip: vi.fn(), setDocId: vi.fn(), setDoc: vi.fn(), setNextStep: vi.fn(), setOpenCommentCount: vi.fn(),
  setSpecMapNavigation: vi.fn(), scaffoldNav: null,
}));
vi.mock('../components/ChatContext', () => ({ useChat: () => chat }));
vi.mock('../components/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', name: 'Tester' } }) }));
vi.mock('../components/insights/StatsView', () => ({ StatsView: () => <div data-testid="spec-stats-view" /> }));
const api = vi.hoisted(() => ({ updateDocStatus: vi.fn(async () => ({})) }));
vi.mock('../api/client', async (orig) => ({
  ...(await orig<typeof import('../api/client')>()),
  fetchDocAssignees: vi.fn(async () => []),
  updateDocStatus: api.updateDocStatus,
}));

import { SpecMapPage } from './SpecMapPage';

const task = (status: string) => ({ id: `t-${status}`, seq: 1, title: 'A task', status }) as unknown as SpecViewModel['tasks'][number];

function model(status: string, extra: Partial<SpecViewModel> = {}): SpecViewModel {
  return {
    doc: {
      id: 'doc', handle: 'spec-7', title: 'A Spec', docType: 'spec', status,
      createdAt: '2026-09-01T00:00:00Z', tags: [],
    } as unknown as SpecViewModel['doc'],
    sections: [], qaReports: [], decisions: [], acs: [], tasks: [], issues: [],
    commentsByItemId: new Map(), links: [],
    ...extra,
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

const levelBar = () => screen.getByRole('navigation', { name: /phase levels/i });
const level = (name: RegExp) => within(levelBar()).getByRole('button', { name });
const sentence = () => screen.queryByTestId('transition-sentence');

beforeEach(() => {
  state.reload.mockReset();
  api.updateDocStatus.mockClear();
  access.canWrite = true;
  access.role = 'editor';
});

describe('spec-578 ac-53: the new page moves the phase as the tabbed page does', () => {
  it('browsing the next level asks the question; only Yes moves the phase, and the page reloads', async () => {
    tagAc(AC53);
    state.current = { status: 'ready', model: model('build', { tasks: [task('complete')] }) };
    renderPage();
    expect(sentence()).toBeNull();
    fireEvent.click(level(/^verify/i));
    // Choosing the level alone sends nothing (ac-23).
    expect(api.updateDocStatus).not.toHaveBeenCalled();
    const line = within(screen.getByTestId('level-row')).getByTestId('transition-sentence');
    expect(line).toHaveTextContent('Are you sure you want to move this spec to Verify?');
    fireEvent.click(within(line).getByRole('button', { name: 'Yes' }));
    await waitFor(() => expect(api.updateDocStatus).toHaveBeenCalledTimes(1));
    expect(api.updateDocStatus).toHaveBeenCalledWith('doc', 'verify');
    await waitFor(() => expect(state.reload).toHaveBeenCalled());
  });

  it('No returns the view to the phase\'s own level and sends nothing', () => {
    tagAc(AC53);
    state.current = { status: 'ready', model: model('build', { tasks: [task('complete')] }) };
    renderPage();
    fireEvent.click(level(/^verify/i));
    fireEvent.click(within(sentence()!).getByRole('button', { name: 'No' }));
    expect(level(/^build/i)).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('lens-build')).toBeInTheDocument();
    expect(sentence()).toBeNull();
    expect(api.updateDocStatus).not.toHaveBeenCalled();
  });

  it('a blocked forward move states what blocks it and asks "Move this spec anyway?", in place of the gate line', () => {
    tagAc(AC53);
    state.current = { status: 'ready', model: model('build', { tasks: [task('in_progress')] }) };
    renderPage();
    expect(screen.getByTestId('phase-directive')).toBeInTheDocument();
    fireEvent.click(level(/^verify/i));
    expect(sentence()).toHaveTextContent(/1 Task must be completed before Verify\. Move this spec anyway\?/);
    expect(screen.queryByTestId('phase-directive')).toBeNull();
  });

  it('a backward level offers the move back', () => {
    tagAc(AC53);
    state.current = { status: 'ready', model: model('build', { tasks: [task('complete')] }) };
    renderPage();
    fireEvent.click(level(/^specify/i));
    expect(sentence()).toHaveTextContent('Do you want to move this spec back to Specify?');
  });

  it('a draft Spec offers its publish to Specify on the Specify level', async () => {
    tagAc(AC53);
    state.current = { status: 'ready', model: model('draft') };
    renderPage();
    expect(sentence()).toHaveTextContent('Do you wish to move this spec to Specify?');
    fireEvent.click(within(sentence()!).getByRole('button', { name: 'Yes' }));
    await waitFor(() => expect(api.updateDocStatus).toHaveBeenCalledWith('doc', 'specify'));
  });

  it('the phase\'s own level and Stats offer no move; the gate line stays', () => {
    tagAc(AC53);
    state.current = { status: 'ready', model: model('build', { tasks: [task('in_progress')] }) };
    renderPage();
    expect(sentence()).toBeNull();
    fireEvent.click(level(/^stats/i));
    expect(sentence()).toBeNull();
    expect(screen.getByTestId('phase-directive')).toBeInTheDocument();
  });

  it('a done Spec offers no phase move from any level (Reopen lives in the record)', () => {
    tagAc(AC53);
    state.current = { status: 'ready', model: model('done') };
    renderPage();
    fireEvent.click(level(/^verify/i));
    expect(sentence()).toBeNull();
  });

  it('a reviewer, or a viewer without write access, is never offered Yes', () => {
    tagAc(AC53);
    for (const who of [{ canWrite: true, role: 'reviewer' as const }, { canWrite: false, role: 'editor' as const }]) {
      access.canWrite = who.canWrite;
      access.role = who.role;
      state.current = { status: 'ready', model: model('build', { tasks: [task('complete')] }) };
      const { unmount } = renderPage();
      fireEvent.click(level(/^verify/i));
      expect(screen.queryByRole('button', { name: 'Yes' })).toBeNull();
      unmount();
    }
  });
});

describe('spec-578 ac-53: the phase block\'s handoff lines', () => {
  it('an editor gets the current phase\'s prompt, whatever level is viewed', () => {
    tagAc(AC53);
    state.current = { status: 'ready', model: model('build', { tasks: [task('complete')] }) };
    renderPage();
    expect(screen.getByTestId('phase-handoff-line')).toHaveTextContent('Copy the Build prompt');
    fireEvent.click(level(/^specify/i));
    expect(screen.getByTestId('phase-handoff-line')).toHaveTextContent('Copy the Build prompt');
    expect(screen.queryByTestId('review-handoff-line')).toBeNull();
  });

  it('a reviewer in Specify gets the Review prompt, and no phase prompt', () => {
    tagAc(AC53);
    access.role = 'reviewer';
    state.current = { status: 'ready', model: model('specify') };
    renderPage();
    expect(screen.getByTestId('review-handoff-line')).toHaveTextContent('Copy the Review prompt');
    expect(screen.queryByTestId('phase-handoff-line')).toBeNull();
  });

  it('draft and done carry no handoff line', () => {
    tagAc(AC53);
    for (const phase of ['draft', 'done']) {
      state.current = { status: 'ready', model: model(phase) };
      const { unmount } = renderPage();
      expect(screen.queryByTestId('phase-handoff-line')).toBeNull();
      expect(screen.queryByTestId('review-handoff-line')).toBeNull();
      unmount();
    }
  });
});
