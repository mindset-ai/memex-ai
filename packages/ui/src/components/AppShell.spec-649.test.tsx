import { beforeEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { ThemeProvider } from './ThemeContext';

// spec-649: the gear beside the Memex switcher holds everything about the Memex (Memex
// settings, Invite teammates); the account menu holds only the person's own items and help.
const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-649/acs/ac-${n}`;
// spec-141 ac-2: the invite flow is still reachable from beside the switcher, now via the gear.
const AC_141_INVITE = 'mindset-prod/memex-building-itself/specs/spec-141/acs/ac-2';

type Membership = {
  memexId: string;
  slug: string;
  memexSlug: string;
  name: string;
  memexName: string;
  kind: 'team' | 'personal';
  role: 'administrator' | 'member';
};

// A team-admin membership matching the tenant in the test URL.
const TEAM_ADMIN: Membership = {
  memexId: 'm1',
  slug: 'acme',
  memexSlug: 'team',
  name: 'Acme Inc',
  memexName: 'Team',
  kind: 'team',
  role: 'administrator',
};

const session = {
  user: { name: 'Tester', email: 't@acme.test' },
  memberships: [TEAM_ADMIN] as Membership[],
  currentMemexId: 'm1',
};

vi.mock('./AuthContext', () => ({
  useAuth: () => ({
    user: { name: 'Tester', email: 't@acme.test' },
    session,
    logout: vi.fn(),
  }),
}));

vi.mock('./MemexSwitcher', () => ({
  MemexSwitcher: () => <div data-testid="memex-switcher" />,
}));

// Stub the invite dialog so the test asserts AppShell's wiring (does the gear's
// Invite teammates open it with the right tenant props?) without its network calls.
vi.mock('./InviteMembersDialog', () => ({
  InviteMembersDialog: (p: {
    namespaceSlug: string;
    memexSlug: string;
    orgName: string;
    onClose: () => void;
  }) => (
    <div
      data-testid="invite-dialog"
      data-ns={p.namespaceSlug}
      data-mx={p.memexSlug}
      data-org={p.orgName}
    >
      <button onClick={p.onClose}>close-invite</button>
    </div>
  ),
}));

vi.mock('../hooks/useMemexAccess', () => ({
  useMemexAccess: () => ({ isAuthenticated: true, isVisitedReadOnly: false }),
}));

vi.mock('../hooks/useDriftInboxCount', () => ({
  useDriftInboxCount: () => 0,
}));

import { AppShell } from './AppShell';

function renderShell(path = '/acme/team/specs') {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={[path]}>
        <AppShell>
          <div data-testid="page-content">page</div>
        </AppShell>
      </MemoryRouter>
    </ThemeProvider>
  );
}

const PERSONAL: Membership = {
  memexId: 'p1',
  slug: 'tester',
  memexSlug: 'personal',
  name: 'Personal Memex',
  memexName: 'Personal Memex',
  kind: 'personal',
  role: 'administrator',
};

/** The visible text of each account-menu row, dividers as '|'. Email preview is a
 *  development-only gallery (spec-226, never on prod), so it is left out. */
function menuRows(): string[] {
  const menu = screen.getByTestId('user-menu');
  return Array.from(menu.children)
    .map((el) => (el.getAttribute('role') === 'separator' ? '|' : (el.textContent ?? '').trim()))
    .filter((row) => row !== 'Email preview');
}

beforeEach(() => {
  session.memberships = [TEAM_ADMIN];
  session.currentMemexId = 'm1';
});

describe('spec-649: the gear beside the Memex switcher', () => {
  it('opens Memex settings and Invite teammates for a team admin', () => {
    tagAc(AC(1));
    tagAc(AC(12));
    tagAc(AC_141_INVITE);
    renderShell();
    expect(screen.queryByTestId('invite-members-shortcut')).not.toBeInTheDocument();
    expect(screen.queryByTestId('memex-gear-menu')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('memex-gear'));
    const menu = screen.getByTestId('memex-gear-menu');
    expect(within(menu).getByRole('menuitem', { name: 'Memex settings' })).toHaveAttribute(
      'href',
      '/acme/team/settings',
    );
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Invite teammates' }));

    const dialog = screen.getByTestId('invite-dialog');
    expect(dialog).toHaveAttribute('data-ns', 'acme');
    expect(dialog).toHaveAttribute('data-mx', 'team');
    expect(dialog).toHaveAttribute('data-org', 'Acme Inc');
    expect(screen.queryByTestId('memex-gear-menu')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('close-invite'));
    expect(screen.queryByTestId('invite-dialog')).not.toBeInTheDocument();
  });

  it('offers a plain member Memex settings but not Invite teammates', () => {
    tagAc(AC(1));
    session.memberships = [{ ...TEAM_ADMIN, role: 'member' }];
    renderShell();
    fireEvent.click(screen.getByTestId('memex-gear'));
    const menu = screen.getByTestId('memex-gear-menu');
    expect(within(menu).getByRole('menuitem', { name: 'Memex settings' })).toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: 'Invite teammates' })).not.toBeInTheDocument();
  });

  it('offers no invite on a Personal Memex, which has no one to invite', () => {
    tagAc(AC(1));
    session.memberships = [PERSONAL];
    session.currentMemexId = 'p1';
    renderShell('/tester/personal/specs');
    fireEvent.click(screen.getByTestId('memex-gear'));
    const menu = screen.getByTestId('memex-gear-menu');
    expect(within(menu).getByRole('menuitem', { name: 'Memex settings' })).toHaveAttribute(
      'href',
      '/tester/personal/settings',
    );
    expect(within(menu).queryByRole('menuitem', { name: 'Invite teammates' })).not.toBeInTheDocument();
  });
});

describe('spec-649: the account menu', () => {
  it('holds My profile, Integrations, Organisation | Docs, Book a call | Sign out, and nothing about the Memex', () => {
    tagAc(AC(2));
    tagAc(AC(13));
    renderShell();
    fireEvent.click(screen.getByText('Tester'));
    // What's new is offered only while there are notes (no provider here), so it is absent.
    expect(menuRows()).toEqual([
      'My profile',
      'Integrations',
      'Organisation',
      '|',
      'Docs',
      'Book a call',
      '|',
      'Sign out',
    ]);
    expect(screen.getByRole('link', { name: 'Organisation' })).toHaveAttribute('href', '/acme/team/org');
    expect(screen.getByRole('link', { name: 'Integrations' })).toHaveAttribute('href', '/settings/integrations');
    expect(screen.queryByRole('link', { name: 'Memex settings' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Memex keys' })).not.toBeInTheDocument();
  });

  it('offers no Organisation entry from a Personal Memex, which belongs to no organisation', () => {
    tagAc(AC(2));
    tagAc(AC(13));
    session.memberships = [PERSONAL];
    session.currentMemexId = 'p1';
    renderShell('/tester/personal/specs');
    fireEvent.click(screen.getByText('Tester'));
    expect(screen.queryByRole('link', { name: 'Organisation' })).not.toBeInTheDocument();
    expect(menuRows()[0]).toBe('My profile');
  });
});
