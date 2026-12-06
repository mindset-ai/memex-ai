// spec-648 — the Inbox page: Drift and Issues as two tabs, the viewer's own items by
// default with an Everyone toggle, one Ask button for the active tab's agent, and the
// old /drift and /issues addresses redirecting to the matching tab.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { driftScopeOf, inboxScopeOf } from './inboxScope';

const SPEC = 'mindset-prod/memex-building-itself/specs/spec-648';
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;

// The real Opening*Controllers, over a stubbed chat context that records the mode moves.
const mode = vi.hoisted(() => ({ entered: [] as string[], left: [] as string[] }));
vi.mock('../components/ChatContext', () => ({
  useChat: () => chat,
}));
const chat = vi.hoisted(() => ({
  enterDriftMode: () => mode.entered.push('drift'),
  exitDriftMode: () => mode.left.push('drift'),
  enterIssuesMode: () => mode.entered.push('issues'),
  exitScopedMode: () => mode.left.push('issues'),
}));
vi.mock('../components/ChatPanel', () => ({ ChatPanel: () => <div data-testid="chat-panel" /> }));
vi.mock('../components/PageHeader', () => ({
  PageHeader: ({ title, actions }: { title: string; actions?: React.ReactNode }) => (
    <div>
      <h1>{title}</h1>
      {actions}
    </div>
  ),
}));
// The tab bodies are covered by DriftInbox.test / IssuesList.test; here they report
// the scope they were handed.
vi.mock('./DriftInbox', () => ({
  DriftInbox: ({ scope, openCount }: { scope: string; openCount?: number | null }) => (
    <div data-testid="drift-tab-body">
      drift:{scope}
      <span data-testid="drift-open-count">{String(openCount)}</span>
    </div>
  ),
}));

// spec-669 dec-8: the Inbox reads the viewer's drift count to choose the Drift tab's
// default view, and both counts to label the views.
const inboxCounts = vi.hoisted(() => ({
  value: { counts: { drift: 1, issues: 0, total: 1, driftOpen: 4 }, settled: true } as {
    counts: { drift: number; issues: number; total: number; driftOpen: number } | null;
    settled: boolean;
  },
}));
vi.mock('../hooks/useInboxCount', () => ({ useInboxCounts: () => inboxCounts.value }));
vi.mock('./IssuesList', () => ({
  IssuesList: ({ scope, onShowEveryone }: { scope: string; onShowEveryone: () => void }) => (
    <div data-testid="issues-tab-body">
      issues:{scope}
      <button type="button" onClick={onShowEveryone}>show everyone</button>
    </div>
  ),
}));

// This Memex's feature state: every feature shows unless a test switches one off.
const features = vi.hoisted(() => ({
  status: 'unavailable' as 'unavailable' | 'ready',
  off: new Set<string>(),
}));
vi.mock('../components/features/MemexFeatures', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../components/features/MemexFeatures')>();
  return {
    ...actual,
    useMemexFeatures: () => ({
      ...actual.useMemexFeatures(),
      status: features.status,
      shows: (slug: string) => !features.off.has(slug),
    }),
  };
});

import { Inbox, InboxRedirect } from './Inbox';
import { useAgentPanel } from '../components/chat/agentPanel';

function Where() {
  const location = useLocation();
  return <div data-testid="where">{`${location.pathname}${location.search}`}</div>;
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/:namespace/:memex/inbox" element={<><Inbox /><Where /></>} />
        <Route path="/:namespace/:memex/drift" element={<InboxRedirect tab="drift" />} />
        <Route path="/:namespace/:memex/issues" element={<InboxRedirect tab="issues" />} />
      </Routes>
    </MemoryRouter>,
  );
}

const search = () => new URLSearchParams(screen.getByTestId('where').textContent!.split('?')[1] ?? '');

beforeEach(() => {
  inboxCounts.value = { counts: { drift: 1, issues: 0, total: 1, driftOpen: 4 }, settled: true };
  features.status = 'unavailable';
  features.off.clear();
  mode.entered.length = 0;
  mode.left.length = 0;
  for (const agent of ['drift', 'issues'] as const) {
    const { result } = renderHook(() => useAgentPanel(agent));
    act(() => result.current.setOpen(false));
  }
});

