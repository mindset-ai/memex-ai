import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { tagAc } from '@memex-ai-ac/vitest';
import type { SpecViewModel, SpecViewState } from './specViewModel';
import { phaseGate, phaseGateFacts } from '../components/PhaseDirective';
import { LeftColumnProvider } from '../components/LeftColumn';

// spec-645 — the one Spec page: the header (Ask, one ⋯ menu, no posture control), the
// gate box and stepper, the Copy-prompt button, and the views. Carries forward the
// spec-578 / spec-609 behaviour the simplified page keeps.
const AC = 'mindset-prod/memex-building-itself/specs/spec-578/acs';
const AC609 = 'mindset-prod/memex-building-itself/specs/spec-609/acs';
const AC645 = 'mindset-prod/memex-building-itself/specs/spec-645/acs';

const state = vi.hoisted(() => ({ current: null as unknown as SpecViewState, reload: vi.fn(), reloadDoc: vi.fn() }));
vi.mock('./specViewModel', async (orig) => ({
  ...(await orig<typeof import('./specViewModel')>()),
  useSpecViewModel: () => ({ ...state.current, reload: state.reload, reloadDoc: state.reloadDoc }),
}));
// The byline pieces fetch on their own; their behaviour is pinned by their own tests.
vi.mock('../components/BylineAssignees', () => ({ BylineAssignees: () => <span>+ Assign</span> }));
vi.mock('../components/TagPicker', () => ({ TagPicker: () => <span>+ Tag</span> }));
vi.mock('../hooks/useOrgScaffoldBlocks', () => ({ useOrgScaffoldBlocks: () => [] }));
const access = vi.hoisted(() => ({ canWrite: true }));
vi.mock('../hooks/useMemexAccess', () => ({ useMemexAccess: () => access }));
vi.mock('../hooks/usePresence', () => ({ usePresence: () => ({ rows: [] }) }));
vi.mock('../hooks/usePresenceHeartbeat', () => ({ usePresenceHeartbeat: () => {} }));
const chat = vi.hoisted(() => ({
  addContextChip: vi.fn(), setDocId: vi.fn(), setDoc: vi.fn(), setNextStep: vi.fn(), setOpenCommentCount: vi.fn(),
  setSpecMapNavigation: vi.fn(),
  scaffoldNav: null as null | { target: { surface?: string; ref?: string }; seq: number },
}));
vi.mock('../components/ChatContext', () => ({ useChat: () => chat }));
vi.mock('../components/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', name: 'Tester' } }) }));
vi.mock('../components/insights/StatsView', () => ({ StatsView: () => <div data-testid="spec-stats-view" /> }));
const api = vi.hoisted(() => ({
  updateDocStatus: vi.fn(async () => ({})),
  setDocSensitive: vi.fn(async () => undefined),
  clearDocSensitive: vi.fn(async () => undefined),
}));
vi.mock('../api/client', async (orig) => ({
  ...(await orig<typeof import('../api/client')>()),
  fetchDocAssignees: vi.fn(async () => []),
  ...api,
}));
vi.mock('../api/docs', async (orig) => ({ ...(await orig<typeof import('../api/docs')>()), listVersions: vi.fn(async () => []) }));

import { SpecMapPage } from './SpecMapPage';

function model(status: string, extra: Partial<SpecViewModel> = {}): SpecViewModel {
  return {
    doc: {
      id: 'doc', handle: 'spec-7', title: 'A Spec', docType: 'spec', status,
      createdAt: '2026-09-01T00:00:00Z', tags: [],
      creator: { name: 'The designer', email: 'designer@example.com' },
    } as unknown as SpecViewModel['doc'],
    sections: [], qaReports: [], decisions: [], acs: [], tasks: [], issues: [],
    commentsByItemId: new Map(), links: [],
    ...extra,
  };
}

const column = vi.hoisted(() => ({ showTab: vi.fn(), close: vi.fn(), register: vi.fn(() => () => undefined) }));
function page(path = '/ns/mx/specs/spec-7', extra?: ReactNode, withColumn = false) {
  const tree = (
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/:namespace/:memex/specs/:id" element={<><SpecMapPage />{extra}</>} />
        <Route path="/:namespace/:memex/specs/:id/decisions/:decId" element={<SpecMapPage />} />
        <Route path="/:namespace/:memex/specs/:id/issues/:issueId" element={<SpecMapPage />} />
      </Routes>
    </MemoryRouter>
  );
  if (!withColumn) return tree;
  return (
    <LeftColumnProvider value={{ host: null, available: true, open: false, showTab: column.showTab, close: column.close, register: column.register }}>
      {tree}
    </LeftColumnProvider>
  );
}
const renderPage = (path?: string, withColumn = false) => render(page(path, undefined, withColumn));

