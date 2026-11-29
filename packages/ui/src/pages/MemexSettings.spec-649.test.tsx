// spec-649 — Memex settings as one tabbed page (General, Features, Members, Keys, Agent
// instructions), selected by ?tab=, and Organisation's plain empty state on a Personal
// Memex. Tab bodies with their own network calls are stubbed; this suite is about which
// tab shows what to whom.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-649/acs/ac-${n}`;
// spec-129 dec-8: the keys tool is for writing members; a read-only viewer is told why.
const AC_129_KEYS = 'mindset-prod/memex-building-itself/specs/spec-129/acs/ac-18';
const AC_129_READ_ONLY = 'mindset-prod/memex-building-itself/specs/spec-129/acs/ac-22';

type Membership = {
  memexId: string;
  orgId?: string | null;
  slug: string;
  memexSlug: string;
  name: string;
  memexName: string;
  kind: 'team' | 'personal';
  role: 'administrator' | 'member';
};

const TEAM: Membership = {
  memexId: 'm1',
  orgId: 'o1',
  slug: 'acme',
  memexSlug: 'team',
  name: 'Acme Inc',
  memexName: 'Team',
  kind: 'team',
  role: 'administrator',
};
const PERSONAL: Membership = {
  memexId: 'p1',
  slug: 'tester',
  memexSlug: 'personal',
  name: 'Personal Memex',
  memexName: 'Personal Memex',
  kind: 'personal',
  role: 'administrator',
};

const state = vi.hoisted(() => ({
  memberships: [] as unknown[],
  currentMemexId: 'm1',
  canWrite: true,
  listMembers: vi.fn(),
  listOrgMembers: vi.fn(),
}));

