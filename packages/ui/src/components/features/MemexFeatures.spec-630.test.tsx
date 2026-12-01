import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MemexFeatureState } from '@memex/shared';
import { ThemeProvider } from '../ThemeContext';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-630/acs/ac-${n}`;
const AC631 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-631/acs/ac-${n}`;
const AC634 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-634/acs/ac-${n}`;

const { session, api, badges, stream } = vi.hoisted(() => ({
  session: {
    user: { name: 'Tester', email: 't@example.com' },
    memberships: [
      {
        memexId: 'm1',
        slug: 'acme',
        memexSlug: 'team',
        name: 'Acme',
        memexName: 'Team',
        kind: 'team',
        role: 'administrator',
        source: 'org',
        accessLevel: 'write',
        featuresCutDown: true,
      },
    ],
    currentMemexId: 'm1',
    newExperience: false,
    gettingStarted: undefined as 'full' | 'connect' | 'hidden' | null | undefined,
  },
  api: {
    read: vi.fn(),
    set: vi.fn(),
    content: vi.fn(),
  },
  badges: { inbox: [] as boolean[] },
  stream: { emit: null as null | ((changes: Array<{ entity: string }> | null) => void) },
}));

vi.mock('../AuthContext', () => ({
  useAuth: () => ({ user: session.user, session, logout: vi.fn() }),
}));
vi.mock('../MemexSwitcher', () => ({ MemexSwitcher: () => null }));
vi.mock('../whats-new/WhatsNewContext', () => ({
  useWhatsNew: () => ({ available: false, hasUnseen: false, openPopup: vi.fn(), registerMenuAnchor: vi.fn() }),
}));
// spec-648: one Inbox badge (drift + issues) replaced the Drift and Issues badges.
vi.mock('../../hooks/useInboxCount', () => ({
  useInboxCount: (enabled: boolean) => {
    badges.inbox.push(enabled);
    return 0;
  },
}));
vi.mock('../../hooks/useDocChangeStream', () => ({
  useDocChangeStream: (_doc: unknown, onEvent: (c: Array<{ entity: string }> | null) => void) => {
    stream.emit = onEvent;
  },
}));
vi.mock('../../api/memexFeatures', () => ({
  fetchMemexFeatures: api.read,
  setMemexFeature: api.set,
  fetchFeatureContent: api.content,
}));
// ms-9: the landing reads the Milestones switch. Default 'unavailable' is what the hook
// returns with no provider, so every other test here sees the switch as off.
const milestonesSwitch = vi.hoisted(() => ({ status: 'unavailable' as 'loading' | 'ready' | 'unavailable', enabled: false }));
vi.mock('../milestones/MilestonesSwitch', () => ({
  useMilestonesSwitch: () => ({ ...milestonesSwitch, tagGroup: null, update: () => {} }),
}));
vi.mock('../settings/MilestonesSettings', () => ({
  MilestonesSettings: () => <div data-testid="milestones-settings" />,
}));

import { AppShell } from '../AppShell';
import { FeaturesSettings } from '../settings/FeaturesSettings';
import { FeatureRouteGate } from './FeatureRouteGate';
import { MemexFeaturesProvider } from './MemexFeatures';
import { GettingStartedRoute, TenantLanding, newExperienceLanding } from './TenantLanding';

const NOW = '2026-11-18T00:00:00.000Z';
const CUT_DOWN: MemexFeatureState = { features: {} };
const loaded = (state: MemexFeatureState | null) => ({ memexId: 'm1', state, manageable: true });

function renderAt(path: string, children: React.ReactNode, route = '/:namespace/:memex/*') {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route
            path={route}
            element={
              <MemexFeaturesProvider namespace="acme" memex="team">
                {children}
              </MemexFeaturesProvider>
            }
          />
          <Route path="/acme/team/specs" element={<div>Specs page</div>} />
          <Route path="/acme/team/milestones" element={<div>Milestones page</div>} />
        </Routes>
      </MemoryRouter>
    </ThemeProvider>,
  );
}

const nav = () => within(screen.getByTestId('primary-nav'));
const shell = () => renderAt('/acme/team/standards', <AppShell><div /></AppShell>);

beforeEach(() => {
  milestonesSwitch.status = 'unavailable';
  milestonesSwitch.enabled = false;
  vi.clearAllMocks();
  badges.inbox.length = 0;
  session.memberships[0].role = 'administrator';
  session.memberships[0].featuresCutDown = true;
  session.newExperience = false;
  session.gettingStarted = undefined;
});

describe('the sidebar', () => {
  it('shows only the always-on items for a cut-down Memex, with a More features link', async () => {
    tagAc(AC(11));
    api.read.mockResolvedValue(loaded(CUT_DOWN));
    shell();
    expect(await nav().findByTestId('more-features-link')).toHaveAttribute('href', '/acme/team/settings?tab=features');
    expect(nav().getByRole('link', { name: 'Specs' })).toBeInTheDocument();
    expect(nav().getByRole('link', { name: 'Standards' })).toBeInTheDocument();
    // spec-646: the Inbox is always there, so there is one place to look.
    expect(nav().getByRole('link', { name: 'Inbox' })).toBeInTheDocument();
    for (const name of ['Drift map', 'Skills', 'Drift', 'Build Issues', 'QA Reports', 'Pulse', 'Insights', 'Scaffold']) {
      expect(nav().queryByRole('link', { name })).toBeNull();
    }
    expect(nav().queryByText('In-boxes')).toBeNull();
    expect(nav().queryByText('Operations')).toBeNull();
  });

  it('makes no badge request for a switched-off feature', async () => {
    tagAc(AC(11));
    api.read.mockResolvedValue(loaded({ features: { issues: { via: 'used', at: NOW } } }));
    shell();
    // spec-648: the Inbox badge is read while either of its tabs (drift, issues) is on.
    await waitFor(() => expect(badges.inbox.at(-1)).toBe(true));
  });

  it('makes no Inbox badge request while both drift and issues are off', async () => {
    tagAc(AC(11));
    api.read.mockResolvedValue(loaded({ features: { skills: { via: 'manual', at: NOW } } }));
    shell();
    await nav().findByTestId('more-features-link');
    // spec-646: the Inbox item itself is always there.
    expect(nav().getByRole('link', { name: 'Inbox' })).toBeInTheDocument();
    expect(badges.inbox).not.toContain(true);
  });

  it('shows every item for a NULL state, with no More features link', async () => {
    tagAc(AC(13));
    tagAc(AC(4));
    api.read.mockResolvedValue(loaded(null));
    shell();
    tagAc('mindset-prod/memex-building-itself/specs/spec-646/acs/ac-2');
    // spec-646: every item a Memex can show, in one flat list without headings.
    for (const name of ['Specs', 'Inbox', 'Standards', 'Skills', 'Drift map']) {
      expect(await nav().findByRole('link', { name })).toBeInTheDocument();
    }
    expect(nav().queryByText('In-boxes')).toBeNull();
    expect(nav().queryByTestId('more-features-link')).toBeNull();
  });

  it('never flashes a gated item while loading', async () => {
    tagAc(AC(10));
    let resolve!: (value: unknown) => void;
    api.read.mockReturnValue(new Promise((r) => (resolve = r)));
    shell();
    expect(nav().getByRole('link', { name: 'Specs' })).toBeInTheDocument();
    expect(nav().queryByRole('link', { name: 'Skills' })).toBeNull();
    expect(badges.inbox).not.toContain(true);
    await act(async () => resolve(loaded(CUT_DOWN)));
    expect(nav().queryByRole('link', { name: 'Skills' })).toBeNull();
  });

  it('shows an existing member the full sidebar and badges without waiting for the read', () => {
    tagAc(AC(4));
    tagAc(AC(13));
    session.memberships[0].featuresCutDown = false;
    api.read.mockReturnValue(new Promise(() => {}));
    shell();
    expect(nav().getByRole('link', { name: 'Drift map' })).toBeInTheDocument();
    expect(nav().getByRole('link', { name: 'Skills' })).toBeInTheDocument();
    expect(badges.inbox.at(-1)).toBe(true);
  });

  it('falls back to the full sidebar when the read fails', async () => {
    api.read.mockRejectedValue(new Error('down'));
    shell();
    expect(await nav().findByRole('link', { name: 'Drift map' })).toBeInTheDocument();
  });


  it('updates an open session when the Memex changes, and on reconnect', async () => {
    tagAc(AC(10));
    tagAc(AC(2));
    api.read.mockResolvedValueOnce(loaded(CUT_DOWN));
    shell();
    await nav().findByTestId('more-features-link');
    api.read.mockResolvedValueOnce(loaded({ features: { skills: { via: 'used', at: NOW } } }));
    await act(async () => stream.emit?.([{ entity: 'memex' }]));
    expect(await nav().findByRole('link', { name: 'Skills' })).toBeInTheDocument();
    expect(api.read).toHaveBeenLastCalledWith('acme', 'team', { fresh: true });

    const calls = api.read.mock.calls.length;
    await act(async () => stream.emit?.([{ entity: 'task' }]));
    expect(api.read.mock.calls.length).toBe(calls);
    api.read.mockResolvedValueOnce(loaded({ features: {} }));
    await act(async () => stream.emit?.(null));
    await waitFor(() => expect(nav().queryByRole('link', { name: 'Skills' })).toBeNull());
  });
});

describe('Home in the sidebar (spec-631)', () => {
  const labels = () =>
    within(screen.getByTestId('primary-nav'))
      .getAllByRole('link')
      .map((link) => link.textContent?.trim())
      .filter(Boolean);

  it('starts a new-experience Memex with only Getting Started, Specs, Inbox and Standards', async () => {
    tagAc(AC(1));
    tagAc(AC631(1));
    tagAc('mindset-prod/memex-building-itself/specs/spec-634/acs/ac-16');
    session.newExperience = true;
    api.read.mockResolvedValue(loaded(CUT_DOWN));
    shell();
    await nav().findByRole('link', { name: 'Getting Started' });
    expect(labels().filter((label) => label !== 'More features')).toEqual(['Getting Started', 'Specs', 'Inbox', 'Standards']);
    expect(nav().getByRole('link', { name: 'Getting Started' }).getAttribute('href')).toMatch(/\/home$/);
  });

  // spec-634 issue-12 changed this: after the first result it stays until the person hides it.
  it('leaves the sidebar after the first agent result once the person has hidden it', async () => {
    tagAc(AC(1));
    tagAc(AC634(24));
    session.newExperience = true;
    session.gettingStarted = 'hidden';
    api.read.mockResolvedValue(loaded({ features: {}, firstAgentResultAt: NOW }));
    shell();
    await nav().findByRole('link', { name: 'Specs' });
    await waitFor(() => expect(api.read).toHaveBeenCalled());
    expect(nav().queryByRole('link', { name: 'Getting Started' })).not.toBeInTheDocument();
  });

  it('is never added for someone outside the new experience, even in a cut-down Memex', async () => {
    tagAc(AC631(10));
    api.read.mockResolvedValue(loaded(CUT_DOWN));
    shell();
    await nav().findByRole('link', { name: 'Specs' });
    expect(nav().queryByRole('link', { name: 'Getting Started' })).not.toBeInTheDocument();
  });
});

describe('Getting Started until the person hides it (spec-634 issue-12 / issue-13)', () => {
  const link = () => nav().queryByRole('link', { name: 'Getting Started' });

  it('stays in the sidebar after the first result, at its own address', async () => {
    tagAc(AC634(24));
    session.newExperience = true;
    session.gettingStarted = 'full';
    api.read.mockResolvedValue(loaded({ features: {}, firstAgentResultAt: NOW }));
    shell();
    await waitFor(() => expect(link()).toBeInTheDocument());
    expect(link()!.getAttribute('href')).toMatch(/\/acme\/team\/getting-started$/);
  });

  it('is gone for someone who hid it, before or after the first result', async () => {
    tagAc(AC634(24));
    session.newExperience = true;
    session.gettingStarted = 'hidden';
    api.read.mockResolvedValue(loaded({ features: {}, firstAgentResultAt: NOW }));
    shell();
    await nav().findByRole('link', { name: 'Specs' });
    await waitFor(() => expect(api.read).toHaveBeenCalled());
    expect(link()).not.toBeInTheDocument();
  });

  it('is offered to an invited person in the Memex they joined, whatever its state', async () => {
    tagAc(AC634(25));
    session.gettingStarted = 'connect';
    session.memberships[0].featuresCutDown = false;
    api.read.mockResolvedValue(loaded(null));
    shell();
    await waitFor(() => expect(link()).toBeInTheDocument());
    expect(link()!.getAttribute('href')).toMatch(/\/acme\/team\/getting-started$/);
  });

  it('is not offered to an existing user', async () => {
    tagAc(AC634(25));
    for (const given of [null, undefined] as const) {
      session.gettingStarted = given;
      session.memberships[0].featuresCutDown = false;
      api.read.mockResolvedValue(loaded(null));
      const view = shell();
      await nav().findByRole('link', { name: 'Specs' });
      expect(link()).not.toBeInTheDocument();
      view.unmount();
    }
  });

  describe('its landing', () => {
    const withHome = () =>
      renderAt('/acme/team', <TenantLanding fallback={<div>Fallback page</div>} home={<div>Home page</div>} />, '/:namespace/:memex');
    const page = (path: string) =>
      renderAt(
        path,
        <GettingStartedRoute page={(variant) => <div>Getting Started {variant}</div>} />,
        '/:namespace/:memex/getting-started',
      );

    it('still lands a new person on Getting Started before the first result', async () => {
      tagAc(AC634(24));
      session.newExperience = true;
      session.gettingStarted = 'full';
      api.read.mockResolvedValue(loaded(CUT_DOWN));
      withHome();
      expect(await screen.findByText('Home page')).toBeInTheDocument();
    });

    it('never lands someone who hid it on Getting Started', async () => {
      tagAc(AC634(24));
      session.newExperience = true;
      session.gettingStarted = 'hidden';
      api.read.mockResolvedValue(loaded(CUT_DOWN));
      withHome();
      expect(await screen.findByText('Specs page')).toBeInTheDocument();
    });

    it('keeps an invited person on their usual landing', async () => {
      tagAc(AC634(25));
      session.gettingStarted = 'connect';
      api.read.mockResolvedValue(loaded(null));
      withHome();
      expect(await screen.findByText('Fallback page')).toBeInTheDocument();
      expect(screen.queryByText('Home page')).not.toBeInTheDocument();
    });

    it('opens the page after the first result, and the invited page for an invited person', async () => {
      tagAc(AC634(24));
      tagAc(AC634(25));
      session.newExperience = true;
      session.gettingStarted = 'full';
      api.read.mockResolvedValue(loaded({ features: {}, firstAgentResultAt: NOW }));
      const view = page('/acme/team/getting-started');
      expect(await screen.findByText('Getting Started full')).toBeInTheDocument();
      view.unmount();

      session.newExperience = false;
      session.gettingStarted = 'connect';
      api.read.mockResolvedValue(loaded(null));
      page('/acme/team/getting-started');
      expect(await screen.findByText('Getting Started invited')).toBeInTheDocument();
    });

    const routes = (
      <Routes>
        <Route path="getting-started" element={<GettingStartedRoute page={() => <div>Getting Started</div>} />} />
        <Route path="home" element={<div>Landing page</div>} />
        <Route path="specs" element={<div>Specs page</div>} />
      </Routes>
    );

    it('sends someone who hid it to Specs, invited or not', async () => {
      tagAc(AC634(24));
      tagAc(AC634(26));
      for (const newExperience of [true, false]) {
        session.gettingStarted = 'hidden';
        session.newExperience = newExperience;
        api.read.mockResolvedValue(loaded({ features: {}, firstAgentResultAt: newExperience ? NOW : null }));
        const view = renderAt('/acme/team/getting-started', routes);
        expect(await screen.findByText('Specs page')).toBeInTheDocument();
        view.unmount();
      }
    });

    it('sends someone who never had it back to the normal landing', async () => {
      tagAc(AC634(25));
      session.gettingStarted = null;
      session.newExperience = false;
      api.read.mockResolvedValue(loaded({ features: {}, firstAgentResultAt: null }));
      renderAt('/acme/team/getting-started', routes);
      expect(await screen.findByText('Landing page')).toBeInTheDocument();
    });
  });
});

describe('a direct visit to a switched-off page', () => {
  const page = () => renderAt('/acme/team/drift', <FeatureRouteGate slug="drift"><div>Drift page</div></FeatureRouteGate>);

  it('opens existing content whatever the sidebar shows', async () => {
    tagAc(AC(5));
    tagAc(AC(11));
    api.read.mockResolvedValue(loaded(CUT_DOWN));
    api.content.mockResolvedValue({ drift: true });
    page();
    expect(await screen.findByText('Drift page')).toBeInTheDocument();
    expect(screen.queryByTestId('feature-off-notice')).toBeNull();
  });

  it('opens the page if the content check fails', async () => {
    tagAc(AC(5));
    api.read.mockResolvedValue(loaded(CUT_DOWN));
    api.content.mockRejectedValue(new Error('down'));
    page();
    expect(await screen.findByText('Drift page')).toBeInTheDocument();
  });

  it('explains an empty page and lets an admin turn it on', async () => {
    tagAc(AC(12));
    api.read.mockResolvedValue(loaded(CUT_DOWN));
    api.content.mockResolvedValue({ drift: false });
    api.set.mockResolvedValue({ features: { drift: { via: 'manual', at: NOW } } });
    page();
    expect(await screen.findByTestId('feature-off-notice')).toHaveTextContent('no longer agree');
    expect(screen.getByRole('link', { name: 'Connect a coding agent' })).toHaveAttribute('href', '/settings/integrations');
    await userEvent.click(screen.getByTestId('feature-off-turn-on'));
    expect(api.set).toHaveBeenCalledWith('acme', 'team', 'm1', 'drift', true);
    expect(await screen.findByText('Drift page')).toBeInTheDocument();
  });

  it('offers no switch to someone who cannot configure the Memex', async () => {
    tagAc(AC(12));
    session.memberships[0].role = 'member';
    api.read.mockResolvedValue(loaded(CUT_DOWN));
    api.content.mockResolvedValue({ drift: false });
    page();
    expect(await screen.findByTestId('feature-off-ask-admin')).toHaveTextContent('administrator');
    expect(screen.queryByTestId('feature-off-turn-on')).toBeNull();
  });

  it('checks nothing for a feature that is on', async () => {
    api.read.mockResolvedValue(loaded(null));
    page();
    expect(await screen.findByText('Drift page')).toBeInTheDocument();
    expect(api.content).not.toHaveBeenCalled();
  });
});

describe('Features in Memex settings', () => {
  it('lists every feature, with switches and the reason each is on', async () => {
    tagAc(AC(3));
    api.read.mockResolvedValue(loaded({ features: { drift: { via: 'used', at: NOW }, insights: { via: 'unlocked', at: NOW } } }));
    api.set.mockResolvedValue({ features: { insights: { via: 'unlocked', at: NOW } } });
    renderAt('/acme/team/settings', <FeaturesSettings canManage />);
    expect(await screen.findByTestId('feature-row-specs-status')).toHaveTextContent('Always on');
    expect(screen.getByTestId('feature-row-standards-status')).toHaveTextContent('Always on');
    expect(screen.queryByTestId('feature-switch-specs')).toBeNull();
    expect(screen.getByTestId('feature-row-drift-status')).toHaveTextContent('first used');
    expect(screen.getByTestId('feature-row-insights-status')).toHaveTextContent('unlocked');
    // spec-646: Pulse is no longer a feature.
    expect(screen.queryByTestId('feature-row-pulse')).toBeNull();
    expect(screen.getByTestId('feature-row-trails-status')).toHaveTextContent('Off');
    expect(screen.getByTestId('milestones-settings')).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('feature-switch-drift'));
    expect(api.set).toHaveBeenCalledWith('acme', 'team', 'm1', 'drift', false);
    await waitFor(() => expect(screen.getByTestId('feature-switch-drift')).toHaveAttribute('aria-checked', 'false'));
  });

  it('is read-only for someone who cannot configure the Memex', async () => {
    tagAc(AC(3));
    tagAc(AC(10));
    api.read.mockResolvedValue(loaded(CUT_DOWN));
    renderAt('/acme/team/settings', <FeaturesSettings canManage={false} />);
    expect(await screen.findByTestId('feature-row-milestones')).toBeInTheDocument();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getByTestId('features-settings')).toHaveTextContent('An administrator of this Memex can change these');
  });
});

describe('landing', () => {
  const landing = () => renderAt('/acme/team', <TenantLanding fallback={<div>Fallback page</div>} />, '/:namespace/:memex');

  it('keeps the current landing for a NULL Memex', async () => {
    tagAc(AC(4));
    api.read.mockResolvedValue(loaded(null));
    landing();
    expect(await screen.findByText('Fallback page')).toBeInTheDocument();
  });

  it('spec-646: sends someone outside the new experience to Specs, even with Trails on', async () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-646/acs/ac-1');
    tagAc('mindset-prod/memex-building-itself/specs/spec-646/acs/ac-10');
    api.read.mockResolvedValue(loaded({ features: { trails: { via: 'unlocked', at: NOW } } }));
    landing();
    expect(await screen.findByText('Specs page')).toBeInTheDocument();
    expect(screen.queryByText('Fallback page')).not.toBeInTheDocument();
  });

  it('sends the new experience to Specs after the first agent result', async () => {
    session.newExperience = true;
    api.read.mockResolvedValue(loaded({ features: {}, firstAgentResultAt: NOW }));
    landing();
    expect(await screen.findByText('Specs page')).toBeInTheDocument();
  });

  describe('with Home supplied (spec-631)', () => {
    const withHome = (path = '/acme/team') =>
      renderAt(
        path,
        <TenantLanding fallback={<div>Fallback page</div>} home={<div>Home page</div>} />,
        '/:namespace/:memex',
      );

    it('lands the new experience on Home before the first agent result', async () => {
      tagAc(AC(15));
      tagAc(AC631(12));
      session.newExperience = true;
      api.read.mockResolvedValue(loaded(CUT_DOWN));
      withHome();
      expect(await screen.findByText('Home page')).toBeInTheDocument();
    });

    it('lands on Specs after the first agent result', async () => {
      tagAc(AC(15));
      session.newExperience = true;
      api.read.mockResolvedValue(loaded({ features: {}, firstAgentResultAt: NOW }));
      withHome();
      expect(await screen.findByText('Specs page')).toBeInTheDocument();
    });

    it('ms-9: lands on Milestones after Getting Started when the Memex has Milestones on', async () => {
      session.newExperience = true;
      milestonesSwitch.status = 'ready';
      milestonesSwitch.enabled = true;
      api.read.mockResolvedValue(loaded({ features: {}, firstAgentResultAt: NOW }));
      withHome();
      expect(await screen.findByText('Milestones page')).toBeInTheDocument();
    });

    it('ms-9: still lands on Home before Getting Started is done, even with Milestones on', async () => {
      session.newExperience = true;
      milestonesSwitch.status = 'ready';
      milestonesSwitch.enabled = true;
      api.read.mockResolvedValue(loaded(CUT_DOWN));
      withHome();
      expect(await screen.findByText('Home page')).toBeInTheDocument();
    });

    it('ms-9: lands on Specs when Milestones is off', async () => {
      session.newExperience = true;
      milestonesSwitch.status = 'ready';
      milestonesSwitch.enabled = false;
      api.read.mockResolvedValue(loaded({ features: {}, firstAgentResultAt: NOW }));
      withHome();
      expect(await screen.findByText('Specs page')).toBeInTheDocument();
    });

    it('ms-9: an established user lands on Milestones when it is on', async () => {
      milestonesSwitch.status = 'ready';
      milestonesSwitch.enabled = true;
      api.read.mockResolvedValue(loaded(null));
      withHome();
      expect(await screen.findByText('Milestones page')).toBeInTheDocument();
    });

    it('keeps someone on Home when the result arrives, so they can see it', async () => {
      tagAc(AC631(11));
      session.newExperience = true;
      api.read.mockResolvedValue(loaded(CUT_DOWN));
      withHome();
      await screen.findByText('Home page');
      api.read.mockResolvedValue(loaded({ features: {}, firstAgentResultAt: NOW }));
      act(() => stream.emit?.([{ entity: 'memex' }]));
      await waitFor(() => expect(api.read).toHaveBeenCalledTimes(2));
      expect(screen.getByText('Home page')).toBeInTheDocument();
      expect(screen.queryByText('Specs page')).not.toBeInTheDocument();
    });

    it('does not show Home to someone outside the new experience', async () => {
      tagAc(AC(15));
      tagAc(AC631(10));
      tagAc(AC631(12));
      api.read.mockResolvedValue(loaded(null));
      withHome();
      expect(await screen.findByText('Fallback page')).toBeInTheDocument();
      expect(screen.queryByText('Home page')).not.toBeInTheDocument();
    });

    it('falls back to the normal landing when the read fails', async () => {
      tagAc(AC631(12));
      session.newExperience = true;
      api.read.mockRejectedValue(new Error('down'));
      withHome();
      expect(await screen.findByText('Fallback page')).toBeInTheDocument();
    });
  });

  it('names Home as the landing until the first agent result', () => {
    expect(newExperienceLanding({ features: {} })).toBe('home');
    expect(newExperienceLanding({ features: {}, firstAgentResultAt: NOW })).toBe('specs');
  });
});

// spec-664 (ac-13): Insights gets its own sidebar item while it is on; the features with
// no sidebar item say where they show up.
describe('feature placement (spec-664 ac-13)', () => {
  const AC664_13 = 'mindset-prod/memex-building-itself/specs/spec-664/acs/ac-13';

  it('Insights sits after Standards and before Skills and the Drift map, linking where Stats does', async () => {
    tagAc(AC664_13);
    tagAc('mindset-prod/memex-building-itself/specs/spec-664/acs/ac-18');
    api.read.mockResolvedValue(loaded(null));
    shell();
    const insights = await nav().findByRole('link', { name: 'Insights' });
    expect(insights).toHaveAttribute('href', '/acme/team/insights');
    const order = nav()
      .getAllByRole('link')
      .map((l) => l.textContent?.trim())
      .filter((t): t is string => ['Standards', 'Insights', 'Skills', 'Drift map'].includes(t ?? ''));
    expect(order).toEqual(['Standards', 'Insights', 'Skills', 'Drift map']);
  });

  it('has no Insights item while the feature is off', async () => {
    tagAc(AC664_13);
    tagAc('mindset-prod/memex-building-itself/specs/spec-664/acs/ac-18');
    api.read.mockResolvedValue(loaded({ features: { skills: { via: 'manual', at: NOW } } }));
    shell();
    await nav().findByRole('link', { name: 'Skills' });
    expect(nav().queryByRole('link', { name: 'Insights' })).toBeNull();
  });

  it('the switch copy says where Drift, Build Issues and QA reports appear', async () => {
    tagAc(AC664_13);
    tagAc('mindset-prod/memex-building-itself/specs/spec-664/acs/ac-18');
    api.read.mockResolvedValue(loaded(CUT_DOWN));
    renderAt('/acme/team/settings', <FeaturesSettings canManage />);
    expect(await screen.findByTestId('feature-row-drift-appears-in')).toHaveTextContent('Shows as a tab in Inbox.');
    expect(screen.getByTestId('feature-row-issues-appears-in')).toHaveTextContent('Shows as a tab in Inbox.');
    expect(screen.getByTestId('feature-row-qa-reports-appears-in')).toHaveTextContent('Shows as a filter on Specs.');
    // A feature with its own sidebar item needs no such line.
    expect(screen.queryByTestId('feature-row-insights-appears-in')).toBeNull();
    expect(screen.queryByTestId('feature-row-skills-appears-in')).toBeNull();
  });
});
