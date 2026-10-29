import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { SpecViewModel, SpecViewState } from './specViewModel';
import { phaseGate, phaseGateFacts } from '../components/PhaseDirective';

// spec-578 t-4 — the new Spec page shell: the level bar, the gate line and the Spec bar.
const AC = 'mindset-prod/memex-building-itself/specs/spec-578/acs';
const AC609 = 'mindset-prod/memex-building-itself/specs/spec-609/acs';

const state = vi.hoisted(() => ({ current: null as unknown as SpecViewState, reload: vi.fn() }));
vi.mock('./specViewModel', async (orig) => ({
  ...(await orig<typeof import('./specViewModel')>()),
  useSpecViewModel: () => ({ ...state.current, reload: state.reload }),
}));
// The byline pieces fetch on their own; their behaviour is pinned by their own tests.
vi.mock('../components/BylineAssignees', () => ({ BylineAssignees: () => <span>+ Assign</span> }));
vi.mock('../components/TagPicker', () => ({ TagPicker: () => <span>+ Tag</span> }));
vi.mock('../components/BylineSensitive', () => ({ BylineSensitive: () => <span>Sensitive</span> }));
// The handoff lines' Org prompt additions are fetched on mount; that hook is pinned by its own tests.
vi.mock('../hooks/useOrgScaffoldBlocks', () => ({ useOrgScaffoldBlocks: () => [] }));
const access = vi.hoisted(() => ({ canWrite: true }));
vi.mock('../hooks/useMemexAccess', () => ({ useMemexAccess: () => access }));
vi.mock('../hooks/usePresence', () => ({ usePresence: () => ({ rows: [] }) }));
vi.mock('../hooks/usePresenceHeartbeat', () => ({ usePresenceHeartbeat: () => {} }));
vi.mock('../hooks/useDocRole', () => ({ useDocRole: () => ({ myRole: 'reviewer', loading: false }) }));
vi.mock('../hooks/useSwitchPosture', () => ({ useSwitchPosture: () => vi.fn() }));
const chat = vi.hoisted(() => ({
  addContextChip: vi.fn(), setDocId: vi.fn(), setDoc: vi.fn(), setNextStep: vi.fn(), setOpenCommentCount: vi.fn(),
  setSpecMapNavigation: vi.fn(),
  scaffoldNav: null as null | { target: { surface?: string; ref?: string }; seq: number },
}));
vi.mock('../components/ChatContext', () => ({ useChat: () => chat }));
vi.mock('../components/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', name: 'Tester' } }) }));
vi.mock('../components/insights/StatsView', () => ({ StatsView: () => <div data-testid="spec-stats-view" /> }));
vi.mock('../api/client', async (orig) => ({
  ...(await orig<typeof import('../api/client')>()),
  fetchDocAssignees: vi.fn(async () => []),
}));

import { SpecMapPage } from './SpecMapPage';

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

beforeEach(() => {
  state.reload.mockReset();
  access.canWrite = true;
});

