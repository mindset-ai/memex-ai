// spec-649 — Memex keys and the Scaffold are tabs of Memex settings now, so their old
// addresses forward there, and no deploy-wide hide-list can unregister a route.
//
// The real PostLoginRouter route tree is mounted; the tenant shell is stubbed and the
// settings page is a sentinel that echoes the tab in the URL, so the test isolates routing.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { ReactNode } from 'react';
import type { SessionPayload } from './api/client';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-649/acs/ac-${n}`;

let mockSession: SessionPayload;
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
    ],
    currentMemexId: 'mx-alice',
    currentRole: 'administrator' as const,
    needsOnboarding: false,
  };
}

// useAuth is read by PostLoginRouter (route gate), TenantLayout (membership) and
// RootRedirect (default landing). Stub it with the mutable fixture; keep the real
// computeDefaultLanding so the redirect target is the genuine /specs path.
vi.mock('./components/AuthContext', async () => {
  const real = await vi.importActual<typeof import('./components/AuthContext')>(
    './components/AuthContext',
  );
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

// Stub the tenant chrome to passthroughs so TenantLayout renders its <Outlet/>
// without dragging in AppShell (concurrently edited) or chat/consent providers.
vi.mock('./components/AppShell', () => ({
  AppShell: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('./components/ChatContext', () => ({
  ChatProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('./components/OrgConsentDialog', () => ({
  OrgConsentDialog: () => null,
}));

// Sentinel for the settings page: it echoes the tab the URL asked for.
vi.mock('./pages/MemexSettings', async () => {
  const { useSearchParams } = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    MemexSettings: () => {
      const [params] = useSearchParams();
      return <div data-testid="memex-settings-page" data-tab={params.get('tab') ?? ''} />;
    },
  };
});

import { PostLoginRouter } from './App';

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="probe" data-path={`${loc.pathname}${loc.search}`} />;
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/*" element={<PostLoginRouter />} />
      </Routes>
      <Routes>
        <Route path="*" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('spec-649: old settings addresses forward to Memex settings tabs', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_GOOGLE_CLIENT_ID', 'test-client-id');
    mockSession = makeSession();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('/keys opens Memex settings on the Keys tab', async () => {
    tagAc(AC(12));
    tagAc(AC(1));
    renderAt('/alice/personal/keys');
    const page = await screen.findByTestId('memex-settings-page');
    expect(page.getAttribute('data-tab')).toBe('keys');
    expect(screen.getByTestId('probe').getAttribute('data-path')).toBe('/alice/personal/settings?tab=keys');
  });

  it('/scaffold opens Memex settings on the Agent instructions tab', async () => {
    tagAc(AC(9));
    tagAc(AC(1));
    renderAt('/alice/personal/scaffold');
    const page = await screen.findByTestId('memex-settings-page');
    expect(page.getAttribute('data-tab')).toBe('agent-instructions');
    await waitFor(() =>
      expect(screen.getByTestId('probe').getAttribute('data-path')).toBe(
        '/alice/personal/settings?tab=agent-instructions',
      ),
    );
  });
});