vi.mock('../components/AuthContext', () => ({
  useAuth: () => ({
    token: 't',
    session: { currentMemexId: state.currentMemexId, memberships: state.memberships },
  }),
}));
vi.mock('../hooks/useMemexAccess', () => ({
  useMemexAccess: () => ({ canWrite: state.canWrite }),
}));
vi.mock('../components/PageHeader', () => ({
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
vi.mock('../components/MemexVisibilitySettings', () => ({
  MemexVisibilitySettings: () => <div data-testid="visibility-settings" />,
}));
vi.mock('../components/RenameMemexSection', () => ({
  RenameMemexSection: () => <div data-testid="rename-section" />,
}));
vi.mock('../components/settings/FeaturesSettings', () => ({
  FeaturesSettings: ({ canManage }: { canManage: boolean }) => (
    <div data-testid="features-settings" data-can-manage={String(canManage)} />
  ),
}));
vi.mock('../components/EmissionKeysSection', () => ({
  EmissionKeysSection: () => <div data-testid="emission-keys-section" />,
}));
vi.mock('./ScaffoldInspect', () => ({
  ScaffoldInspect: () => <div data-testid="scaffold-inspect-page" />,
}));
vi.mock('../components/InviteMembersDialog', () => ({
  InviteMembersDialog: () => <div data-testid="invite-dialog" />,
}));
vi.mock('../api/org', () => ({
  listTeamMembersApi: (...args: unknown[]) => state.listMembers(...args),
  listOrgMembersApi: (...args: unknown[]) => state.listOrgMembers(...args),
}));
vi.mock('../components/account/UsersTab', () => ({
  UsersTab: () => {
    state.listOrgMembers();
    return <div data-testid="users-tab-body" />;
  },
}));
vi.mock('../components/account/InvitesTab', () => ({ InvitesTab: () => null }));
vi.mock('../components/account/SettingsTab', () => ({ SettingsTab: () => null }));
vi.mock('../components/account/BillingTab', () => ({ BillingTab: () => null }));

import { MemexSettings } from './MemexSettings';
import { OrgConfiguration } from './OrgConfiguration';

function Search() {
  return <div data-testid="search">{useLocation().search}</div>;
}

function renderAt(path: string, page = <MemexSettings />) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      {page}
      <Search />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  state.memberships = [TEAM];
  state.currentMemexId = 'm1';
  state.canWrite = true;
  state.listMembers.mockReset();
  state.listMembers.mockResolvedValue([
    { userId: 'u1', email: 'avery@example.com', name: 'Avery Example', role: 'administrator', joinedAt: '' },
    { userId: 'u2', email: 'rowan@example.com', name: null, role: 'member', joinedAt: '' },
  ]);
  state.listOrgMembers.mockReset();
});

describe('spec-649: Memex settings tabs', () => {
  it('shows the five tabs, opens General by default, and switches tab through ?tab=', async () => {
    tagAc(AC(1));
    tagAc(AC(12));
    renderAt('/acme/team/settings');
    for (const label of ['General', 'Features', 'Members', 'Keys', 'Agent instructions']) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }
    expect(screen.getByTestId('memex-settings')).toHaveAttribute('data-tab', 'general');
    expect(screen.getByTestId('visibility-settings')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Keys' }));
    expect(screen.getByTestId('search')).toHaveTextContent('?tab=keys');
    expect(screen.getByTestId('emission-keys-section')).toBeInTheDocument();
    expect(screen.queryByTestId('visibility-settings')).not.toBeInTheDocument();
  });

  it('reads an unknown tab as General', () => {
    tagAc(AC(12));
    renderAt('/acme/team/settings?tab=nope');
    expect(screen.getByTestId('memex-settings')).toHaveAttribute('data-tab', 'general');
  });

  it('General: an admin edits name, URL and visibility; a member is told who can', () => {
    tagAc(AC(1));
    const first = renderAt('/acme/team/settings?tab=general');
    expect(screen.getByTestId('rename-section')).toBeInTheDocument();
    first.unmount();
    state.memberships = [{ ...TEAM, role: 'member' }];
    renderAt('/acme/team/settings?tab=general');
    expect(screen.getByTestId('memex-settings-admin-only')).toBeInTheDocument();
    expect(screen.queryByTestId('visibility-settings')).not.toBeInTheDocument();
  });

  it('Features: everyone reads the list, only an admin can switch', () => {
    tagAc(AC(4));
    const first = renderAt('/acme/team/settings?tab=features');
    expect(screen.getByTestId('features-settings')).toHaveAttribute('data-can-manage', 'true');
    first.unmount();
    state.memberships = [{ ...TEAM, role: 'member' }];
    renderAt('/acme/team/settings?tab=features');
    expect(screen.getByTestId('features-settings')).toHaveAttribute('data-can-manage', 'false');
  });

  it('Keys: the keys tool for a writing member, a notice for a read-only viewer', () => {
    tagAc(AC(1));
    tagAc(AC_129_KEYS);
    tagAc(AC_129_READ_ONLY);
    const first = renderAt('/acme/team/settings?tab=keys');
    expect(screen.getByTestId('emission-keys-section')).toBeInTheDocument();
    first.unmount();
    state.canWrite = false;
    renderAt('/acme/team/settings?tab=keys');
    expect(screen.queryByTestId('emission-keys-section')).not.toBeInTheDocument();
    expect(screen.getByTestId('memex-settings-keys-members-only')).toBeInTheDocument();
  });

  it('Agent instructions: a plain member reads the Scaffold here (dec-3)', async () => {
    tagAc(AC(9));
    tagAc(AC(1));
    state.memberships = [{ ...TEAM, role: 'member' }];
    renderAt('/acme/team/settings?tab=agent-instructions');
    expect(await screen.findByTestId('scaffold-inspect-page')).toBeInTheDocument();
  });

  it("Members: lists the organisation's members, with Invite teammates for an admin", async () => {
    tagAc(AC(1));
    renderAt('/acme/team/settings?tab=members');
    expect(await screen.findAllByTestId('members-row')).toHaveLength(2);
    expect(screen.getByText('Avery Example')).toBeInTheDocument();
    expect(screen.getByText('rowan@example.com')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('members-invite'));
    expect(screen.getByTestId('invite-dialog')).toBeInTheDocument();
  });

  it('Members: a Personal Memex says it is yours alone and asks no org API', () => {
    tagAc(AC(1));
    tagAc(AC(2));
    state.memberships = [PERSONAL];
    state.currentMemexId = 'p1';
    renderAt('/tester/personal/settings?tab=members');
    expect(screen.getByTestId('members-personal-empty')).toBeInTheDocument();
    expect(state.listMembers).not.toHaveBeenCalled();
  });
});

describe('spec-649: Organisation from a Personal Memex', () => {
  it('shows a plain empty state and never asks for org members (no "List members failed: 404")', () => {
    tagAc(AC(2));
    tagAc(AC(13));
    state.memberships = [PERSONAL];
    state.currentMemexId = 'p1';
    renderAt('/tester/personal/org', <OrgConfiguration />);
    expect(screen.getByTestId('org-config-personal')).toHaveTextContent("doesn't belong to an organisation");
    expect(screen.queryByTestId('users-tab-body')).not.toBeInTheDocument();
    expect(state.listOrgMembers).not.toHaveBeenCalled();
    expect(screen.queryByText(/failed/i)).not.toBeInTheDocument();
  });

  it('still opens the members tabs for an admin of a team Memex', () => {
    tagAc(AC(2));
    renderAt('/acme/team/org', <OrgConfiguration />);
    expect(screen.getByTestId('users-tab-body')).toBeInTheDocument();
  });
});
