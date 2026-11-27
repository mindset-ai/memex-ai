import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { ThemeProvider } from './ThemeContext';

// spec-605 t-5: the Drift count in the sidebar (spec-646: on the Inbox item) shows the TRUE number of open items, read from the
// count-only route, and a refresh never asks for a page of inbox rows.
//
// Mounted through AppShell with the real hook, the real API client and a stubbed
// network, so the assertion is on the number the sidebar renders and on the requests
// that actually leave the page. The list endpoint answers a capped page of 50 with a
// larger total, which is exactly what a badge counting rows would render.
const SPEC = 'mindset-prod/memex-building-itself/specs/spec-605';
const AC_BADGE_READS_COUNT = `${SPEC}/acs/ac-19`;
const AC_BADGE_TRUE_NUMBER = `${SPEC}/acs/ac-8`;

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

let openCount = 137;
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
const isCountRoute = (url: string) => /\/drift\/count$/.test(pathOf(url));
const isListRoute = (url: string) => /\/drift$/.test(pathOf(url));

beforeEach(() => {
  openCount = 137;
  requested.length = 0;
  sseCallbacks.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = urlOf(input);
      requested.push(url);
      if (isCountRoute(url)) return jsonResponse({ count: openCount });
      if (isListRoute(url)) {
        // A capped first page: 50 rows of a larger inbox.
        const items = Array.from({ length: 50 }, (_, i) => ({ commentId: `row-${i}` }));
        return jsonResponse({ items, nextCursor: 'next-page', total: openCount });
      }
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

describe('spec-605 t-5: the Drift nav badge reads the count-only route', () => {
  it('renders the count route value above 50, without fetching inbox rows', async () => {
    tagAc(AC_BADGE_READS_COUNT);
    tagAc(AC_BADGE_TRUE_NUMBER);
    mountShell();

    await waitFor(() => expect(screen.getByTestId('inbox-nav-badge')).toHaveTextContent(/^137$/));
    // The precondition the claim rests on: the count route was actually asked.
    expect(requested.filter(isCountRoute).length).toBeGreaterThan(0);
    expect(requested.filter(isListRoute)).toStrictEqual([]);
  });

  it('a live refresh re-reads only the count route and shows the new number', async () => {
    tagAc(AC_BADGE_READS_COUNT);
    tagAc(AC_BADGE_TRUE_NUMBER);
    mountShell();
    await waitFor(() => expect(screen.getByTestId('inbox-nav-badge')).toHaveTextContent(/^137$/));

    const countCallsBefore = requested.filter(isCountRoute).length;
    expect(sseCallbacks.size).toBeGreaterThan(0);

    openCount = 212;
    act(() => {
      for (const refresh of sseCallbacks) refresh(null);
    });

    await waitFor(() => expect(screen.getByTestId('inbox-nav-badge')).toHaveTextContent(/^212$/));
    expect(requested.filter(isCountRoute).length).toBeGreaterThan(countCallsBefore);
    expect(requested.filter(isListRoute)).toStrictEqual([]);
  });
});
