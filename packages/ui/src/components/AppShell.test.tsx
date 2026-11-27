import { describe, it, beforeEach, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';

// Pull a real ThemeProvider so theme-toggle wiring works; everything else is stubbed.
import { ThemeProvider } from './ThemeContext';
import type { SessionPayload } from '../api/client';

// AuthContext is only consulted by AppShell to render the user menu / pick the
// account-config visibility. A minimal stub keeps the test focused on the nav.
// `mockSession` is a mutable holder so individual tests can drive the session
// (e.g. its `hiddenFeatures`) without re-mocking the module; it defaults to
// null, matching the original always-anonymous behaviour every other test relies
// on. `vi.mock` is hoisted, so the holder is declared inside the factory and
// reset per-test in `beforeEach`.
const { mockSession } = vi.hoisted(() => ({
  mockSession: { value: null as SessionPayload | null },
}));
vi.mock('./AuthContext', () => ({
  useAuth: () => ({
    user: null,
    session: mockSession.value,
    logout: vi.fn(),
  }),
}));

// MemexSwitcher makes API calls when mounted — stub.
vi.mock('./MemexSwitcher', () => ({
  MemexSwitcher: () => <div data-testid="memex-switcher" />,
}));

// spec-158: the Issues nav badge count (my open issues). A mutable holder so
// individual tests can drive the count without re-mocking the module.
const { mockMyIssuesCount } = vi.hoisted(() => ({ mockMyIssuesCount: { value: 0 } }));
vi.mock('../hooks/useMyIssuesCount', () => ({
  useMyIssuesCount: () => mockMyIssuesCount.value,
}));

import { AppShell } from './AppShell';

function renderShell(initialEntries: string[]) {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={initialEntries}>
        <AppShell>
          <div data-testid="page-content">page</div>
        </AppShell>
      </MemoryRouter>
    </ThemeProvider>
  );
}

// Local fixture for the feature-hide test below: a minimal signed-in session
// with the given hidden-feature slugs. AppShell only reads `memberships` and
// `hiddenFeatures` off the session for the nav; the rest satisfy the type.
// Kept local to this file per the task.
function sessionWith(hiddenFeatures: string[]): SessionPayload {
  return {
    user: {
      id: 'u-1',
      email: 'nav@example.com',
      name: 'Nav Tester',
      status: 'active',
      emailVerified: true,
    },
    memberships: [],
    currentMemexId: null,
    currentRole: null,
    needsOnboarding: false,
    hiddenFeatures,
  };
}

beforeEach(() => {
  mockSession.value = null;
  mockMyIssuesCount.value = 0;
});

