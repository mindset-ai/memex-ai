import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { ThemeProvider } from './ThemeContext';

// spec-590 t-14 — the Milestones nav item. It sits directly under Specs and shows only
// while the Memex's Milestones switch is on; with it off, people see no Milestones
// navigation at all (ac-10, ac-38). The switch is read once per tenant by
// MilestonesSwitchProvider from the member-readable GET /memexes.

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

const session = {
  user: { name: 'Tester', email: 't@acme.test' },
  memberships: [
    {
      memexId: 'm1',
      slug: 'acme',
      memexSlug: 'team',
      name: 'Acme Inc',
      memexName: 'Team',
      kind: 'team' as const,
      role: 'member' as const,
      source: 'org' as const,
      accessLevel: 'write' as const,
    },
  ],
  currentMemexId: 'm1',
  hiddenFeatures: [] as string[],
};

vi.mock('./AuthContext', () => ({
  useAuth: () => ({ user: session.user, session, logout: vi.fn() }),
}));
vi.mock('./MemexSwitcher', () => ({
  MemexSwitcher: () => <div data-testid="memex-switcher" />,
}));
vi.mock('../hooks/useMyIssuesCount', () => ({ useMyIssuesCount: () => 0 }));

const { switchRead } = vi.hoisted(() => ({
  switchRead: { enabled: false, calls: [] as Array<[string, string]> },
}));
vi.mock('../api/milestonesSwitch', () => ({
  fetchMilestonesSwitch: (ns: string, mx: string) => {
    switchRead.calls.push([ns, mx]);
    return Promise.resolve({
      memexId: 'm1',
      milestonesEnabled: switchRead.enabled,
      milestoneTagGroup: 'milestone',
    });
  },
}));

import { AppShell } from './AppShell';
import { MilestonesSwitchProvider, useMilestonesSwitch } from './milestones/MilestonesSwitch';

/** Renders the provider's status, so a test can wait for the read to land. */
function SwitchStatus() {
  return <div data-testid="switch-status" data-status={useMilestonesSwitch().status} />;
}

function renderShell() {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={['/acme/team/specs']}>
        <MilestonesSwitchProvider namespace="acme" memex="team">
          <AppShell>
            <div data-testid="page-content">page</div>
            <SwitchStatus />
          </AppShell>
        </MilestonesSwitchProvider>
      </MemoryRouter>
    </ThemeProvider>,
  );
}

function navLabels(): string[] {
  const nav = screen.getByTestId('primary-nav');
  return within(nav)
    .getAllByRole('link')
    .map((a) => (a.textContent ?? '').replace(/\d+$/, '').trim());
}

beforeEach(() => {
  switchRead.enabled = false;
  switchRead.calls = [];
});

describe('spec-590 t-14: the Milestones nav item follows the switch', () => {
  it('switch on: Milestones sits directly under Standards (spec-646 order) and links into this Memex', async () => {
    tagAc(AC(10));
    tagAc(AC(38));
    tagAc('mindset-prod/memex-building-itself/specs/spec-646/acs/ac-9');
    switchRead.enabled = true;
    renderShell();

    const nav = screen.getByTestId('primary-nav');
    const link = await within(nav).findByRole('link', { name: 'Milestones' });
    expect(link.getAttribute('href')).toBe('/acme/team/milestones');

    const labels = navLabels();
    expect(labels.indexOf('Milestones')).toBe(labels.indexOf('Standards') + 1);
    // The switch was read for the URL's tenant, once.
    expect(switchRead.calls).toEqual([['acme', 'team']]);
  });

  it('switch off: no Milestones navigation at all', async () => {
    tagAc(AC(10));
    tagAc(AC(38));
    switchRead.enabled = false;
    renderShell();

    // Wait until the provider has the server's answer (ready, off), then confirm the
    // item is absent: absent while still loading would prove nothing.
    await waitFor(() => expect(screen.getByTestId('switch-status').dataset.status).toBe('ready'));
    expect(switchRead.calls).toHaveLength(1);
    const nav = screen.getByTestId('primary-nav');
    expect(within(nav).queryByRole('link', { name: 'Milestones' })).not.toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Specs' })).toBeInTheDocument();
  });

  it('without a switch provider (a flat page) the item never shows', () => {
    tagAc(AC(10));
    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/acme/team/specs']}>
          <AppShell>
            <div />
          </AppShell>
        </MemoryRouter>
      </ThemeProvider>,
    );
    const nav = screen.getByTestId('primary-nav');
    expect(within(nav).queryByRole('link', { name: 'Milestones' })).not.toBeInTheDocument();
    expect(switchRead.calls).toHaveLength(0);
  });
});

// spec-590 t-30 item 13 — a milestone page wears the Spec page's doc-page chrome: the
// sidebar is hidden and the doc header bar shows, its back link reading "← All
// milestones" there and "← All specs" on every other doc page. No assistant (ac-20).
function renderAt(path: string) {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={[path]}>
        <MilestonesSwitchProvider namespace="acme" memex="team">
          <AppShell>
            <div data-testid="page-content">page</div>
          </AppShell>
        </MilestonesSwitchProvider>
      </MemoryRouter>
    </ThemeProvider>,
  );
}

describe('spec-590 t-30: the milestone page wears the doc-page chrome', () => {
  it('hides the sidebar and shows the doc header with "← All milestones" on a milestone page (ac-20)', () => {
    tagAc(AC(20));
    tagAc(AC(2));
    switchRead.enabled = true;
    renderAt('/acme/team/milestones/ms-4');

    expect(screen.queryByTestId('primary-nav')).not.toBeInTheDocument();
    const back = screen.getByRole('link', { name: '← All milestones' });
    expect(back).toHaveAttribute('href', '/acme/team/milestones');
    expect(screen.queryByRole('link', { name: '← All specs' })).not.toBeInTheDocument();
    expect(screen.getByTestId('search-palette-trigger-header')).toBeInTheDocument();
    expect(screen.queryByText(/assistant/i)).not.toBeInTheDocument();
  });

  it('keeps "← All specs" on a Spec page', () => {
    tagAc(AC(20));
    renderAt('/acme/team/specs/spec-7');

    expect(screen.queryByTestId('primary-nav')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: '← All specs' })).toHaveAttribute('href', '/acme/team/specs');
    expect(screen.queryByRole('link', { name: '← All milestones' })).not.toBeInTheDocument();
  });

  it('keeps the sidebar, and no doc header, on a milestone URL while Milestones is switched off (ac-38)', async () => {
    tagAc(AC(38));
    tagAc(AC(10));
    switchRead.enabled = false;
    renderAt('/acme/team/milestones/ms-1');

    // Once the switch reads off, the page is the switched-off page in the ordinary
    // chrome: Specs in the sidebar, no Milestones, no "← All milestones" loop.
    const nav = await screen.findByTestId('primary-nav');
    expect(within(nav).getByRole('link', { name: 'Specs' })).toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'Milestones' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '← All milestones' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('search-palette-trigger-header')).not.toBeInTheDocument();
  });

  it('keeps the sidebar on the Milestones list itself', () => {
    tagAc(AC(2));
    renderAt('/acme/team/milestones');
    expect(screen.getByTestId('primary-nav')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '← All milestones' })).not.toBeInTheDocument();
  });
});