describe('Inbox — tabs and scope (ac-3)', () => {
  it('opens on the Drift tab, assigned to me, with the drift agent mode entered', () => {
    tagAc(AC(3));
    tagAc(AC(6));
    renderAt('/acme/main/inbox');
    expect(screen.getByRole('heading', { name: 'Inbox' })).toBeInTheDocument();
    expect(screen.getByTestId('inbox-tab-drift')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('drift-tab-body')).toHaveTextContent('drift:me');
    expect(screen.getByTestId('inbox-scope-me')).toHaveAttribute('aria-checked', 'true');
    expect(mode.entered).toEqual(['drift']);
  });

  it('with Drift switched off and Issues on, a bare /inbox opens on the Issues tab', () => {
    tagAc(AC(3));
    features.status = 'ready';
    features.off.add('drift');
    renderAt('/acme/main/inbox');
    expect(screen.getByTestId('inbox-tab-issues')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('issues-tab-body')).toHaveTextContent('issues:me');
    expect(mode.entered).toEqual(['issues']);
  });

  it('an explicit ?tab=drift is honoured even with Drift switched off', () => {
    tagAc(AC(3));
    features.status = 'ready';
    features.off.add('drift');
    renderAt('/acme/main/inbox?tab=drift');
    expect(screen.getByTestId('inbox-tab-drift')).toHaveAttribute('aria-selected', 'true');
  });

  it('the Issues tab shows issues, swapping the agent mode with the tab', async () => {
    tagAc(AC(3));
    renderAt('/acme/main/inbox');
    fireEvent.click(screen.getByTestId('inbox-tab-issues'));
    expect(screen.getByTestId('issues-tab-body')).toHaveTextContent('issues:me');
    expect(search().get('tab')).toBe('issues');
    await waitFor(() => expect(mode.left).toEqual(['drift']));
    expect(mode.entered).toEqual(['drift', 'issues']);
  });

  it('the Everyone toggle widens the active tab and is written to the URL', () => {
    tagAc(AC(3));
    renderAt('/acme/main/inbox?tab=issues');
    fireEvent.click(screen.getByTestId('inbox-scope-everyone'));
    expect(screen.getByTestId('issues-tab-body')).toHaveTextContent('issues:everyone');
    expect(search().get('scope')).toBe('everyone');
    fireEvent.click(screen.getByTestId('inbox-scope-me'));
    expect(screen.getByTestId('issues-tab-body')).toHaveTextContent('issues:me');
  });

  it("the Issues tab's empty-state offer flips the toggle to Everyone", () => {
    tagAc(AC(3));
    renderAt('/acme/main/inbox?tab=issues');
    fireEvent.click(screen.getByText('show everyone'));
    expect(screen.getByTestId('inbox-scope-everyone')).toHaveAttribute('aria-checked', 'true');
  });

  it('switching tab drops the other tab\'s filters but keeps the scope', () => {
    tagAc(AC(3));
    renderAt('/acme/main/inbox?tab=drift&doc=std-1&scope=me');
    fireEvent.click(screen.getByTestId('inbox-tab-issues'));
    expect(search().get('doc')).toBeNull();
    expect(search().get('scope')).toBe('me');
  });
});

describe('Inbox — the agent opens on demand (ac-1)', () => {
  it('arrives with no agent panel; Ask opens the active tab\'s agent', () => {
    tagAc(AC(1));
    tagAc(AC(10));
    renderAt('/acme/main/inbox');
    expect(screen.queryByTestId('inbox-assistant-panel')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('ask-agent-button'));
    expect(screen.getByTestId('inbox-assistant-panel')).toBeInTheDocument();
    // The Issues agent is a different agent: its panel is still closed.
    fireEvent.click(screen.getByTestId('inbox-tab-issues'));
    expect(screen.queryByTestId('inbox-assistant-panel')).not.toBeInTheDocument();
    // …and back on Drift, the drift agent is still open.
    fireEvent.click(screen.getByTestId('inbox-tab-drift'));
    expect(screen.getByTestId('inbox-assistant-panel')).toBeInTheDocument();
  });
});

describe('Inbox — old addresses redirect to the matching tab (ac-5)', () => {
  it('/drift?doc=std-1&drift=c9 opens the Drift tab with its query, on Everyone', () => {
    tagAc(AC(5));
    tagAc(AC(7));
    renderAt('/acme/main/drift?doc=std-1&drift=c9');
    expect(screen.getByTestId('where').textContent).toMatch(/^\/acme\/main\/inbox\?/);
    expect(search().get('tab')).toBe('drift');
    expect(search().get('doc')).toBe('std-1');
    expect(search().get('drift')).toBe('c9');
    // A link to one item is never hidden behind "Assigned to me".
    expect(screen.getByTestId('drift-tab-body')).toHaveTextContent('drift:everyone');
  });

  it('/issues?scope=everyone&phases=build opens the Issues tab with its query', () => {
    tagAc(AC(5));
    tagAc(AC(7));
    renderAt('/acme/main/issues?scope=everyone&phases=build');
    expect(search().get('tab')).toBe('issues');
    expect(search().get('phases')).toBe('build');
    expect(screen.getByTestId('issues-tab-body')).toHaveTextContent('issues:everyone');
  });
});

