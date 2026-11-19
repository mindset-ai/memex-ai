import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { ThemeProvider } from './ThemeContext';

// spec-460 ac-18: the account menu carries an always-present "Book a call" fallback so
// dismissing the Getting Started card never loses it. Its "Download desktop app" sibling
// was removed by spec-634 issue-6, which supersedes that half of ac-18 — so these tests
// no longer tag ac-18 and verify the remaining booking row against ac-20 instead.
const AC_BOOKING_ALIAS = 'mindset-prod/memex-building-itself/specs/spec-460/acs/ac-20';

const { logoutSpy } = vi.hoisted(() => ({ logoutSpy: vi.fn() }));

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
    logout: logoutSpy,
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
vi.mock('../hooks/useDriftInboxCount', () => ({ useDriftInboxCount: () => 0 }));

vi.mock('../hooks/useTelemetry', () => ({
  useTelemetry: () => ({ track: vi.fn(), optedOut: false, setOptOut: vi.fn() }),
}));

import { AppShell } from './AppShell';

function openMenu() {
  render(
    <ThemeProvider>
      <MemoryRouter initialEntries={['/acme/team/specs']}>
        <AppShell>
          <div data-testid="page-content">page</div>
        </AppShell>
      </MemoryRouter>
    </ThemeProvider>,
  );
  fireEvent.click(screen.getByText('Tester'));
}

afterEach(() => {
  vi.clearAllMocks();
});

describe('spec-460: account-menu booking fallback', () => {
  it('shows Book a call, pointing at the booking alias with ?src=account-menu', () => {
    tagAc(AC_BOOKING_ALIAS);
    openMenu();

    const book = screen.getByTestId('user-menu-book-a-call');
    expect(book).toHaveTextContent('Book a call');
    expect(book).toHaveAttribute('href', 'https://www.memex.ai/book-a-call?src=account-menu');
    expect(book).toHaveAttribute('target', '_blank');
    expect(book).toHaveAttribute('rel', 'noopener noreferrer');
    // The row carries an icon, matching the spec-456 menu convention.
    expect(book.querySelector('svg')).not.toBeNull();
  });

  it('keeps the booking row present while the Getting Started card is dismissed (always-on fallback)', () => {
    tagAc(AC_BOOKING_ALIAS);
    localStorage.setItem('memex.gettingStarted.cardDismissed:u1', '1');
    openMenu();
    expect(screen.queryByTestId('getting-started-card')).not.toBeInTheDocument();
    expect(screen.getByTestId('user-menu-book-a-call')).toBeInTheDocument();
    localStorage.clear();
  });
});
