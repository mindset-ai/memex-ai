import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { ThemeProvider } from './ThemeContext';

// spec-648 dec-2: the sidebar has ONE Inbox item (no Drift, no Build Issues), badged
// with the viewer's own open items, read from the count-only `…/inbox/count` route. A
// refresh never asks for rows, and a zero shows no badge.
//
// Mounted through AppShell with the real hook, the real API client and a stubbed
// network, so the assertion is on what the sidebar renders and on the requests that
// actually leave the page.
const SPEC = 'mindset-prod/memex-building-itself/specs/spec-648';
const AC_ONE_ITEM = `${SPEC}/acs/ac-4`;
const AC_BADGE = `${SPEC}/acs/ac-9`;

const TEAM_ADMIN = {
  memexId: 'm1',
  slug: 'acme',
  memexSlug: 'team',
  name: 'Acme Inc',
  memexName: 'Team',
  kind: 'team' as const,
  role: 'administrator' as const,
};

const session = {
  user: { id: 'u1', name: 'Tester', email: 't@acme.test' },
  memberships: [TEAM_ADMIN],
  currentMemexId: 'm1',
};

vi.mock('./AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'u1', name: 'Tester', email: 't@acme.test' },
    session,
    logout: vi.fn(),
  }),
}));
vi.mock('./whats-new/WhatsNewContext', () => ({
  useWhatsNew: () => ({
    available: true,
    hasUnseen: false,
    openPopup: vi.fn(),
    registerMenuAnchor: vi.fn(),
  }),
}));
vi.mock('./MemexSwitcher', () => ({ MemexSwitcher: () => <div data-testid="memex-switcher" /> }));
vi.mock('./InviteMembersDialog', () => ({ InviteMembersDialog: () => <div data-testid="invite-dialog" /> }));
vi.mock('../hooks/useMemexAccess', () => ({
  useMemexAccess: () => ({ isAuthenticated: true, isVisitedReadOnly: false }),
}));
vi.mock('../journeys/journeyStateCache', () => ({
  getCachedJourneyState: () => ({ journeyMilestones: { mcpConnected: true } }),
}));
vi.mock('../api/journey', () => ({
  fetchJourneyStateApi: () => Promise.resolve({ journeyMilestones: { mcpConnected: true } }),
}));
vi.mock('../hooks/useTelemetry', () => ({
  useTelemetry: () => ({ track: vi.fn(), optedOut: false, setOptOut: vi.fn() }),
}));

// The SSE bus: every subscriber's refresh callback is captured so the test can fire
// the event the badge reacts to.
// The hook hands its consumer a batch of changes, or null for "unknown, refetch
// everything" (a reconnect). A live refresh here is the null case.
const sseCallbacks = new Set<(changes: null) => void>();
vi.mock('../hooks/useDocChangeStream', () => ({
  useDocChangeStream: (_docId: unknown, onChange: (changes: null) => void) => {
    sseCallbacks.add(onChange);
  },
}));

import { AppShell } from './AppShell';

let mine = { drift: 2, issues: 3, total: 5 };
const requested: string[] = [];

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

const pathOf = (url: string) => url.split('?')[0];
const isCountRoute = (url: string) => /\/inbox\/count$/.test(pathOf(url));
const isRowRoute = (url: string) => /\/(drift|issues-list)$/.test(pathOf(url));

beforeEach(() => {
  mine = { drift: 2, issues: 3, total: 5 };
  requested.length = 0;
  sseCallbacks.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = urlOf(input);
      requested.push(url);
      if (isCountRoute(url)) return jsonResponse(mine);
      if (isRowRoute(url)) return jsonResponse({ items: [], nextCursor: null, total: 0 });
      return new Response('{}', { status: 404 });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function mountShell() {
  render(
    <ThemeProvider>
      <MemoryRouter initialEntries={['/acme/team/specs']}>
        <AppShell>
          <div data-testid="page-content">page</div>
        </AppShell>
      </MemoryRouter>
    </ThemeProvider>,
  );
}

describe('spec-648: one Inbox item, badged with the viewer\'s open items', () => {
  it('shows Inbox in place of Drift and Build Issues', async () => {
    tagAc(AC_ONE_ITEM);
    mountShell();
    const inbox = await screen.findByRole('link', { name: /^Inbox/ });
    expect(inbox).toHaveAttribute('href', '/acme/team/inbox');
    // The old Drift inbox item (optionally with its count badge) — not spec-650's "Drift map".
    expect(screen.queryByRole('link', { name: /^Drift\s*\d*$/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /Build Issues/ })).toBeNull();
  });

  it('badges the total from the count route, without fetching rows', async () => {
    tagAc(AC_ONE_ITEM);
    tagAc(AC_BADGE);
    mountShell();
    await waitFor(() => expect(screen.getByTestId('inbox-nav-badge')).toHaveTextContent(/^5$/));
    expect(requested.filter(isCountRoute).length).toBeGreaterThan(0);
    expect(requested.filter(isRowRoute)).toStrictEqual([]);
  });

  it('shows no badge when nothing is the viewer\'s', async () => {
    tagAc(AC_BADGE);
    mine = { drift: 0, issues: 0, total: 0 };
    mountShell();
    await waitFor(() => expect(requested.filter(isCountRoute).length).toBeGreaterThan(0));
    expect(screen.queryByTestId('inbox-nav-badge')).toBeNull();
  });

  it('a live refresh re-reads only the count route and shows the new number', async () => {
    tagAc(AC_BADGE);
    mountShell();
    await waitFor(() => expect(screen.getByTestId('inbox-nav-badge')).toHaveTextContent(/^5$/));

    const countCallsBefore = requested.filter(isCountRoute).length;
    expect(sseCallbacks.size).toBeGreaterThan(0);

    mine = { drift: 4, issues: 3, total: 7 };
    act(() => {
      for (const refresh of sseCallbacks) refresh(null);
    });

    await waitFor(() => expect(screen.getByTestId('inbox-nav-badge')).toHaveTextContent(/^7$/));
    expect(requested.filter(isCountRoute).length).toBeGreaterThan(countCallsBefore);
    expect(requested.filter(isRowRoute)).toStrictEqual([]);
  });
});
