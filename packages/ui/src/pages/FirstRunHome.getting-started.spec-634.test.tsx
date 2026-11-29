// spec-634 issue-12: after the first result, Getting Started shows its completed progress and
// offers "Hide Getting Started", which is stored per person on the server.
// spec-634 issue-13: an invited person's Getting Started starts at connecting the agent, has
// no goal question, and ends with a prompt to work in the Memex they joined.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MemexFeatureState } from '@memex/shared';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-634/acs/ac-${n}`;
const NOW = '2026-11-18T00:00:00.000Z';

const { features, api, auth, track } = vi.hoisted(() => ({
  features: { state: { features: {} } as MemexFeatureState },
  api: { connection: vi.fn(), email: vi.fn(), hide: vi.fn(), spec: vi.fn() },
  auth: { updateSession: vi.fn(), experience: 'new' as string },
  track: vi.fn(),
}));

vi.mock('../api/firstRunHome', () => ({
  fetchAgentConnection: api.connection,
  emailSetupSteps: api.email,
  fetchNewestOpenSpec: api.spec,
}));
vi.mock('../api/auth', () => ({ hideGettingStartedApi: api.hide }));
vi.mock('../components/features/MemexFeatures', () => ({
  useMemexFeatures: () => ({ state: features.state, namespace: 'acme', memex: 'team' }),
}));
vi.mock('../components/AuthContext', () => ({
  useAuth: () => ({
    token: 'tok',
    updateSession: auth.updateSession,
    session: { user: { experience: auth.experience }, memberships: [] },
  }),
}));
vi.mock('../components/PageHeader', () => ({ PageHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));

import { FirstRunHome } from './FirstRunHome';

const writeText = vi.fn();

function renderPage(variant: 'full' | 'invited') {
  window.history.pushState({}, '', '/acme/team/getting-started');
  return render(
    <MemoryRouter initialEntries={['/acme/team/getting-started']}>
      <Routes>
        <Route path="/acme/team/getting-started" element={<FirstRunHome variant={variant} />} />
        <Route path="/acme/team/specs" element={<div>Specs page</div>} />
      </Routes>
    </MemoryRouter>,
  );
}
const steps = () => screen.getAllByTestId(/^home-step-\d$/);
const step = (n: number) => within(screen.getByTestId(`home-step-${n}`));

beforeEach(() => {
  vi.clearAllMocks();
  features.state = { features: {} };
  auth.experience = 'new';
  api.connection.mockResolvedValue(false);
  api.email.mockResolvedValue('sent');
  api.spec.mockResolvedValue(null);
  api.hide.mockResolvedValue({ gettingStarted: 'hidden' });
  writeText.mockResolvedValue(undefined);
});

/** userEvent replaces the clipboard, so ours goes in after it. */
function setupUser() {
  const user = userEvent.setup();
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  return user;
}

describe('spec-634 issue-12: after the first result', () => {
  it('shows completed progress and a Hide Getting Started control', async () => {
    tagAc(AC(24));
    features.state = { features: {}, firstAgentResultAt: NOW, firstAgentResult: { docType: 'spec', handle: 'spec-1' } };
    renderPage('full');
    expect(steps()).toHaveLength(3);
    for (const n of [1, 2, 3]) expect(step(n).getByText('Done')).toBeInTheDocument();
    expect(screen.getByTestId('home-first-result')).toHaveAttribute('href', '/acme/team/specs/spec-1');
    expect(screen.getByRole('button', { name: 'Hide Getting Started' })).toBeInTheDocument();
  });

  it('hides it on the server for this person, takes the session it returns and opens Specs', async () => {
    tagAc(AC(24));
    features.state = { features: {}, firstAgentResultAt: NOW };
    renderPage('full');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Hide Getting Started' }));
    expect(await screen.findByText('Specs page')).toBeInTheDocument();
    expect(api.hide).toHaveBeenCalledWith('tok');
    expect(auth.updateSession).toHaveBeenCalledWith({ gettingStarted: 'hidden' });
  });

  it('says so and stays put when hiding fails', async () => {
    tagAc(AC(24));
    features.state = { features: {}, firstAgentResultAt: NOW };
    api.hide.mockRejectedValue(new Error('down'));
    renderPage('full');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Hide Getting Started' }));
    expect(await screen.findByText("We couldn't hide it. Try again.")).toBeInTheDocument();
    expect(auth.updateSession).not.toHaveBeenCalled();
    expect(screen.queryByText('Specs page')).not.toBeInTheDocument();
  });

  it('offers no hide control before the first result, when it is still the landing', () => {
    tagAc(AC(24));
    renderPage('full');
    expect(screen.queryByRole('button', { name: 'Hide Getting Started' })).not.toBeInTheDocument();
  });
});

describe('spec-634 issue-13: the invited Getting Started', () => {
  beforeEach(() => {
    auth.experience = 'invited';
  });

  it('starts at connecting the agent, with no goal question and no setup email', async () => {
    tagAc(AC(25));
    tagAc(AC(27));
    renderPage('invited');
    expect(steps()).toHaveLength(2);
    expect(screen.queryByText('What should your agent do first?')).not.toBeInTheDocument();
    expect(step(1).getByRole('heading', { name: 'Connect your coding agent' })).toBeInTheDocument();
    expect(screen.getByTestId('home-step-1')).toHaveAttribute('data-state', 'open');
    expect(step(2).getByRole('heading', { name: 'Paste this prompt into your agent' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Email me these steps' })).not.toBeInTheDocument();
    await waitFor(() => expect(api.connection).toHaveBeenCalled());
    expect(await step(1).findByRole('button', { name: /Copy the Claude Code install command/ })).toBeInTheDocument();
  });

  it('moves on to a prompt that names the Memex once the agent connects', async () => {
    tagAc(AC(25));
    tagAc(AC(27));
    renderPage('invited');
    await waitFor(() => expect(api.connection).toHaveBeenCalled());
    api.connection.mockResolvedValue(true);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(screen.getByTestId('home-step-2')).toHaveAttribute('data-state', 'open'));
    const prompt = screen.getByTestId('home-prompt').textContent ?? '';
    expect(prompt).toContain('`acme/team`');
    expect(prompt).toMatch(/\/acme\/team\)/);
    await setupUser().click(step(2).getByRole('button', { name: 'Copy the prompt' }));
    expect(writeText).toHaveBeenCalledWith(prompt);
    expect(screen.queryByText('Waiting for your first result')).not.toBeInTheDocument();
  });

  it('ignores a first result the team already has, and can be hidden at any time', async () => {
    tagAc(AC(25));
    features.state = { features: {}, firstAgentResultAt: NOW };
    renderPage('invited');
    expect(screen.queryByTestId('home-first-result')).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Hide Getting Started' }));
    expect(await screen.findByText('Specs page')).toBeInTheDocument();
    expect(api.hide).toHaveBeenCalledTimes(1);
  });
});