describe('inboxScopeOf (ac-6)', () => {
  it('defaults to me, honours an explicit scope, and opens deep-links on everyone', () => {
    tagAc(AC(6));
    expect(inboxScopeOf(new URLSearchParams(''))).toBe('me');
    expect(inboxScopeOf(new URLSearchParams('scope=everyone'))).toBe('everyone');
    expect(inboxScopeOf(new URLSearchParams('doc=std-1'))).toBe('everyone');
    expect(inboxScopeOf(new URLSearchParams('drift=c-1'))).toBe('everyone');
    expect(inboxScopeOf(new URLSearchParams('doc=std-1&scope=me'))).toBe('me');
  });
});

// spec-669 dec-8 (ac-20, ac-27): the Drift tab opens on what is there.
describe('spec-669 — the Drift tab opens on what is there', () => {
  const AC20 = 'mindset-prod/memex-building-itself/specs/spec-669/acs/ac-20';
  const AC27 = 'mindset-prod/memex-building-itself/specs/spec-669/acs/ac-27';

  it('opens on Assigned to me when the viewer has drift of their own, and shows both counts', () => {
    tagAc(AC20);
    tagAc(AC27);
    renderAt('/acme/main/inbox');
    expect(screen.getByTestId('drift-tab-body')).toHaveTextContent('drift:me');
    expect(screen.getByTestId('inbox-scope-me-count')).toHaveTextContent('1');
    expect(screen.getByTestId('inbox-scope-everyone-count')).toHaveTextContent('4');
    expect(screen.getByTestId('drift-open-count')).toHaveTextContent('4');
  });

  it('opens on Everyone when nothing is assigned to the viewer', () => {
    tagAc(AC20);
    tagAc(AC27);
    inboxCounts.value = { counts: { drift: 0, issues: 0, total: 0, driftOpen: 81 }, settled: true };
    renderAt('/acme/main/inbox');
    expect(screen.getByTestId('drift-tab-body')).toHaveTextContent('drift:everyone');
    expect(screen.getByTestId('inbox-scope-everyone')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('inbox-scope-everyone-count')).toHaveTextContent('81');
  });

  it('waits for the count rather than opening on a view it would then leave', () => {
    tagAc(AC27);
    inboxCounts.value = { counts: null, settled: false };
    renderAt('/acme/main/inbox');
    expect(screen.queryByTestId('drift-tab-body')).toBeNull();
    expect(screen.queryByTestId('inbox-scope')).toBeNull();
  });

  it('a chosen view is kept, whatever the counts say', () => {
    tagAc(AC20);
    inboxCounts.value = { counts: { drift: 0, issues: 0, total: 0, driftOpen: 5 }, settled: true };
    renderAt('/acme/main/inbox?scope=me');
    expect(screen.getByTestId('drift-tab-body')).toHaveTextContent('drift:me');
  });

  it('shows no counts on the views of the Issues tab', () => {
    tagAc(AC27);
    renderAt('/acme/main/inbox?tab=issues');
    expect(screen.queryByTestId('inbox-scope-me-count')).toBeNull();
  });
});

describe('driftScopeOf (spec-669 ac-27)', () => {
  it('reads an explicit scope, opens links on Everyone, and otherwise follows the viewer\'s count', () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-669/acs/ac-27');
    expect(driftScopeOf(new URLSearchParams('scope=me'), 0)).toBe('me');
    expect(driftScopeOf(new URLSearchParams('scope=everyone'), 3)).toBe('everyone');
    expect(driftScopeOf(new URLSearchParams('doc=std-1'), 3)).toBe('everyone');
    expect(driftScopeOf(new URLSearchParams('drift=c-1'), 3)).toBe('everyone');
    expect(driftScopeOf(new URLSearchParams(''), 3)).toBe('me');
    expect(driftScopeOf(new URLSearchParams(''), 0)).toBe('everyone');
    expect(driftScopeOf(new URLSearchParams(''), null)).toBeNull();
  });
});
