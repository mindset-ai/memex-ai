import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { SpecViewModel, SpecViewState } from './specViewModel';

// spec-578 t-19 (dec-18, ac-54): the new Spec page changes the Spec's state from a
// "Change spec state" select on the byline, after a confirmation that shows the tabbed
// page's warnings; and it carries the phase block's handoff lines.
const AC54 = 'mindset-prod/memex-building-itself/specs/spec-578/acs/ac-54';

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
const stateSelect = () => screen.queryByRole('button', { name: /change spec state/i });
const choose = (name: RegExp) => {
  fireEvent.click(stateSelect()!);
  fireEvent.click(screen.getByRole('menuitemradio', { name }));
};
const dialog = () => screen.getByRole('dialog', { name: /change spec state/i });

beforeEach(() => {
  state.reload.mockReset();
  api.updateDocStatus.mockClear();
  access.canWrite = true;
  access.role = 'editor';
});

describe('spec-578 ac-54: the Spec\'s state changes from a "Change spec state" select, after a confirmation', () => {
  it('sits on the byline, left of the posture switch', () => {
    tagAc(AC54);
    state.current = { status: 'ready', model: model('build', { tasks: [task('complete')] }) };
    renderPage();
    const end = document.querySelector('[data-byline-end]')!;
    const select = within(end as HTMLElement).getByRole('button', { name: /change spec state/i });
    const posture = within(end as HTMLElement).getByRole('button', { name: /you are editing/i });
    expect(select.compareDocumentPosition(posture) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('lists the four phases, the current one marked; draft is never a target', () => {
    tagAc(AC54);
    state.current = { status: 'ready', model: model('build', { tasks: [task('complete')] }) };
    renderPage();
    fireEvent.click(stateSelect()!);
    const items = screen.getAllByRole('menuitemradio');
    expect(items.map((i) => i.textContent)).toEqual([
      expect.stringMatching(/^Specify/), expect.stringMatching(/^Build/), expect.stringMatching(/^Verify/), expect.stringMatching(/^Done/),
    ]);
    expect(screen.getByRole('menuitemradio', { name: /^Build/ })).toHaveAttribute('aria-checked', 'true');
  });

  it('choosing a state asks first; only Confirm sends the change, and the page reloads', async () => {
    tagAc(AC54);
    state.current = { status: 'ready', model: model('build', { tasks: [task('complete')] }) };
    renderPage();
    choose(/^Verify/);
    expect(api.updateDocStatus).not.toHaveBeenCalled();
    expect(dialog()).toHaveTextContent('Move this spec from Build to Verify?');
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Move to Verify' }));
    await waitFor(() => expect(api.updateDocStatus).toHaveBeenCalledTimes(1));
    expect(api.updateDocStatus).toHaveBeenCalledWith('doc', 'verify');
    await waitFor(() => expect(state.reload).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('Cancel closes the confirmation and sends nothing', () => {
    tagAc(AC54);
    state.current = { status: 'ready', model: model('build', { tasks: [task('complete')] }) };
    renderPage();
    choose(/^Verify/);
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.updateDocStatus).not.toHaveBeenCalled();
  });

  it('a blocked forward move shows its warnings, in the tabbed page\'s words, and can still be confirmed', async () => {
    tagAc(AC54);
    state.current = { status: 'ready', model: model('build', { tasks: [task('in_progress')] }) };
    renderPage();
    choose(/^Verify/);
    expect(within(dialog()).getByTestId('phase-move-warnings')).toHaveTextContent('1 Task must be completed before Verify.');
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Move to Verify' }));
    await waitFor(() => expect(api.updateDocStatus).toHaveBeenCalledWith('doc', 'verify'));
  });

  it('a backward move carries no warnings', () => {
    tagAc(AC54);
    state.current = { status: 'ready', model: model('build', { tasks: [task('in_progress')] }) };
    renderPage();
    choose(/^Specify/);
    expect(dialog()).toHaveTextContent('Move this spec from Build back to Specify?');
    expect(within(dialog()).queryByTestId('phase-move-warnings')).toBeNull();
  });

  it('a draft Spec can be published to Specify', async () => {
    tagAc(AC54);
    state.current = { status: 'ready', model: model('draft') };
    renderPage();
    choose(/^Specify/);
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Move to Specify' }));
    await waitFor(() => expect(api.updateDocStatus).toHaveBeenCalledWith('doc', 'specify'));
  });

  it('a failed move keeps the confirmation open with the error, and a retry goes through', async () => {
    tagAc(AC54);
    api.updateDocStatus.mockRejectedValueOnce(new Error('Server said no'));
    state.current = { status: 'ready', model: model('build', { tasks: [task('complete')] }) };
    renderPage();
    choose(/^Verify/);
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Move to Verify' }));
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent('Server said no');
    expect(state.reload).not.toHaveBeenCalled();
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Move to Verify' }));
    await waitFor(() => expect(state.reload).toHaveBeenCalled());
    expect(api.updateDocStatus).toHaveBeenCalledTimes(2);
  });

  it('Escape closes the confirmation, takes focus back to the select, and leaves the map selection alone', () => {
    tagAc(AC54);
    state.current = { status: 'ready', model: model('build', { tasks: [task('complete')] }) };
    renderPage();
    const docKeys = vi.fn();
    document.addEventListener('keydown', docKeys);
    choose(/^Verify/);
    expect(dialog()).toContainElement(document.activeElement as HTMLElement);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(stateSelect());
    // The dialog consumes its Escape: no page-level listener (the map's "clear the
    // selection") hears it.
    expect(docKeys).not.toHaveBeenCalled();
    document.removeEventListener('keydown', docKeys);
    expect(api.updateDocStatus).not.toHaveBeenCalled();
  });

  it('if the Spec moves elsewhere while the confirmation is open, it closes rather than confirm a different move', () => {
    tagAc(AC54);
    state.current = { status: 'ready', model: model('build', { tasks: [task('complete')] }) };
    const { rerender } = renderPage();
    choose(/^Verify/);
    state.current = { status: 'ready', model: model('specify') };
    rerender(
      <MemoryRouter initialEntries={['/ns/mx/specs/spec-7']}>
        <Routes>
          <Route path="/:namespace/:memex/specs/:id" element={<SpecMapPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.updateDocStatus).not.toHaveBeenCalled();
  });

  it('choosing a level stays a view: no question on the level row', () => {
    tagAc(AC54);
    state.current = { status: 'ready', model: model('build', { tasks: [task('in_progress')] }) };
    renderPage();
    fireEvent.click(level(/^verify/i));
    expect(screen.queryByTestId('transition-sentence')).toBeNull();
    expect(screen.getByTestId('phase-directive')).toBeInTheDocument();
    expect(api.updateDocStatus).not.toHaveBeenCalled();
  });

  it('a done Spec has no select: it is reopened from its record', () => {
    tagAc(AC54);
    state.current = { status: 'ready', model: model('done') };
    renderPage();
    // The byline is there (its posture switch), only without the select.
    expect(screen.getByRole('button', { name: /you are editing/i })).toBeInTheDocument();
    expect(stateSelect()).toBeNull();
  });

  it('a reviewer, or a viewer without write access, gets no select', () => {
    tagAc(AC54);
    for (const who of [{ canWrite: true, role: 'reviewer' as const }, { canWrite: false, role: 'editor' as const }]) {
      access.canWrite = who.canWrite;
      access.role = who.role;
      state.current = { status: 'ready', model: model('build', { tasks: [task('complete')] }) };
      const { unmount } = renderPage();
      expect(stateSelect()).toBeNull();
      unmount();
    }
  });
});

describe('spec-578 ac-54: the phase block\'s handoff lines', () => {
  it('an editor gets the current phase\'s prompt, whatever level is viewed', () => {
    tagAc(AC54);
    state.current = { status: 'ready', model: model('build', { tasks: [task('complete')] }) };
    renderPage();
    expect(screen.getByTestId('phase-handoff-line')).toHaveTextContent('Copy the Build prompt');
    fireEvent.click(level(/^specify/i));
    expect(screen.getByTestId('phase-handoff-line')).toHaveTextContent('Copy the Build prompt');
    expect(screen.queryByTestId('review-handoff-line')).toBeNull();
  });

  it('a reviewer in Specify gets the Review prompt, and no phase prompt', () => {
    tagAc(AC54);
    access.role = 'reviewer';
    state.current = { status: 'ready', model: model('specify') };
    renderPage();
    expect(screen.getByTestId('review-handoff-line')).toHaveTextContent('Copy the Review prompt');
    expect(screen.queryByTestId('phase-handoff-line')).toBeNull();
  });

  it('draft and done carry no handoff line', () => {
    tagAc(AC54);
    for (const phase of ['draft', 'done']) {
      state.current = { status: 'ready', model: model(phase) };
      const { unmount } = renderPage();
      expect(screen.queryByTestId('phase-handoff-line')).toBeNull();
      expect(screen.queryByTestId('review-handoff-line')).toBeNull();
      unmount();
    }
  });
});
