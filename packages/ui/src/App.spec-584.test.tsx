import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { act } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';
import type { SessionPayload } from './api/client';
import type { JourneyStateResponse } from './api/journey';
import { resetCachedJourneyState } from './journeys/journeyStateCache';

// spec-584 — the simple first run. RootRedirect sends a CONFIRMED-unactivated user
// (0 specs AND no MCP) who has never been shown the intro video to /welcome once;
// everyone else falls through to their own Memex. Nobody is auto-landed on the
// featured building-itself Memex any more (it is still in the session here, so the
// tests prove the router ignores it).
const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-584/acs/ac-${n}`;

const FEATURED = {
  memexId: 'mx-bi',
  slug: 'mindset-prod',
  memexSlug: 'memex-building-itself',
  name: 'memex-building-itself',
  kind: 'team' as const,
  role: 'member' as const,
  source: 'featured' as const,
};

let mockSession: SessionPayload;

/** A brand-new user: no name-capture pending, but never shown the video. */
function makeSession(): SessionPayload {
  return {
    user: {
      id: 'u-1',
      email: 'alice@example.com',
      name: 'Alice',
      status: 'active',
      emailVerified: true,
      videoWelcomedAt: null,
    },
    memberships: [
      {
        memexId: 'mx-alice',
        slug: 'alice',
        memexSlug: 'personal',
        name: 'Personal Memex',
        kind: 'personal' as const,
        role: 'administrator' as const,
      },
      FEATURED,
    ],
    currentMemexId: 'mx-alice',
    currentRole: 'administrator' as const,
    needsOnboarding: false,
    hiddenFeatures: [],
  } as unknown as SessionPayload;
}

function journeyState(hasSpec: boolean, mcpConnected = false): JourneyStateResponse {
  return {
    milestones: {
      identityConfirmed: true,
      mcpConnected,
      mcpToolCalled: false,
      hasSpec,
      hasResolvedDecision: false,
      hasAc: false,
      acVerified: false,
      planGrounded: false,
    },
    roleCoords: null,
    currentStepId: hasSpec ? 'done' : 'create-first-spec',
    steps: [],
    preview: false,
    canPreview: false,
  };
}

let journeyFetch: () => Promise<JourneyStateResponse> = () => new Promise(() => {});
const fetchJourneyStateApi = vi.fn(() => journeyFetch());

vi.mock('./api/journey', async () => {
  const real = await vi.importActual<typeof import('./api/journey')>('./api/journey');
  return { ...real, fetchJourneyStateApi: () => fetchJourneyStateApi() };
});
vi.mock('./hooks/useTelemetry', () => ({
  useTelemetry: () => ({ track: vi.fn(), optedOut: false, setOptOut: vi.fn() }),
  useTrackRouteChange: () => {},
  trackAnonymous: () => {},
  isOptedOut: () => false,
  telemetryEnabled: () => true,
  routeTemplate: (p: string) => p,
}));
vi.mock('./components/AuthContext', async () => {
  const real = await vi.importActual<typeof import('./components/AuthContext')>('./components/AuthContext');
  return {
    ...real,
    useAuth: () => ({
      session: mockSession,
      user: { name: 'Alice', email: 'alice@example.com', picture: '' },
      token: 'fake-token',
      isAuthenticated: true,
      authError: null,
      logout: vi.fn(),
      updateSession: vi.fn(),
      acceptSession: vi.fn(),
    }),
  };
});
vi.mock('./components/AppShell', () => ({
  AppShell: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('./components/ChatContext', () => ({
  ChatProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('./components/OrgConsentDialog', () => ({ OrgConsentDialog: () => null }));
vi.mock('./pages/WelcomePage', () => ({
  WelcomePage: () => <div data-testid="welcome-page" />,
}));

import { PostLoginRouter } from './App';

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="probe" data-path={loc.pathname} />;
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/*" element={<PostLoginRouter />} />
        <Route path="/mindset-prod/memex-building-itself/home" element={<LocationProbe />} />
        <Route path="/alice/personal/trails" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

const landing = () => screen.queryByTestId('probe')?.getAttribute('data-path');

describe('spec-584: video once, then your own Memex', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_GOOGLE_CLIENT_ID', 'test-client-id');
    resetCachedJourneyState();
    fetchJourneyStateApi.mockClear();
    journeyFetch = () => new Promise(() => {});
    mockSession = makeSession();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    resetCachedJourneyState();
  });

  it('a brand-new unactivated user who has never seen the video lands on /welcome', async () => {
    tagAc(AC(1));
    tagAc(AC(6));
    journeyFetch = () => Promise.resolve(journeyState(false));
    renderAt('/');
    await waitFor(() => expect(screen.getByTestId('welcome-page')).toBeTruthy());
  });

  it('once welcomed, the same user lands on their own personal Memex — not the video, not building-itself', async () => {
    tagAc(AC(2));
    tagAc(AC(3));
    tagAc(AC(4));
    tagAc(AC(6));
    mockSession = { ...mockSession, user: { ...mockSession.user, videoWelcomedAt: '2026-10-07T00:00:00.000Z' } } as SessionPayload;
    journeyFetch = () => Promise.resolve(journeyState(false));
    renderAt('/');
    await waitFor(() => expect(landing()).toBe('/alice/personal/trails'));
    expect(screen.queryByTestId('welcome-page')).toBeNull();
  });

  it('a user with a spec is never sent to the video', async () => {
    tagAc(AC(6));
    journeyFetch = () => Promise.resolve(journeyState(true));
    renderAt('/');
    await waitFor(() => expect(landing()).toBe('/alice/personal/trails'));
  });

  it('a spec-less but MCP-connected user is never sent to the video', async () => {
    tagAc(AC(6));
    journeyFetch = () => Promise.resolve(journeyState(false, true));
    renderAt('/');
    await waitFor(() => expect(landing()).toBe('/alice/personal/trails'));
  });

  it('a FAILED journey read never walls — falls through to the own Memex', async () => {
    tagAc(AC(6));
    vi.useFakeTimers();
    try {
      journeyFetch = () => Promise.reject(new Error('blip'));
      renderAt('/');
      await act(async () => {
        await vi.runAllTimersAsync();
      });
      expect(landing()).toBe('/alice/personal/trails');
      expect(screen.queryByTestId('welcome-page')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('the onboarding-wizard kill-switch turns the first-run video off', async () => {
    tagAc(AC(6));
    mockSession = { ...mockSession, hiddenFeatures: ['onboarding-wizard'] } as SessionPayload;
    journeyFetch = () => Promise.resolve(journeyState(false));
    renderAt('/');
    await waitFor(() => expect(landing()).toBe('/alice/personal/trails'));
  });
});

const SRC_DIR = dirname(fileURLToPath(import.meta.url));
const appSource = readFileSync(join(SRC_DIR, 'App.tsx'), 'utf8');
const appShellSource = readFileSync(join(SRC_DIR, 'components', 'AppShell.tsx'), 'utf8');

describe('spec-584 ac-4: the router never auto-lands on the featured Memex', () => {
  it('no RootRedirect branch reads a source===\'featured\' membership', () => {
    tagAc(AC(4));
    tagAc(AC(6));
    expect(appSource).not.toMatch(/m\.source\s*===\s*'featured'/);
  });
});

describe('spec-584 ac-5: the video stays reachable from the account menu', () => {
  it('the "Watch intro video" entry links to the registered /welcome route', () => {
    tagAc(AC(5));
    expect(appShellSource).toContain('Watch intro video');
    expect(appShellSource).toMatch(/to="\/welcome"/);
    expect(appSource).toMatch(/path="\/welcome"[\s\S]*?WelcomePage/);
  });
});
