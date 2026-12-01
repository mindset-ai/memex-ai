import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { ReactNode } from 'react';
import type { SessionPayload } from './api/client';

// spec-646 — the sidebar and the landing.
//   ac-1 / ac-10: a bare Memex URL (and the /home landing every switch goes through)
//                 lands on Specs, never Trails.
//   ac-4 / ac-5 / ac-11: old addresses land on the new home of their content —
//                 /pulse → Specs, /qa-reports → Specs with the QA filter,
//                 /scaffold → Memex settings → Agent instructions.
//   ac-2 / ac-3 / ac-9 / ac-8: one flat list, no group headings, in the agreed order,
//                 with none of the pages that left the sidebar.
//
// The route half mounts the real PostLoginRouter; a probe route outside it out-ranks
// the `/*` splat, so it records exactly where a redirect chain ends (path + query).

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-646/acs/ac-${n}`;

// Mutable session fixture — each describe block sets it before rendering.
// `alice/personal` is the personal membership, so computeDefaultLanding (kept
// real) resolves the default landing to the canonical /alice/personal/home,
// which forwards to the chosen default surface (spec-646: Specs).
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

// useAuth is read by PostLoginRouter (route gate), TenantLayout (membership),
// RootRedirect (default landing) and AppShell (nav). Stub it with the mutable
// fixture; keep the real computeDefaultLanding so the redirect target is the
// genuine /specs path.
// ms-9: the tenant landing waits for the Milestones switch (Milestones-on Memexes open
// there). These tests are about where everything else lands, so the switch reads off.
vi.mock('./api/milestonesSwitch', () => ({
  fetchMilestonesSwitch: () => Promise.resolve({ memexId: 'm1', milestonesEnabled: false, milestoneTagGroup: 'milestone' }),
}));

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
// without dragging in ChatProvider / OrgConsentDialog. NOTE: the route tests
// rely on the real AppShell passthrough being cheap, so it is stubbed here too;
// the nav tests below import the real AppShell from a separate render path.
vi.mock('./components/ChatContext', () => ({
  ChatProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('./components/OrgConsentDialog', () => ({
  OrgConsentDialog: () => null,
}));

// MemexSwitcher makes API calls when mounted — stub (the real AppShell renders it).
vi.mock('./components/MemexSwitcher', () => ({
  MemexSwitcher: () => <div data-testid="memex-switcher" />,
}));

// RootRedirect reads journey state before it lands someone; a has-spec user goes
// straight to their tenant's canonical /home → the default surface.
vi.mock('./api/journey', async () => {
  const real = await vi.importActual<typeof import('./api/journey')>('./api/journey');
  return {
    ...real,
    fetchJourneyStateApi: () =>
      Promise.resolve({
        journeyMilestones: { identityConfirmed: true, mcpConnected: false, mcpToolCalled: false, hasSpec: true, /* spec-470 dec-9: a has-spec user lands deterministically on the Specs board; spec-less now auto-lands on /home */ hasResolvedDecision: false, hasAc: false, acVerified: false, planGrounded: false },
        roleCoords: null,
        currentStepId: 'create-spec',
        steps: [{ id: 'identity', attained: true }, { id: 'create-spec', attained: false }],
        preview: false,
        canPreview: false,
      }),
  };
});

import { PostLoginRouter } from './App';
import { AppShell } from './components/AppShell';
import { ThemeProvider } from './components/ThemeContext';

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="probe" data-path={loc.pathname} data-search={loc.search} />;
}

function renderAt(path: string) {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/*" element={<PostLoginRouter />} />
          <Route path="/alice/personal/specs" element={<LocationProbe />} />
          <Route path="/alice/personal/settings" element={<LocationProbe />} />
          <Route path="/alice/personal/drift-map" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>
    </ThemeProvider>,
  );
}

function renderShell(initialEntries: string[]) {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={initialEntries}>
        <AppShell>
          <div data-testid="page-content">page</div>
        </AppShell>
      </MemoryRouter>
    </ThemeProvider>,
  );
}

async function landsOn(path: string, search = '') {
  await waitFor(() => {
    expect(screen.getByTestId('probe').getAttribute('data-path')).toBe(path);
  });
  expect(screen.getByTestId('probe').getAttribute('data-search')).toBe(search);
}

describe('spec-646: every Memex opens on Specs', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_GOOGLE_CLIENT_ID', 'test-client-id');
    mockSession = makeSession();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('ac-1/ac-10: the bare Memex URL lands on Specs, not Trails', async () => {
    tagAc(AC(1));
    tagAc(AC(10));
    renderAt('/alice/personal');
    await landsOn('/alice/personal/specs');
  });

  it('ac-1/ac-10: the /home landing a Memex switch goes through lands on Specs', async () => {
    tagAc(AC(1));
    tagAc(AC(10));
    renderAt('/alice/personal/home');
    await landsOn('/alice/personal/specs');
  });

  it('ac-1: signing in at / lands on Specs', async () => {
    tagAc(AC(1));
    renderAt('/');
    await landsOn('/alice/personal/specs');
  });
});

describe('spec-646: old addresses land somewhere useful', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_GOOGLE_CLIENT_ID', 'test-client-id');
    mockSession = makeSession();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('ac-4/ac-5: /pulse redirects to Specs', async () => {
    tagAc(AC(4));
    tagAc(AC(5));
    renderAt('/alice/personal/pulse');
    await landsOn('/alice/personal/specs');
  });

  it('ac-4/ac-11: /qa-reports redirects to Specs with the QA report filter', async () => {
    tagAc(AC(4));
    tagAc(AC(11));
    renderAt('/alice/personal/qa-reports');
    await landsOn('/alice/personal/specs', '?qa=1');
  });

  it('ac-4/ac-11: /scaffold redirects to Memex settings → Agent instructions', async () => {
    tagAc(AC(4));
    tagAc(AC(11));
    renderAt('/alice/personal/scaffold');
    await landsOn('/alice/personal/settings', '?tab=agent-instructions');
  });
  // spec-650 ac-5: Trails was renamed the Drift map; its old address still resolves.
  it('spec-650 ac-5: /trails redirects to the Drift map', async () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-650/acs/ac-5');
    tagAc('mindset-prod/memex-building-itself/specs/spec-650/acs/ac-1');
    renderAt('/alice/personal/trails');
    await landsOn('/alice/personal/drift-map');
  });
});

describe('spec-650: the sidebar entry is the Drift map', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_GOOGLE_CLIENT_ID', 'test-client-id');
    mockSession = makeSession();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('spec-650 ac-5/ac-4: reads "Drift map", links to /drift-map, last, and not the landing', () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-650/acs/ac-5');
    tagAc('mindset-prod/memex-building-itself/specs/spec-650/acs/ac-4');
    renderShell(['/alice/personal/specs']);
    const nav = screen.getByTestId('primary-nav');
    const link = within(nav).getByRole('link', { name: 'Drift map' });
    expect(link.getAttribute('href')).toBe('/alice/personal/drift-map');
    expect(within(nav).queryByRole('link', { name: 'Trails' })).not.toBeInTheDocument();
  });
});

describe('spec-646: a short, flat sidebar', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_GOOGLE_CLIENT_ID', 'test-client-id');
    mockSession = makeSession();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('ac-2/ac-9: Specs, Inbox, Standards, Skills, Drift map in that order, with no group headings', () => {
    tagAc(AC(2));
    tagAc(AC(9));
    renderShell(['/alice/personal/specs']);
    const nav = screen.getByTestId('primary-nav');
    const list = nav.querySelector('nav') as HTMLElement;
    const labels = within(list)
      .getAllByRole('link')
      .map((a) => a.textContent?.trim())
      .filter((t) => t && t !== 'More features');
    // No feature state means every feature is on; the Milestones switch is off here.
    // spec-664 (ac-13) gave Insights its own item again, after Standards, while it is on.
    expect(labels).toEqual(['Specs', 'Inbox', 'Standards', 'Insights', 'Skills', 'Drift map']); // spec-650 renamed Trails
    for (const heading of ['Natives', 'In-boxes', 'Operations']) {
      expect(within(nav).queryByText(heading)).not.toBeInTheDocument();
    }
  });

  // spec-664 (ac-13): Insights is back in the sidebar while its feature is on.
  it('ac-3/ac-9/ac-8: QA Reports, Scaffold, Pulse, Drift and Build Issues are not in the sidebar', () => {
    tagAc(AC(3));
    tagAc(AC(9));
    tagAc(AC(8));
    renderShell(['/alice/personal/specs']);
    const nav = screen.getByTestId('primary-nav');
    for (const name of ['QA Reports', 'Scaffold', 'Pulse', 'Drift', 'Build Issues']) {
      expect(within(nav).queryByRole('link', { name })).not.toBeInTheDocument();
    }
  });

  it('ac-9: Inbox links to the tenant Inbox, and the Drift map is not lit on the bare Memex URL', () => {
    tagAc(AC(9));
    renderShell(['/alice/personal']);
    const nav = screen.getByTestId('primary-nav');
    expect(within(nav).getByRole('link', { name: 'Inbox' }).getAttribute('href')).toBe('/alice/personal/inbox');
    expect(within(nav).getByRole('link', { name: 'Drift map' }).className).not.toContain('font-medium');
  });
});

// spec-664 (ac-14): a signed-in person who opens /signup lands where they normally do,
// never on a "Namespace not found" for a namespace called "signup".
describe('spec-664: /signup while signed in', () => {
  beforeEach(() => {
    vi.stubEnv('VITE_GOOGLE_CLIENT_ID', 'test-client-id');
    mockSession = makeSession();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('lands on the normal landing', async () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-664/acs/ac-14');
    tagAc('mindset-prod/memex-building-itself/specs/spec-664/acs/ac-19');
    renderAt('/signup');
    await landsOn('/alice/personal/specs');
    expect(screen.queryByText(/namespace not found/i)).toBeNull();
  });
});