const stepper = () => screen.getByRole('navigation', { name: /phase levels/i });
const step = (name: RegExp) => within(stepper()).getByRole('button', { name });
const menuTrigger = () => screen.getByRole('button', { name: 'Actions for A Spec' });
const openMenu = () => fireEvent.click(menuTrigger());
const itemNames = () => screen.getAllByRole('menuitem').map((i) => i.textContent);
const task = (status: string, seq = 1) => ({ id: `t-${status}-${seq}`, seq, title: 'A task', status }) as unknown as SpecViewModel['tasks'][number];

beforeEach(() => {
  state.reload.mockReset();
  state.reloadDoc.mockReset();
  Object.values(api).forEach((f) => f.mockClear());
  column.showTab.mockClear();
  column.close.mockClear();
  access.canWrite = true;
  chat.scaffoldNav = null;
});

describe('spec-645 ac-7: the stepper changes the view, never the phase', () => {
  it('lists the five phases, Draft to Done, with no Stats, and marks the real phase', () => {
    tagAc(`${AC645}/ac-7`);
    tagAc(`${AC645}/ac-2`);
    state.current = { status: 'ready', model: model('build') };
    renderPage();
    expect(within(stepper()).getAllByRole('button').map((b) => b.dataset.level)).toEqual(['draft', 'specify', 'build', 'verify', 'done']);
    expect(step(/^build/i)).toHaveAttribute('aria-current', 'step');
    expect(step(/^build/i)).toHaveAttribute('aria-pressed', 'true');
    expect(step(/^build/i)).toHaveTextContent(/you are here/i);
    expect(step(/^build/i)).toHaveClass('map-level-now');
    expect(screen.getByTestId('lens-build')).toBeInTheDocument();
  });

  it('a draft Spec opens on Draft, which reads the narrative', () => {
    tagAc(`${AC645}/ac-2`);
    state.current = { status: 'ready', model: model('draft') };
    renderPage();
    expect(step(/^draft/i)).toHaveAttribute('aria-current', 'step');
    expect(screen.getByTestId('lens-draft')).toBeInTheDocument();
    expect(screen.getByTestId('specify-lens')).toBeInTheDocument();
  });

  it('choosing every other phase swaps the view, keeps "you are here", and writes nothing', () => {
    tagAc(`${AC645}/ac-7`);
    tagAc(`${AC}/ac-23`);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    state.current = { status: 'ready', model: model('build') };
    renderPage();
    fetchSpy.mockClear();
    for (const name of [/^draft/i, /^specify/i, /^verify/i, /^done/i, /^build/i]) {
      fireEvent.click(step(name));
      expect(step(name)).toHaveAttribute('aria-pressed', 'true');
    }
    expect(step(/^build/i)).toHaveAttribute('aria-current', 'step');
    expect(api.updateDocStatus).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('there is no "Change spec state" select', () => {
    tagAc(`${AC645}/ac-7`);
    state.current = { status: 'ready', model: model('build') };
    renderPage();
    expect(screen.queryByRole('button', { name: /change spec state/i })).toBeNull();
  });
});

describe('spec-645 ac-6: the gate box moves the Spec forward', () => {
  it('shows what blocks the next phase and a Move button; confirming writes the next phase', async () => {
    tagAc(`${AC645}/ac-6`);
    state.current = { status: 'ready', model: model('build', { tasks: [task('in_progress')] }) };
    renderPage();
    const box = screen.getByTestId('gate-box');
    expect(within(box).getByTestId('phase-directive')).toHaveTextContent(
      '1 Task must be completed (or kicked to Issues) before this spec can move to Verify.',
    );
    fireEvent.click(within(box).getByRole('button', { name: 'Move to Verify' }));
    const dialog = screen.getByRole('dialog', { name: 'Move to Verify' });
    // A blocked move says what still blocks it, and can still be made deliberately.
    expect(within(dialog).getByTestId('phase-move-warnings')).toHaveTextContent('1 Task must be completed before Verify.');
    expect(api.updateDocStatus).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move to Verify' }));
    await waitFor(() => expect(api.updateDocStatus).toHaveBeenCalledWith('doc', 'verify'));
    await waitFor(() => expect(state.reload).toHaveBeenCalled());
  });

  it('a draft Spec moves to Specify; a done Spec has no forward move', async () => {
    tagAc(`${AC645}/ac-6`);
    state.current = { status: 'ready', model: model('draft') };
    const { unmount } = renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Move to Specify' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Move to Specify' }));
    await waitFor(() => expect(api.updateDocStatus).toHaveBeenCalledWith('doc', 'specify'));
    unmount();
    state.current = { status: 'ready', model: model('done') };
    renderPage();
    expect(screen.queryByTestId('gate-move')).toBeNull();
  });

  it('Cancel sends nothing; a failed move keeps the confirmation open with the error', async () => {
    tagAc(`${AC645}/ac-6`);
    state.current = { status: 'ready', model: model('specify') };
    renderPage();
    fireEvent.click(screen.getByTestId('gate-move'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    api.updateDocStatus.mockRejectedValueOnce(new Error('Nope'));
    fireEvent.click(screen.getByTestId('gate-move'));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Move to Build' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Nope');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('a read-only reader sees the gate line but no move', () => {
    tagAc(`${AC645}/ac-6`);
    access.canWrite = false;
    state.current = { status: 'ready', model: model('build', { tasks: [task('in_progress')] }) };
    renderPage();
    expect(screen.getByTestId('phase-directive')).toBeInTheDocument();
    expect(screen.queryByTestId('gate-move')).toBeNull();
  });

  it('the gate box sits on the stepper\'s line, at its left', () => {
    tagAc(`${AC}/ac-52`);
    state.current = { status: 'ready', model: model('build', { tasks: [task('in_progress')] }) };
    renderPage();
    const row = screen.getByTestId('level-row');
    expect(row.firstElementChild).toBe(screen.getByTestId('gate-box'));
    expect(row).toContainElement(stepper());
  });
});

describe('spec-645 ac-7: Move back lives in the ⋯ menu', () => {
  it('Build offers "Move back to Specify", confirmed with no warnings', async () => {
    tagAc(`${AC645}/ac-7`);
    state.current = { status: 'ready', model: model('build', { tasks: [task('in_progress')] }) };
    renderPage();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move back to Specify' }));
    const dialog = screen.getByRole('dialog', { name: 'Move back to Specify' });
    expect(within(dialog).queryByTestId('phase-move-warnings')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move to Specify' }));
    await waitFor(() => expect(api.updateDocStatus).toHaveBeenCalledWith('doc', 'specify'));
  });

  it('Specify, Draft and Done offer no Move back (Done reopens from its view)', () => {
    tagAc(`${AC645}/ac-7`);
    for (const phase of ['draft', 'specify', 'done']) {
      state.current = { status: 'ready', model: model(phase) };
      const { unmount } = renderPage();
      openMenu();
      expect(itemNames().some((n) => n?.startsWith('Move back'))).toBe(false);
      unmount();
    }
  });
});

describe('spec-645 ac-2 / ac-8: the header — Ask, one ⋯ menu, one Copy-prompt button, no posture', () => {
  it('has no posture control and no other header dropdown', () => {
    tagAc(`${AC645}/ac-2`);
    tagAc(`${AC645}/ac-8`);
    state.current = { status: 'ready', model: model('specify') };
    renderPage(undefined, true);
    expect(screen.queryByRole('button', { name: /you are (editing|reviewing)/i })).toBeNull();
    expect(screen.queryByText(/you are (editing|reviewing)/i)).toBeNull();
    const end = document.querySelector('[data-byline-end]') as HTMLElement;
    expect(within(end).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual([
      'Ask',
      'Actions for A Spec',
    ]);
    expect(screen.getAllByRole('button').filter((b) => b.getAttribute('aria-haspopup') === 'menu')).toEqual([menuTrigger()]);
  });

  it('the ⋯ menu holds every Spec action, plus Sensitive, Pause…, Move back and Stats', () => {
    tagAc(`${AC645}/ac-2`);
    tagAc(`${AC609}/ac-2`);
    state.current = { status: 'ready', model: model('build') };
    renderPage();
    openMenu();
    expect(itemNames()).toEqual([
      'Rename', 'Share', 'Download MD', 'Spec Coding Agent',
      'Flag as sensitive', 'Pause…', 'Move back to Specify', 'Stats',
      'Create new version', 'Move to another memex', 'Archive',
    ]);
  });

  it('a reader without write access gets Stats and Download MD only', () => {
    tagAc(`${AC645}/ac-2`);
    tagAc(`${AC609}/ac-3`);
    access.canWrite = false;
    state.current = { status: 'ready', model: model('build') };
    renderPage();
    openMenu();
    expect(itemNames()).toEqual(['Stats', 'Download MD']);
  });

  it('Flag as sensitive / Clear sensitive flag write the flag and re-read the Spec', async () => {
    tagAc(`${AC645}/ac-2`);
    state.current = { status: 'ready', model: model('build') };
    const { unmount } = renderPage();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Flag as sensitive' }));
    await waitFor(() => expect(api.setDocSensitive).toHaveBeenCalledWith('doc'));
    await waitFor(() => expect(state.reload).toHaveBeenCalled());
    unmount();
    state.current = { status: 'ready', model: model('build', { doc: { ...model('build').doc, sensitive: true } as SpecViewModel['doc'] }) };
    renderPage();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Clear sensitive flag' }));
    await waitFor(() => expect(api.clearDocSensitive).toHaveBeenCalledWith('doc'));
  });

  it('Stats opens the stats view, which is never a phase', () => {
    tagAc(`${AC645}/ac-2`);
    state.current = { status: 'ready', model: model('verify') };
    renderPage();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Stats' }));
    expect(screen.getByTestId('lens-stats')).toBeInTheDocument();
    expect(screen.getByTestId('spec-stats-view')).toBeInTheDocument();
    expect(step(/^verify/i)).toHaveAttribute('aria-current', 'step');
  });

  it('Archive asks why, through the archive dialog (spec-521)', () => {
    tagAc(`${AC609}/ac-4`);
    state.current = { status: 'ready', model: model('build') };
    renderPage();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
    expect(screen.getByRole('dialog', { name: 'Archive spec' })).toBeInTheDocument();
  });

  it('one "Copy <phase> prompt" button for any writer in Specify, Build and Verify; none in Draft or Done', () => {
    tagAc(`${AC645}/ac-8`);
    for (const [phase, label] of [['specify', 'Specify'], ['build', 'Build'], ['verify', 'Verify']]) {
      state.current = { status: 'ready', model: model(phase) };
      const { unmount } = renderPage();
      const line = screen.getByTestId('phase-handoff-line');
      expect(within(line).getAllByRole('button')).toHaveLength(1);
      expect(within(line).getByRole('button')).toHaveTextContent(`Copy ${label} prompt`);
      expect(screen.queryByTestId('review-handoff-line')).toBeNull();
      unmount();
    }
    for (const phase of ['draft', 'done']) {
      state.current = { status: 'ready', model: model(phase) };
      const { unmount } = renderPage();
      expect(screen.queryByTestId('phase-handoff-line')).toBeNull();
      unmount();
    }
    access.canWrite = false;
    state.current = { status: 'ready', model: model('build') };
    renderPage();
    expect(screen.queryByTestId('phase-handoff-line')).toBeNull();
  });

  it('every writer gets the item actions: write access is the one permission level', () => {
    tagAc(`${AC645}/ac-8`);
    const decision = { id: 'd1', seq: 1, title: 'Pick one', status: 'open', options: [{ label: 'A' }, { label: 'B' }] };
    state.current = { status: 'ready', model: model('specify', { decisions: [decision] } as unknown as Partial<SpecViewModel>) };
    renderPage();
    fireEvent.click(step(/^build/i));
    fireEvent.click(screen.getAllByTestId('map-node').find((n) => n.getAttribute('data-handle') === 'dec-1')!);
    expect(screen.getByTestId('open-option-0')).toBeInTheDocument();
  });

  it('the byline shows the owner and date; Code-grounded only when stale', () => {
    tagAc(`${AC645}/ac-2`);
    const grounded = { groundedInCode: true, groundedAt: '2026-09-02T00:00:00Z', groundedByName: 'An agent' };
    state.current = { status: 'ready', model: model('build', { doc: { ...model('build').doc, ...grounded, groundedStale: false } as SpecViewModel['doc'] }) };
    const { unmount } = renderPage();
    const byline = screen.getByTestId('spec-byline');
    expect(byline).toHaveTextContent('The designer');
    expect(byline).toHaveTextContent('+ Assign');
    expect(byline).toHaveTextContent('+ Tag');
    expect(screen.queryByTestId('code-grounded-badge')).toBeNull();
    unmount();
    state.current = { status: 'ready', model: model('build', { doc: { ...model('build').doc, ...grounded, groundedStale: true } as SpecViewModel['doc'] }) };
    renderPage();
    expect(screen.getByTestId('spec-byline').textContent).toMatch(/grounded/i);
  });

  it('removes the explanatory captions: no lens titles, no reading-lens intros', () => {
    tagAc(`${AC645}/ac-2`);
    state.current = { status: 'ready', model: model('specify') };
    renderPage();
    expect(screen.queryByText(/reading the spec/i)).toBeNull();
    expect(screen.queryByText(/each section.s comments beside it/i)).toBeNull();
    fireEvent.click(step(/^verify/i));
    expect(screen.queryByText(/reading the QA reports/i)).toBeNull();
    expect(screen.queryByText(/Each build session leaves a QA report/i)).toBeNull();
  });

  it('says so when the Spec cannot be loaded', () => {
    state.current = { status: 'error', error: new Error('boom') };
    renderPage();
    expect(screen.getByRole('alert')).toHaveTextContent(/could not load this spec/i);
  });
});

describe('spec-645 ac-4: the assistant is closed when a Spec page opens, and opens from Ask', () => {
  it('closes the column on open, and Ask brings the Assistant forward', () => {
    tagAc(`${AC645}/ac-4`);
    state.current = { status: 'ready', model: model('build') };
    renderPage(undefined, true);
    expect(column.close).toHaveBeenCalledTimes(1);
    expect(column.showTab).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(column.showTab).toHaveBeenCalledWith('assistant');
  });

  it('right after creating the Spec (spec-482 landing) the assistant opens instead', () => {
    tagAc(`${AC645}/ac-4`);
    tagAc('mindset-prod/memex-building-itself/specs/spec-648/acs/ac-1');
    state.current = { status: 'ready', model: model('draft') };
    render(
      <LeftColumnProvider value={{ host: null, available: true, open: false, showTab: column.showTab, close: column.close, register: column.register }}>
        <MemoryRouter initialEntries={[{ pathname: '/ns/mx/specs/spec-7', state: { creationLanding: true } }]}>
          <Routes>
            <Route path="/:namespace/:memex/specs/:id" element={<SpecMapPage />} />
          </Routes>
        </MemoryRouter>
      </LeftColumnProvider>,
    );
    expect(column.showTab).toHaveBeenCalledWith('assistant');
    expect(column.close).not.toHaveBeenCalled();
  });

  it('without a column (the desktop client) there is no Ask', () => {
    tagAc(`${AC645}/ac-4`);
    state.current = { status: 'ready', model: model('build') };
    renderPage();
    expect(screen.queryByRole('button', { name: 'Ask' })).toBeNull();
  });
});

describe('spec-645: deep links open the item in Build', () => {
  const decision = { id: 'd1', seq: 2, title: 'Cache layer', status: 'resolved', options: [] };
  const issue = { id: 'i1', seq: 1, title: 'Totals off', status: 'open' };
  const taskRow = { id: 't1', seq: 3, title: 'Wire it', status: 'in_progress' };
  const withItems = (phase: string) =>
    model(phase, { decisions: [decision], issues: [issue], tasks: [taskRow] } as unknown as Partial<SpecViewModel>);

  it.each([
    ['/ns/mx/specs/spec-7/decisions/dec-2', 'dec-2'],
    ['/ns/mx/specs/spec-7/issues/issue-1', 'issue-1'],
    ['/ns/mx/specs/spec-7?decision=dec-2', 'dec-2'],
    ['/ns/mx/specs/spec-7?tab=tasks&task=t-3', 't-3'],
    // A cited decision (DecisionLink) arrives as written: D-N, or qualified by its Spec.
    ['/ns/mx/specs/spec-7?decision=D-2', 'dec-2'],
    ['/ns/mx/specs/spec-7?decision=spec-7%3AD-2', 'dec-2'],
    ['/ns/mx/specs/spec-7?decision=doc-7%3Adec-2', 'dec-2'],
  ])('%s opens %s', (path, handle) => {
    tagAc(`${AC645}/ac-5`);
    state.current = { status: 'ready', model: withItems('specify') };
    renderPage(path);
    expect(screen.getByTestId('lens-build')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: handle })).toBeInTheDocument();
  });
});

describe('spec-578: the views', () => {
  it('a specify Spec opens on its narrative', () => {
    tagAc(`${AC}/ac-24`);
    state.current = {
      status: 'ready',
      model: model('specify', { sections: [{ id: 's1', seq: 1, sectionType: 'overview', title: 'Overview', content: 'Why.' }] } as unknown as Partial<SpecViewModel>),
    };
    renderPage();
    expect(screen.getByTestId('specify-lens')).toBeInTheDocument();
    expect(screen.getAllByTestId('section-card')).toHaveLength(1);
    expect(screen.queryAllByTestId('map-node')).toHaveLength(0);
  });

  it('an open decision in the callout opens Build with that decision selected', () => {
    tagAc(`${AC}/ac-24`);
    const decision = { id: 'd1', seq: 1, title: 'Cache layer', status: 'open', options: [] };
    state.current = { status: 'ready', model: model('specify', { decisions: [decision] } as unknown as Partial<SpecViewModel>) };
    renderPage();
    fireEvent.click(within(screen.getByTestId('open-decisions-callout')).getByRole('button', { name: /dec-1/ }));
    expect(screen.getByTestId('lens-build')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'dec-1' })).toBeInTheDocument();
  });

  it('a verify Spec opens on its QA reports', () => {
    tagAc(`${AC}/ac-57`);
    state.current = {
      status: 'ready',
      model: model('verify', {
        qaReports: [{ id: 'r1', seq: 9, sectionType: 'qa_report', title: 'QA Report — t-1', content: 'Body.', createdAt: '2026-09-30T10:00:00Z' }],
      } as unknown as Partial<SpecViewModel>),
    };
    renderPage();
    expect(screen.getByTestId('verify-lens')).toBeInTheDocument();
    expect(screen.getByTestId('qa-report-content')).toHaveTextContent('Body.');
  });

  it('a done Spec opens on its record, with its Stats in the same view', () => {
    tagAc(`${AC}/ac-26`);
    tagAc(`${AC645}/ac-2`);
    state.current = { status: 'ready', model: model('done', { doc: { ...model('done').doc, statusChangedAt: '2026-09-20T00:00:00Z' } } as Partial<SpecViewModel>) };
    renderPage();
    expect(screen.getByTestId('done-lens')).toHaveTextContent(/This spec was completed on/);
    expect(within(screen.getByTestId('done-stats')).getByTestId('spec-stats-view')).toBeInTheDocument();
  });

  it('from the Done view, "Read the spec" opens Specify', () => {
    tagAc(`${AC}/ac-52`);
    state.current = { status: 'ready', model: model('done') };
    renderPage();
    fireEvent.click(screen.getByTestId('done-read-spec'));
    expect(screen.getByTestId('lens-specify')).toBeInTheDocument();
  });

  it('shows the sensitive, superseded and replaces warnings under the title', () => {
    state.current = {
      status: 'ready',
      model: model('build', {
        doc: {
          ...model('build').doc,
          sensitive: true, sensitiveByName: 'A colleague',
          supersededByHandle: 'spec-9', supersededAt: '2026-09-30T00:00:00Z', supersessionNote: null,
          replacesHandles: ['spec-3'],
        } as unknown as SpecViewModel['doc'],
      }),
    };
    renderPage();
    expect(screen.getByTestId('sensitive-banner')).toBeInTheDocument();
    expect(screen.getByTestId('superseded-by-banner')).toBeInTheDocument();
    expect(screen.getByTestId('replaces-banner')).toBeInTheDocument();
  });
});