const AC646 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-646/acs/ac-${n}`;

function navLabels(): string[] {
  // The <nav> list itself — the sidebar also hosts the logo and the auth buttons.
  const list = screen.getByTestId('primary-nav').querySelector('nav') as HTMLElement;
  return within(list)
    .getAllByRole('link')
    .map((a) => a.textContent?.trim() ?? '')
    // Badge counts render inside the link text — strip trailing digits.
    .map((l) => l.replace(/\d+$/, '').trim())
    .filter((l) => l && l !== 'More features');
}

describe('AppShell sidebar navigation (spec-646)', () => {
  it('is one flat list — Specs, Inbox, Standards, Skills, Trails — with no group headings', () => {
    tagAc(AC646(2));
    tagAc(AC646(9));
    renderShell(['/specs']);

    expect(navLabels()).toEqual(['Specs', 'Inbox', 'Standards', 'Skills', 'Trails']);
    const nav = screen.getByTestId('primary-nav');
    for (const heading of ['Natives', 'In-boxes', 'Operations', 'Principles']) {
      expect(within(nav).queryByText(heading)).not.toBeInTheDocument();
    }
  });

  it('carries none of the pages that left the sidebar', () => {
    tagAc(AC646(3));
    tagAc(AC646(9));
    renderShell(['/specs']);

    const nav = screen.getByTestId('primary-nav');
    for (const name of ['Drift', 'Build Issues', 'QA Reports', 'Pulse', 'Insights', 'Scaffold']) {
      expect(within(nav).queryByRole('link', { name })).not.toBeInTheDocument();
    }
  });

  it('marks Trails active on /trails', () => {
    renderShell(['/trails']);

    const nav = screen.getByTestId('primary-nav');
    expect(within(nav).getByRole('link', { name: 'Trails' }).className).toContain('font-medium');
  });

  it('marks Inbox active on /inbox and on the old /drift and /issues addresses', () => {
    tagAc(AC646(9));
    for (const path of ['/inbox', '/drift', '/issues']) {
      const view = renderShell([path]);
      const nav = screen.getByTestId('primary-nav');
      expect(within(nav).getByRole('link', { name: 'Inbox' }).className).toContain('font-medium');
      view.unmount();
    }
  });

  it('marks Specs active on /specs', () => {
    renderShell(['/specs']);

    const nav = screen.getByTestId('primary-nav');
    const specs = within(nav).getByRole('link', { name: 'Specs' });
    expect(specs.className).toContain('font-medium');
    const standards = within(nav).getByRole('link', { name: 'Standards' });
    expect(standards.className).not.toContain('font-medium');
  });

  // spec-646: Trails no longer owns the bare "/" — every Memex opens on Specs.
  it('does not light Trails on the bare "/" route', () => {
    tagAc(AC646(9));
    renderShell(['/']);

    const nav = screen.getByTestId('primary-nav');
    expect(within(nav).getByRole('link', { name: 'Trails' }).className).not.toContain('font-medium');
  });

  it('marks Specs active on the legacy /briefs alt-path', () => {
    renderShell(['/briefs']);

    const nav = screen.getByTestId('primary-nav');
    const specs = within(nav).getByRole('link', { name: 'Specs' });
    expect(specs.className).toContain('font-medium');
  });

  it('marks Specs active on the legacy /missions alt-path', () => {
    renderShell(['/missions']);

    const nav = screen.getByTestId('primary-nav');
    const specs = within(nav).getByRole('link', { name: 'Specs' });
    expect(specs.className).toContain('font-medium');
  });

  it('marks Specs active on the legacy /strategies alt-path', () => {
    renderShell(['/strategies']);

    const nav = screen.getByTestId('primary-nav');
    const specs = within(nav).getByRole('link', { name: 'Specs' });
    expect(specs.className).toContain('font-medium');
  });

  it('marks Standards active on /standards', () => {
    renderShell(['/standards']);

    const nav = screen.getByTestId('primary-nav');
    const standards = within(nav).getByRole('link', { name: 'Standards' });
    expect(standards.className).toContain('font-medium');
  });

  it('hides the sidebar when on a /docs/:id deep link', () => {
    renderShell(['/docs/doc-1']);

    expect(screen.queryByTestId('primary-nav')).not.toBeInTheDocument();
  });

  // spec-158: decision/issue deep-links render the same Spec page and must get
  // the same doc-page chrome (top bar, no sidebar) as a plain /specs/:id visit.
  it('uses the doc-page layout (top bar, no sidebar) on an issue deep-link', () => {
    renderShell(['/acme/main/specs/spec-3/issues/issue-2']);

    expect(screen.queryByTestId('primary-nav')).not.toBeInTheDocument();
    expect(screen.getByText('← All specs')).toBeInTheDocument();
  });

  // The Inbox item carries a count pill of what waits in it (here, my open issues).
  // Hidden at zero.
  it('shows a count badge on Inbox when I have open issues, hidden at zero', () => {
    tagAc(AC646(9));
    mockMyIssuesCount.value = 3;
    renderShell(['/specs']);

    const badge = screen.getByTestId('inbox-nav-badge');
    expect(badge).toHaveTextContent('3');

    mockMyIssuesCount.value = 0;
    renderShell(['/specs']);
    // Only the first render's badge exists; a zero count renders no new badge.
    expect(screen.getAllByTestId('inbox-nav-badge')).toHaveLength(1);
  });

  it('uses the doc-page layout (top bar, no sidebar) on a decision deep-link', () => {
    renderShell(['/acme/main/specs/spec-3/decisions/dec-1']);

    expect(screen.queryByTestId('primary-nav')).not.toBeInTheDocument();
    expect(screen.getByText('← All specs')).toBeInTheDocument();
  });

  it('keeps every item for a signed-in session with nothing hidden', () => {
    mockSession.value = sessionWith([]);
    renderShell(['/specs']);
    expect(navLabels()).toEqual(['Specs', 'Inbox', 'Standards', 'Skills', 'Trails']);
  });
});
