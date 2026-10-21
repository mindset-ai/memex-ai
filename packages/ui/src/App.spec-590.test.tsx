import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useParams } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { ReactNode } from 'react';
import { MILESTONES_DISABLED_MESSAGE } from '@memex/shared';
import type { SessionPayload } from './api/client';

// spec-590 t-14 — the milestones routes in the real route tree (PostLoginRouter):
//   - `milestones` and `milestones/:handle` render their pages while the switch is on;
//   - with the switch off, either URL (a bookmark or a shared ms-N link) shows the fixed
//     sentence instead of a bare not-found, with a link to Memex settings for org
//     admins only (ac-38, ac-10, std-34).
// The pages themselves are t-15's and t-16's; sentinels stand in for them here so this
// test pins only the routing and the gate.

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

let mockSession: SessionPayload;
function makeSession(role: 'administrator' | 'member'): SessionPayload {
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
        memexId: 'mx-team',
        slug: 'acme',
        memexSlug: 'team',
        name: 'Acme',
        kind: 'team' as const,
        role,
      },
    ],
    currentMemexId: 'mx-team',
    currentRole: role,
    needsOnboarding: false,
    hiddenFeatures: [],
  };
}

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
vi.mock('./components/AppShell', () => ({
  AppShell: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('./components/ChatContext', () => ({
  ChatProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('./components/OrgConsentDialog', () => ({ OrgConsentDialog: () => null }));
vi.mock('./components/PageHeader', () => ({
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));

const { switchRead } = vi.hoisted(() => ({ switchRead: { enabled: false } }));
vi.mock('./api/milestonesSwitch', () => ({
  fetchMilestonesSwitch: () =>
    Promise.resolve({ memexId: 'mx-team', milestonesEnabled: switchRead.enabled, milestoneTagGroup: 'milestone' }),
}));

vi.mock('./pages/Milestones', () => ({
  Milestones: () => <div data-testid="milestones-list-page">list</div>,
}));
vi.mock('./pages/MilestonePage', () => ({
  MilestonePage: () => {
    const { handle } = useParams<{ handle: string }>();
    return <div data-testid="milestone-page" data-handle={handle} />;
  },
}));

import { PostLoginRouter } from './App';

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/*" element={<PostLoginRouter />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('spec-590 t-14: milestones routes gated by the switch', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_GOOGLE_CLIENT_ID', 'test-client-id');
    switchRead.enabled = false;
    mockSession = makeSession('member');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('switch on: /milestones renders the Milestones page', async () => {
    tagAc(AC(1));
    switchRead.enabled = true;
    renderAt('/acme/team/milestones');
    expect(await screen.findByTestId('milestones-list-page')).toBeInTheDocument();
    expect(screen.queryByText(MILESTONES_DISABLED_MESSAGE)).not.toBeInTheDocument();
  });

  it('switch on: /milestones/ms-3 renders the milestone page with its handle', async () => {
    tagAc(AC(1));
    switchRead.enabled = true;
    renderAt('/acme/team/milestones/ms-3');
    const page = await screen.findByTestId('milestone-page');
    expect(page.getAttribute('data-handle')).toBe('ms-3');
  });

  it('switch off, a member: the fixed sentence, and no settings link', async () => {
    tagAc(AC(38));
    tagAc(AC(10));
    renderAt('/acme/team/milestones');
    expect(await screen.findByText(MILESTONES_DISABLED_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByTestId('milestones-list-page')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /memex settings/i })).not.toBeInTheDocument();
  });

  it('switch off, an org admin on a shared ms-N link: the sentence plus a link to settings', async () => {
    tagAc(AC(38));
    tagAc(AC(10));
    mockSession = makeSession('administrator');
    renderAt('/acme/team/milestones/ms-7');
    expect(await screen.findByText(MILESTONES_DISABLED_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByTestId('milestone-page')).not.toBeInTheDocument();
    const link = screen.getByRole('link', { name: /memex settings/i });
    expect(link.getAttribute('href')).toBe('/acme/team/settings');
  });

  it('the page and the server word the refusal identically (one shared constant)', () => {
    tagAc(AC(38));
    expect(MILESTONES_DISABLED_MESSAGE).toBe(
      'Milestones is not enabled for this Memex. An org admin can turn it on in Memex settings.',
    );
  });
});