describe('spec-578 t-11: a live update keeps what the reader is reading', () => {
  it('a phase moved elsewhere carries a reader on the current phase along; a browsing reader stays', () => {
    tagAc(`${AC}/ac-9`);
    state.current = { status: 'ready', model: model('build') };
    const { rerender } = renderPage();
    state.current = { status: 'ready', model: model('verify') };
    rerender(page());
    expect(screen.getByTestId('lens-verify')).toBeInTheDocument();
    fireEvent.click(step(/^specify/i));
    state.current = { status: 'ready', model: model('done') };
    rerender(page());
    expect(screen.getByTestId('lens-specify')).toBeInTheDocument();
  });
});

describe('spec-578 t-10: the Spec assistant works on the open Spec', () => {
  beforeEach(() => Object.values(chat).forEach((f) => typeof f === 'function' && f.mockClear()));

  it('binds the assistant to the Spec and unbinds on leave', () => {
    tagAc(`${AC}/ac-28`);
    state.current = { status: 'ready', model: model('build') };
    const { unmount } = renderPage();
    expect(chat.setDocId).toHaveBeenCalledWith('doc');
    expect(chat.setSpecMapNavigation).toHaveBeenLastCalledWith(true);
    unmount();
    expect(chat.setDocId).toHaveBeenLastCalledWith(null);
    expect(chat.setNextStep).toHaveBeenLastCalledWith(null);
    expect(chat.setSpecMapNavigation).toHaveBeenLastCalledWith(false);
  });

  it("hands the assistant the gate box's own PhaseGate", () => {
    tagAc(`${AC}/ac-29`);
    const open = { id: 'd1', seq: 1, title: 'Pick', status: 'open', createdAt: '', resolvedAt: null, options: [] };
    const m = model('specify', { decisions: [open] } as unknown as Partial<SpecViewModel>);
    state.current = { status: 'ready', model: m };
    renderPage();
    const gate = phaseGate(phaseGateFacts({ phase: 'specify', narrativeLastConsolidatedAt: null, decisions: m.decisions, acs: m.acs, tasks: m.tasks }));
    expect(chat.setNextStep).toHaveBeenLastCalledWith(gate);
  });

  it('a render_navigate to dec-N opens it in Build; a navigation pending at mount is not replayed', () => {
    tagAc(`${AC}/ac-30`);
    const decision = { id: 'd1', seq: 1, title: 'Cache layer', status: 'resolved', options: [] };
    chat.scaffoldNav = { target: { surface: 'spec', ref: 'dec-1' }, seq: 4 };
    state.current = { status: 'ready', model: model('specify', { decisions: [decision] } as unknown as Partial<SpecViewModel>) };
    const { rerender } = renderPage();
    expect(screen.getByTestId('lens-specify')).toBeInTheDocument();
    chat.scaffoldNav = { target: { surface: 'spec', ref: 'dec-1' }, seq: 5 };
    rerender(page());
    expect(screen.getByTestId('lens-build')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^dec-1\b/ })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('spec-578 t-12: a ?comment=c-N link opens the comment where it lives', () => {
  const note = (id: string, seq: number, content: string) =>
    ({ id, seq, content, authorName: 'A reviewer', createdAt: '2026-09-30T10:00:00Z', resolvedAt: null, anchorSnippet: null, source: 'human', type: 'discussion' });
  const section = { id: 's1', seq: 1, sectionType: 'overview', title: 'Overview', content: 'Why we build it.' };
  const decision = { id: 'd1', seq: 1, title: 'Cache layer', status: 'resolved', options: [] };

  it("a section's comment opens Specify on its card, and the param leaves the URL", () => {
    let search = '';
    function Probe() {
      search = useLocation().search;
      return null;
    }
    state.current = {
      status: 'ready',
      model: model('build', { sections: [section], decisions: [decision], commentsByItemId: new Map([['s1', [note('c1', 3, 'Read this first')]]]) } as unknown as Partial<SpecViewModel>),
    };
    render(page('/ns/mx/specs/spec-7?comment=c-3&x=1', <Probe />));
    expect(screen.getByTestId('lens-specify')).toBeInTheDocument();
    expect(screen.getByTestId('rail-comment')).toHaveAttribute('aria-current', 'true');
    expect(search).toBe('?x=1');
  });

  it("a decision's comment opens Build on the decision, where its comments are read", () => {
    state.current = {
      status: 'ready',
      model: model('specify', { sections: [section], decisions: [decision], commentsByItemId: new Map([['d1', [note('c2', 4, 'Why not Redis?')]]]) } as unknown as Partial<SpecViewModel>),
    };
    renderPage('/ns/mx/specs/spec-7?comment=c-4');
    expect(within(screen.getByRole('region', { name: 'dec-1' })).getByTestId('item-comments')).toHaveTextContent('Why not Redis?');
  });
});

describe('std-7: an unknown or unreadable Spec reads "Spec not found"', () => {
  it('a NotFoundError says so, with a way back', async () => {
    const { NotFoundError } = await import('../api/errors');
    state.current = { status: 'error', error: new NotFoundError('nope') };
    renderPage();
    expect(screen.getByText('Spec not found')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /back to specs/i })).toBeInTheDocument();
  });
});