describe('spec-578 ac-23: the level bar changes the view, never the phase', () => {
  it('opens at the lens of the current phase and marks the real phase as "you are here"', () => {
    tagAc(`${AC}/ac-23`);
    state.current = { status: 'ready', model: model('build') };
    renderPage();
    expect(level(/build/i)).toHaveAttribute('aria-current', 'step');
    expect(level(/build/i)).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('lens-build')).toBeInTheDocument();
  });

  it('a draft Spec opens at the specify lens, marked on Specify as "draft"', () => {
    tagAc(`${AC}/ac-23`);
    tagAc(`${AC}/ac-52`);
    state.current = { status: 'ready', model: model('draft') };
    renderPage();
    // There is no Draft level: a draft Spec is shown on Specify, and says it is a draft
    // rather than claiming it is already in specify.
    expect(within(levelBar()).getAllByRole('button').map((b) => b.dataset.level)).toEqual(['specify', 'build', 'verify', 'done', 'stats']);
    expect(level(/^specify/i)).toHaveAttribute('aria-current', 'step');
    expect(level(/^specify/i)).toHaveTextContent(/draft/i);
    expect(level(/^specify/i)).not.toHaveTextContent(/you are here/i);
    expect(screen.getByTestId('lens-specify')).toBeInTheDocument();
  });

  it('the levels are the prototype\'s: four phases then Stats, at the right of the page, "you are here" under the real one', () => {
    tagAc(`${AC}/ac-52`);
    state.current = { status: 'ready', model: model('build') };
    renderPage();
    expect(within(levelBar()).getAllByRole('button').map((b) => b.dataset.level)).toEqual(['specify', 'build', 'verify', 'done', 'stats']);
    for (const b of within(levelBar()).getAllByRole('button')) expect(b).toHaveClass('map-level');
    expect(level(/^build/i)).toHaveTextContent(/you are here/i);
    // The real phase is the one underlined (map-level-now), whatever level is viewed.
    expect(level(/^build/i)).toHaveClass('map-level-now');
    for (const other of [/^specify/i, /^verify/i, /^done/i, /^stats/i]) expect(level(other)).not.toHaveClass('map-level-now');
    expect(levelBar()).toHaveClass('ml-auto');
  });

  it('Stats, the last level, shows the Spec\'s stats; it is a view, never a phase (t-14)', () => {
    tagAc(`${AC}/ac-23`);
    state.current = { status: 'ready', model: model('verify') };
    renderPage();
    expect(screen.queryByTestId('spec-stats-view')).toBeNull();
    fireEvent.click(level(/^stats/i));
    expect(screen.getByTestId('lens-stats')).toBeInTheDocument();
    expect(screen.getByTestId('spec-stats-view')).toBeInTheDocument();
    expect(level(/^stats/i)).toHaveAttribute('aria-pressed', 'true');
    expect(level(/^stats/i)).not.toHaveAttribute('aria-current');
    expect(level(/^verify/i)).toHaveAttribute('aria-current', 'step');
  });

  it('from the done lens, "Read the spec" opens Specify (t-14)', () => {
    tagAc(`${AC}/ac-52`);
    state.current = { status: 'ready', model: model('done') };
    renderPage();
    fireEvent.click(screen.getByTestId('done-read-spec'));
    expect(screen.getByTestId('lens-specify')).toBeInTheDocument();
    expect(level(/^specify/i)).toHaveAttribute('aria-pressed', 'true');
  });

  it('choosing another level swaps the lens, keeps "you are here", and sends nothing', () => {
    tagAc(`${AC}/ac-23`);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    state.current = { status: 'ready', model: model('build') };
    renderPage();
    fireEvent.click(level(/verify/i));
    expect(screen.getByTestId('lens-verify')).toBeInTheDocument();
    expect(level(/verify/i)).toHaveAttribute('aria-pressed', 'true');
    expect(level(/verify/i)).not.toHaveAttribute('aria-current');
    expect(level(/build/i)).toHaveAttribute('aria-current', 'step');
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe('spec-578 t-4: the gate line and the Spec bar', () => {
  it('the verify lens is titled as in the prototype (t-14)', () => {
    tagAc(`${AC}/ac-57`);
    state.current = { status: 'ready', model: model('verify') };
    renderPage();
    const title = screen.getByRole('heading', { level: 2, name: 'Verify · reading the QA reports' });
    expect(title).toHaveClass('map-colhead');
  });

  it('the specify lens is titled as in the prototype (t-14)', () => {
    tagAc(`${AC}/ac-24`);
    state.current = { status: 'ready', model: model('specify') };
    renderPage();
    expect(screen.getByRole('heading', { level: 2, name: 'Specify · reading the Spec' })).toHaveClass('map-colhead');
  });

  it('the gate line shares the levels\' line: it on the left, the levels at the right (t-14)', () => {
    tagAc(`${AC}/ac-52`);
    state.current = {
      status: 'ready',
      model: model('build', { tasks: [{ id: 't1', status: 'in_progress' } as never] }),
    };
    renderPage();
    const row = screen.getByTestId('level-row');
    expect(row).toContainElement(screen.getByTestId('phase-directive'));
    expect(row).toContainElement(levelBar());
    expect(row.firstElementChild).toContainElement(screen.getByTestId('phase-directive'));
  });

  it('shows what blocks the next phase, in the tabbed page\'s words', () => {
    state.current = {
      status: 'ready',
      model: model('build', { tasks: [{ id: 't1', status: 'in_progress' } as never] }),
    };
    renderPage();
    expect(screen.getByTestId('phase-directive')).toHaveTextContent(
      '1 Task must be completed (or kicked to Issues) before this spec can move to Verify.',
    );
  });

  it('carries the Spec-level actions of today\'s byline', () => {
    state.current = { status: 'ready', model: model('specify') };
    renderPage();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('A Spec');
    expect(screen.getByText('+ Assign')).toBeInTheDocument();
    expect(screen.getByText('+ Tag')).toBeInTheDocument();
    expect(screen.getByText('Sensitive')).toBeInTheDocument();
  });

  it('says so when the Spec cannot be loaded, instead of rendering an empty page', () => {
    state.current = { status: 'error', error: new Error('boom') };
    renderPage();
    expect(screen.getByRole('alert')).toHaveTextContent(/could not load this spec/i);
  });
});

// spec-578 issue-2/3 (PR #752 post-merge review): the warnings the tabbed page shows
// under the title — sensitive, superseded, replaces — must show here too.
describe('spec-578 issue-3: the title banners are not lost in the new design', () => {
  it('a sensitive, superseded Spec that also replaces others shows all three warnings', () => {
    state.current = {
      status: 'ready',
      model: model('build', {
        doc: {
          ...model('build').doc,
          sensitive: true,
          sensitiveByName: 'A colleague',
          supersededByHandle: 'spec-9',
          supersededAt: '2026-09-30T00:00:00Z',
          supersessionNote: null,
          replacesHandles: ['spec-3'],
        } as unknown as SpecViewModel['doc'],
      }),
    };
    renderPage();
    expect(screen.getByTestId('sensitive-banner')).toBeInTheDocument();
    expect(screen.getByTestId('superseded-by-banner')).toBeInTheDocument();
    expect(screen.getByTestId('replaces-banner')).toBeInTheDocument();
  });

  it('an ordinary Spec shows none of them', () => {
    state.current = { status: 'ready', model: model('build') };
    renderPage();
    expect(screen.queryByTestId('sensitive-banner')).toBeNull();
    expect(screen.queryByTestId('superseded-by-banner')).toBeNull();
    expect(screen.queryByTestId('replaces-banner')).toBeNull();
  });
});

describe('spec-578 t-6: the posture switch is on the new page, as on the tabbed page', () => {
  it('a reader with write access can switch to editing from the new page', () => {
    state.current = { status: 'ready', model: model('build') };
    renderPage();
    expect(screen.getByRole('button', { name: /you are reviewing/i })).toBeInTheDocument();
  });

  it('sits on the Spec bar\'s line, at its right end (t-14)', () => {
    tagAc(`${AC}/ac-52`);
    state.current = { status: 'ready', model: model('build') };
    renderPage();
    const posture = screen.getByRole('button', { name: /you are reviewing/i });
    const byline = screen.getByTestId('spec-byline');
    expect(byline).toContainElement(posture);
    expect(posture.closest('[data-byline-end]')).toHaveClass('ml-auto');
    expect(levelBar()).not.toContainElement(posture);
  });

  it('a reviewer with write access can accept an AC from the map, as AcPanel lets them', () => {
    tagAc(`${AC}/ac-41`);
    const acRow = {
      ac: { id: 'a1', seq: 1, status: 'active', statement: 'Criterion 1', acceptedAt: null },
      verificationState: 'untested', tests: [], parents: [], supersession: null,
    };
    const decision = { id: 'd1', seq: 1, title: 'Pick one', status: 'open', options: [{ label: 'A' }, { label: 'B' }] };
    state.current = {
      status: 'ready',
      model: model('build', { acs: [acRow], decisions: [decision] } as unknown as Partial<SpecViewModel>),
    };
    renderPage();
    fireEvent.click(screen.getAllByTestId('map-node').find((n) => n.getAttribute('data-handle') === 'ac-1')!);
    expect(screen.getByTestId('ac-accept-button')).toBeInTheDocument();
    // …while the decision pick stays an editor action.
    fireEvent.click(screen.getAllByTestId('map-node').find((n) => n.getAttribute('data-handle') === 'dec-1')!);
    expect(screen.queryByTestId('open-option-0')).toBeNull();
  });
});

describe('spec-578 t-7: the specify lens, and its way to the map', () => {
  it('a specify Spec opens on its narrative, with no map', () => {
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

  it('an open decision in the callout opens the build lens with that decision selected', () => {
    tagAc(`${AC}/ac-24`);
    const decision = { id: 'd1', seq: 1, title: 'Cache layer', status: 'open', options: [] };
    state.current = {
      status: 'ready',
      model: model('specify', { decisions: [decision] } as unknown as Partial<SpecViewModel>),
    };
    renderPage();
    fireEvent.click(within(screen.getByTestId('open-decisions-callout')).getByRole('button', { name: /dec-1/ }));
    expect(screen.getByTestId('lens-build')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'dec-1' })).toBeInTheDocument();
  });

  it('a comment pointer opens the map at that item, where the comment is read (#757 review M1)', () => {
    const decision = { id: 'd1', seq: 1, title: 'Cache layer', status: 'resolved', options: [] };
    const note = { id: 'c1', seq: 1, content: 'Why not Redis?', authorName: 'A reviewer', createdAt: '2026-09-30T10:00:00Z', resolvedAt: null, anchorSnippet: null };
    state.current = {
      status: 'ready',
      model: model('specify', { decisions: [decision], commentsByItemId: new Map([['d1', [note]]]) } as unknown as Partial<SpecViewModel>),
    };
    renderPage();
    fireEvent.click(within(screen.getByTestId('other-item-comments')).getByRole('button', { name: /dec-1/ }));
    expect(within(screen.getByRole('region', { name: 'dec-1' })).getByTestId('item-comments')).toHaveTextContent('Why not Redis?');
  });
});

describe('spec-578 t-8: the verify lens, and its way to the map', () => {
  it('a verify Spec opens on its QA reports, with no map; the stats are under Stats (t-14)', () => {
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
    expect(screen.queryByTestId('spec-stats-view')).toBeNull();
    expect(screen.queryAllByTestId('map-node')).toHaveLength(0);
  });

  it('an open issue in the before-done callout opens the build lens with that issue selected', () => {
    tagAc(`${AC}/ac-57`);
    const issue = { id: 'i1', seq: 1, title: 'Totals off', status: 'open' };
    state.current = { status: 'ready', model: model('verify', { issues: [issue] } as unknown as Partial<SpecViewModel>) };
    renderPage();
    fireEvent.click(within(screen.getByTestId('before-done-callout')).getByRole('button', { name: /issue-1/ }));
    expect(screen.getByTestId('lens-build')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'issue-1' })).toBeInTheDocument();
  });
});

describe('spec-578 t-9: the done lens', () => {
  it('a done Spec opens on its record, with no map', () => {
    tagAc(`${AC}/ac-26`);
    state.current = { status: 'ready', model: model('done', { doc: { ...model('done').doc, statusChangedAt: '2026-09-20T00:00:00Z' } } as Partial<SpecViewModel>) };
    renderPage();
    expect(screen.getByTestId('done-lens')).toHaveTextContent(/This spec was completed on/);
    expect(screen.queryAllByTestId('map-node')).toHaveLength(0);
  });

  it('a build Spec read at the done level shows the preview', () => {
    tagAc(`${AC}/ac-26`);
    state.current = { status: 'ready', model: model('build') };
    renderPage();
    fireEvent.click(level(/done/i));
    expect(screen.getByTestId('done-lens')).toHaveTextContent('This spec will be completed');
  });
});

describe('spec-578 t-11: a live update keeps what the reader is reading', () => {
  it('a phase moved elsewhere carries a reader who was on the current phase along', () => {
    tagAc(`${AC}/ac-9`);
    state.current = { status: 'ready', model: model('build') };
    const { rerender } = renderPage();
    expect(screen.getByTestId('lens-build')).toBeInTheDocument();
    state.current = { status: 'ready', model: model('verify') };
    rerender(
      <MemoryRouter initialEntries={['/ns/mx/specs/spec-7']}>
        <Routes>
          <Route path="/:namespace/:memex/specs/:id" element={<SpecMapPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('lens-verify')).toBeInTheDocument();
  });

  it('a reader browsing another level stays on it when the phase moves elsewhere', () => {
    tagAc(`${AC}/ac-9`);
    state.current = { status: 'ready', model: model('build') };
    const { rerender } = renderPage();
    fireEvent.click(level(/specify/i));
    expect(screen.getByTestId('lens-specify')).toBeInTheDocument();
    state.current = { status: 'ready', model: model('verify') };
    rerender(
      <MemoryRouter initialEntries={['/ns/mx/specs/spec-7']}>
        <Routes>
          <Route path="/:namespace/:memex/specs/:id" element={<SpecMapPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('lens-specify')).toBeInTheDocument();
  });
});

describe('spec-578 t-10a: the Spec assistant works on the open Spec', () => {
  beforeEach(() => Object.values(chat).forEach((f) => typeof f === 'function' && f.mockClear()));

  it('binds the assistant to the Spec, as the tabbed page does, and unbinds on leave', () => {
    tagAc(`${AC}/ac-28`);
    state.current = { status: 'ready', model: model('build') };
    const { unmount } = renderPage();
    expect(chat.setDocId).toHaveBeenCalledWith('doc');
    expect(chat.setDoc).toHaveBeenCalledWith(expect.objectContaining({ id: 'doc' }));
    unmount();
    expect(chat.setDocId).toHaveBeenLastCalledWith(null);
    expect(chat.setDoc).toHaveBeenLastCalledWith(null);
    expect(chat.setNextStep).toHaveBeenLastCalledWith(null);
  });

  it("hands the assistant the gate line's own PhaseGate, and both change together", () => {
    tagAc(`${AC}/ac-29`);
    const open = { id: 'd1', seq: 1, title: 'Pick', status: 'open', createdAt: '', resolvedAt: null, options: [] };
    const first = model('specify', { decisions: [open] } as unknown as Partial<SpecViewModel>);
    state.current = { status: 'ready', model: first };
    const { rerender } = renderPage();
    const gateOf = (m: SpecViewModel) =>
      phaseGate(phaseGateFacts({ phase: m.doc.status, narrativeLastConsolidatedAt: null, decisions: m.decisions, acs: m.acs, tasks: m.tasks }));
    expect(chat.setNextStep).toHaveBeenLastCalledWith(gateOf(first));
    expect(screen.getByTestId('phase-directive')).toHaveTextContent(/1 Decision/);
    // The blocker changes: the decision is resolved — both move together.
    const second = model('specify', { decisions: [{ ...open, status: 'resolved' }] } as unknown as Partial<SpecViewModel>);
    state.current = { status: 'ready', model: second };
    rerender(
      <MemoryRouter initialEntries={['/ns/mx/specs/spec-7']}>
        <Routes>
          <Route path="/:namespace/:memex/specs/:id" element={<SpecMapPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(chat.setNextStep).toHaveBeenLastCalledWith(gateOf(second));
    expect(gateOf(second)).not.toEqual(gateOf(first));
  });
});

describe('spec-578 t-10c (ac-30): the assistant navigates the page to an item', () => {
  const rerenderPage = (rerender: (ui: React.ReactElement) => void) =>
    rerender(
      <MemoryRouter initialEntries={['/ns/mx/specs/spec-7']}>
        <Routes>
          <Route path="/:namespace/:memex/specs/:id" element={<SpecMapPage />} />
        </Routes>
      </MemoryRouter>,
    );
  const decision = { id: 'd1', seq: 1, title: 'Cache layer', status: 'resolved', options: [] };
  beforeEach(() => {
    chat.scaffoldNav = null;
    chat.setSpecMapNavigation.mockClear();
  });

  it('tells the assistant this surface can navigate, and stops on leave', () => {
    tagAc(`${AC}/ac-30`);
    state.current = { status: 'ready', model: model('build') };
    const { unmount } = renderPage();
    expect(chat.setSpecMapNavigation).toHaveBeenLastCalledWith(true);
    unmount();
    expect(chat.setSpecMapNavigation).toHaveBeenLastCalledWith(false);
  });

  it('a render_navigate to dec-N brings the map forward with the decision selected, from any lens', () => {
    tagAc(`${AC}/ac-30`);
    state.current = { status: 'ready', model: model('specify', { decisions: [decision] } as unknown as Partial<SpecViewModel>) };
    const { rerender } = renderPage();
    expect(screen.getByTestId('lens-specify')).toBeInTheDocument();
    chat.scaffoldNav = { target: { surface: 'spec', ref: 'dec-1' }, seq: 1 };
    rerenderPage(rerender);
    expect(screen.getByTestId('lens-build')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'dec-1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^dec-1\b/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('a navigation already pending when the page mounts is not replayed (#763 review M1)', () => {
    tagAc(`${AC}/ac-30`);
    chat.scaffoldNav = { target: { surface: 'spec', ref: 'dec-1' }, seq: 4 };
    state.current = { status: 'ready', model: model('specify', { decisions: [decision] } as unknown as Partial<SpecViewModel>) };
    const { rerender } = renderPage();
    expect(screen.getByTestId('lens-specify')).toBeInTheDocument();
    // A new navigation (a higher seq) is followed.
    chat.scaffoldNav = { target: { surface: 'spec', ref: 'dec-1' }, seq: 5 };
    rerenderPage(rerender);
    expect(screen.getByTestId('lens-build')).toBeInTheDocument();
  });

  it('an s-N target opens the specify lens; an unknown handle or another surface changes nothing', () => {
    tagAc(`${AC}/ac-30`);
    const section = { id: 's1', seq: 1, sectionType: 'overview', title: 'Overview', content: 'Why.' };
    state.current = { status: 'ready', model: model('build', { sections: [section], decisions: [decision] } as unknown as Partial<SpecViewModel>) };
    const { rerender } = renderPage();
    chat.scaffoldNav = { target: { surface: 'spec', ref: 'ac-99' }, seq: 1 };
    rerenderPage(rerender);
    expect(screen.getByTestId('lens-build')).toBeInTheDocument();
    chat.scaffoldNav = { target: { surface: 'scaffold', ref: 'dec-1' }, seq: 2 };
    rerenderPage(rerender);
    expect(screen.queryByRole('region', { name: 'dec-1' })).toBeNull();
    chat.scaffoldNav = { target: { surface: 'spec', ref: 's-1' }, seq: 3 };
    rerenderPage(rerender);
    expect(screen.getByTestId('lens-specify')).toBeInTheDocument();
  });
});

describe('spec-578 t-12 (issue-4): a ?comment=c-N link opens the comment where it lives', () => {
  const note = (id: string, seq: number, content: string) =>
    ({ id, seq, content, authorName: 'A reviewer', createdAt: '2026-09-30T10:00:00Z', resolvedAt: null, anchorSnippet: null, source: 'human', type: 'discussion' });
  function renderAt(query: string) {
    return render(
      <MemoryRouter initialEntries={[`/ns/mx/specs/spec-7${query}`]}>
        <Routes>
          <Route path="/:namespace/:memex/specs/:id" element={<SpecMapPage />} />
        </Routes>
      </MemoryRouter>,
    );
  }
  const section = { id: 's1', seq: 1, sectionType: 'overview', title: 'Overview', content: 'Why we build it.' };
  const decision = { id: 'd1', seq: 1, title: 'Cache layer', status: 'resolved', options: [] };

  it("a section's comment opens the specify lens on that comment's card in its section's rail (t-14)", () => {
    state.current = {
      status: 'ready',
      model: model('build', {
        sections: [section], decisions: [decision],
        commentsByItemId: new Map([['s1', [note('c1', 3, 'Read this first')]]]),
      } as unknown as Partial<SpecViewModel>),
    };
    renderAt('?comment=c-3');
    expect(screen.getByTestId('lens-specify')).toBeInTheDocument();
    const card = screen.getByTestId('rail-comment');
    expect(card).toHaveTextContent('Read this first');
    expect(card).toHaveAttribute('aria-current', 'true');
  });

  it("a decision's comment opens the map on the decision, where its comments are read", () => {
    state.current = {
      status: 'ready',
      model: model('specify', {
        sections: [section], decisions: [decision],
        commentsByItemId: new Map([['d1', [note('c2', 4, 'Why not Redis?')]]]),
      } as unknown as Partial<SpecViewModel>),
    };
    renderAt('?comment=c-4');
    expect(screen.getByTestId('lens-build')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'dec-1' })).getByTestId('item-comments')).toHaveTextContent('Why not Redis?');
  });

  it('the link is followed once: the param leaves the URL, so a remount cannot replay it (#764 review Q3)', () => {
    let search = '';
    function Probe() {
      search = useLocation().search;
      return null;
    }
    state.current = {
      status: 'ready',
      model: model('build', {
        sections: [section], decisions: [decision],
        commentsByItemId: new Map([['s1', [note('c1', 3, 'Read this first')]]]),
      } as unknown as Partial<SpecViewModel>),
    };
    render(
      <MemoryRouter initialEntries={['/ns/mx/specs/spec-7?comment=c-3&tab=x']}>
        <Routes>
          <Route path="/:namespace/:memex/specs/:id" element={<><SpecMapPage /><Probe /></>} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('rail-comment')).toHaveAttribute('aria-current', 'true');
    expect(search).toBe('?tab=x');
  });

  it('an unknown comment changes nothing', () => {
    state.current = { status: 'ready', model: model('build', { sections: [section] } as unknown as Partial<SpecViewModel>) };
    renderAt('?comment=c-99');
    expect(screen.getByTestId('lens-build')).toBeInTheDocument();
  });
});


describe('spec-609: the Manage spec menu, the tabbed page\'s Spec actions on the new page', () => {
  const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'Manage spec' }));
  const itemNames = () => screen.getAllByRole('menuitem').map((i) => i.textContent);

  it('sits right of the phase and posture switches, at the end of the Spec bar', () => {
    tagAc(`${AC609}/ac-1`);
    tagAc(`${AC609}/ac-6`);
    state.current = { status: 'ready', model: model('build') };
    renderPage();
    const menu = screen.getByRole('button', { name: 'Manage spec' });
    expect(menu).toHaveTextContent('Manage spec');
    const posture = screen.getByRole('button', { name: /you are reviewing/i });
    expect(menu.closest('[data-byline-end]')).toContainElement(posture);
    expect(posture.compareDocumentPosition(menu) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('lists the same actions as the tabbed page\'s menu, in the same order', () => {
    tagAc(`${AC609}/ac-2`);
    tagAc(`${AC609}/ac-6`);
    state.current = { status: 'ready', model: model('build') };
    renderPage();
    openMenu();
    expect(itemNames()).toEqual([
      'Rename', 'Share', 'Download MD', 'Spec Coding Agent', 'Create new version', 'Move to another memex', 'Archive',
    ]);
  });

  it('Archive asks why, through the archive dialog, never a bare confirm (spec-521)', () => {
    tagAc(`${AC609}/ac-4`);
    tagAc(`${AC609}/ac-7`);
    const confirm = vi.spyOn(window, 'confirm');
    state.current = { status: 'ready', model: model('build') };
    renderPage();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
    expect(screen.getByRole('dialog', { name: 'Archive spec' })).toBeInTheDocument();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('Create new version opens the version dialog', () => {
    tagAc(`${AC609}/ac-2`);
    state.current = { status: 'ready', model: model('build') };
    renderPage();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Create new version' }));
    expect(screen.getByRole('button', { name: 'Create version' })).toBeInTheDocument();
  });

  it('a reader without write access gets only Download MD, as on the tabbed page', () => {
    tagAc(`${AC609}/ac-3`);
    tagAc(`${AC609}/ac-6`);
    access.canWrite = false;
    state.current = { status: 'ready', model: model('build') };
    renderPage();
    openMenu();
    expect(itemNames()).toEqual(['Download MD']);
  });
});
