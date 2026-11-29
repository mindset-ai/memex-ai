// spec-634 issue-11: Getting Started is a guided checklist. Three steps, one open at a time;
// a finished step folds to a tick and a summary, and the page moves itself on as the goal is
// chosen and the agent connects.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MemexFeatureState } from '@memex/shared';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-634/acs/ac-${n}`;

const { features, api, track } = vi.hoisted(() => ({
  features: { state: { features: {} } as MemexFeatureState },
  api: { connection: vi.fn(), email: vi.fn(), spec: vi.fn() },
  track: vi.fn(),
}));

vi.mock('../api/firstRunHome', () => ({
  fetchAgentConnection: api.connection,
  emailSetupSteps: api.email,
  fetchNewestOpenSpec: api.spec,
}));
vi.mock('../components/features/MemexFeatures', () => ({
  useMemexFeatures: () => ({ state: features.state, namespace: 'acme', memex: 'team' }),
}));
vi.mock('../components/AuthContext', () => ({
  useAuth: () => ({ session: { user: { experience: 'new' }, memberships: [] } }),
}));
vi.mock('../components/PageHeader', () => ({ PageHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));

import { FirstRunHome } from './FirstRunHome';

const writeText = vi.fn();

function renderHome() {
  window.history.pushState({}, '', '/acme/team/home');
  return render(
    <MemoryRouter>
      <FirstRunHome />
    </MemoryRouter>,
  );
}
function setupUser() {
  const user = userEvent.setup();
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  return user;
}
const stepEl = (n: number) => screen.getByTestId(`home-step-${n}`);
const step = (n: number) => within(stepEl(n));
const openSteps = () => screen.getAllByTestId(/^home-step-\d$/).filter((el) => el.dataset.state === 'open');
const goal = (name: RegExp | string) => step(1).getByRole('button', { name });
/** spec-652: choose a listed goal, which shows what it asks, then Continue to the next step. */
const choose = async (user: { click: (el: Element) => Promise<void> }, name: RegExp) => {
  await user.click(goal(name));
  await user.click(step(1).getByRole('button', { name: 'Continue' }));
};
/** The agent connects, and the page hears about it when the person comes back to the tab. */
const agentConnects = async () => {
  api.connection.mockResolvedValue(true);
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
};

beforeEach(() => {
  vi.clearAllMocks();
  features.state = { features: {} };
  api.connection.mockResolvedValue(false);
  api.email.mockResolvedValue('sent');
  api.spec.mockResolvedValue(null);
  writeText.mockResolvedValue(undefined);
});

describe('one step open at a time', () => {
  it('opens on step 1, with the later steps showing only their titles', async () => {
    tagAc(AC(19));
    tagAc(AC(18));
    renderHome();
    expect(step(1).getByRole('heading', { name: 'What should your agent do first?' })).toBeInTheDocument();
    expect(step(2).getByRole('heading', { name: 'Connect your coding agent' })).toBeInTheDocument();
    expect(step(3).getByRole('heading', { name: 'Paste this prompt into your agent' })).toBeInTheDocument();
    expect(openSteps()).toEqual([stepEl(1)]);
    expect(stepEl(1)).toHaveAttribute('aria-current', 'step');

    await waitFor(() => expect(api.connection).toHaveBeenCalled());
    for (const [later, title] of [
      [2, 'Connect your coding agent'],
      [3, 'Paste this prompt into your agent'],
    ] as const) {
      expect(stepEl(later).dataset.state).toBe('todo');
      expect(stepEl(later).textContent).toBe(`${later}${title}Not started`);
      expect(step(later).queryAllByRole('button')).toHaveLength(0);
    }
    expect(screen.queryByTestId('home-install-block')).not.toBeInTheDocument();
    expect(screen.queryByTestId('home-prompt')).not.toBeInTheDocument();
  });

  it('keeps exactly one step open as the person moves through them', async () => {
    tagAc(AC(19));
    const user = setupUser();
    renderHome();
    await choose(user, /Plan a new feature/);
    expect(openSteps()).toEqual([stepEl(2)]);
    await user.click(await step(2).findByRole('button', { name: "I've connected, show the prompt" }));
    expect(openSteps()).toEqual([stepEl(3)]);
    await user.click(step(1).getByRole('button', { name: 'Change your goal' }));
    expect(openSteps()).toEqual([stepEl(1)]);
  });
});

describe('a finished step folds to a summary, and Change reopens step 1', () => {
  it('summarises the goal with a tick and a Change control', async () => {
    tagAc(AC(20));
    tagAc(AC(18));
    const user = setupUser();
    renderHome();
    await choose(user, /Run a drift report/);
    expect(stepEl(1).dataset.state).toBe('done');
    expect(step(1).getByText('Done')).toBeInTheDocument();
    expect(step(1).getByTestId('home-step-summary')).toHaveTextContent('Run a drift report');
    expect(step(1).queryByRole('button', { name: /Plan a new feature/ })).not.toBeInTheDocument();

    await user.click(step(1).getByRole('button', { name: 'Change your goal' }));
    expect(goal(/Run a drift report/)).toHaveAttribute('aria-pressed', 'true');
    expect(goal(/Plan a new feature/)).toHaveAttribute('aria-pressed', 'false');
    // The focus follows the step that opened, for keyboard and screen-reader users.
    expect(step(1).getByRole('heading', { name: 'What should your agent do first?' })).toHaveFocus();
  });

  it('keeps a typed goal and the chosen agent when the goal is changed', async () => {
    tagAc(AC(20));
    const user = setupUser();
    renderHome();
    const field = step(1).getByLabelText('Or describe something else');
    expect(field).toHaveAttribute('maxlength', '200');
    expect(step(1).getByRole('button', { name: 'Use this' })).toBeDisabled();
    await user.type(field, 'tidy the release notes');
    await user.click(step(1).getByRole('button', { name: 'Use this' }));
    expect(step(1).getByTestId('home-step-summary')).toHaveTextContent('tidy the release notes');

    await user.selectOptions(await step(2).findByLabelText('Your coding agent'), 'cursor');
    await user.click(step(1).getByRole('button', { name: 'Change your goal' }));
    expect(step(1).getByLabelText('Or describe something else')).toHaveValue('tidy the release notes');

    await choose(user, /Build a Spec/);
    expect(step(2).getByLabelText('Your coding agent')).toHaveValue('cursor');
  });

  it('says which agent connected', async () => {
    tagAc(AC(20));
    const user = setupUser();
    renderHome();
    await choose(user, /Plan a new feature/);
    await step(2).findByText('Waiting for connection');
    await agentConnects();
    expect(await step(2).findByTestId('home-step-summary')).toHaveTextContent('Claude Code connected');
    expect(stepEl(2).dataset.state).toBe('done');
  });
});

describe('choosing a goal moves the page on', () => {
  it('opens step 2 for someone not yet connected', async () => {
    tagAc(AC(21));
    tagAc(AC(18));
    const user = setupUser();
    renderHome();
    await waitFor(() => expect(api.connection).toHaveBeenCalled());
    await choose(user, /Teach me about Memex/);
    expect(stepEl(2).dataset.state).toBe('open');
    expect(step(2).getByRole('heading', { name: 'Connect your coding agent' })).toHaveFocus();
    expect(step(2).getByLabelText('Your coding agent')).toHaveValue('claude-code');
    expect(screen.getByTestId('home-install-block')).toHaveTextContent(/^claude mcp add --transport http memex /);
  });

  it('opens step 3 when the agent is already connected, with step 2 marked done', async () => {
    tagAc(AC(21));
    api.connection.mockResolvedValue(true);
    const user = setupUser();
    renderHome();
    expect(await step(2).findByTestId('home-step-summary')).toHaveTextContent('Connected');
    expect(stepEl(2).dataset.state).toBe('done');
    expect(stepEl(1).dataset.state).toBe('open');

    await choose(user, /Plan a new feature/);
    expect(stepEl(3).dataset.state).toBe('open');
    expect(screen.getByTestId('home-prompt')).toHaveTextContent('Use my Memex `acme/team`');
    expect(screen.queryByTestId('home-install-block')).not.toBeInTheDocument();
  });

  it('records a goal once, however often it is chosen again', async () => {
    tagAc(AC(21));
    const user = setupUser();
    renderHome();
    await choose(user, /Plan a new feature/);
    await user.click(step(1).getByRole('button', { name: 'Change your goal' }));
    await choose(user, /Plan a new feature/);
    expect(stepEl(2).dataset.state).toBe('open');
    const goals = track.mock.calls.filter(([name]) => name === 'home.goal_selected');
    expect(goals).toEqual([['home.goal_selected', { goal_category: 'plan' }]]);
    expect(track.mock.calls.filter(([name]) => name === 'home.viewed')).toHaveLength(1);
  });

  it('chooses a goal from the keyboard', async () => {
    tagAc(AC(18));
    const user = setupUser();
    renderHome();
    goal(/Build a Spec/).focus();
    await user.keyboard('{Enter}');
    // spec-652: the choice shows what it asks first; Continue moves on.
    expect(stepEl(1).dataset.state).toBe('open');
    step(1).getByRole('button', { name: 'Continue' }).focus();
    await user.keyboard('{Enter}');
    expect(stepEl(2).dataset.state).toBe('open');
    expect(step(1).getByTestId('home-step-summary')).toHaveTextContent('Build a Spec');
  });
});

describe('connecting opens step 3', () => {
  it('moves on by itself when the agent connects, with no reload', async () => {
    tagAc(AC(22));
    tagAc(AC(18));
    const user = setupUser();
    renderHome();
    await choose(user, /Plan a new feature/);
    const select = await step(2).findByLabelText('Your coding agent');
    select.focus();
    await agentConnects();
    await waitFor(() => expect(stepEl(3).dataset.state).toBe('open'));
    expect(step(3).getByRole('heading', { name: 'Paste this prompt into your agent' })).toHaveFocus();
    expect(step(3).getByRole('status')).toHaveTextContent('Waiting for your first result');
    expect(step(2).getByRole('status')).toHaveTextContent('Claude Code connected');
  });

  it('lets the person open step 3 themselves if detection is slow', async () => {
    tagAc(AC(22));
    const user = setupUser();
    renderHome();
    await choose(user, /Plan a new feature/);
    await step(2).findByText('Waiting for connection');
    await user.click(step(2).getByRole('button', { name: "I've connected, show the prompt" }));
    expect(stepEl(3).dataset.state).toBe('open');
    expect(stepEl(2).dataset.state).toBe('todo');
    await user.click(step(3).getByRole('button', { name: 'Copy the prompt' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(screen.getByTestId('home-prompt').textContent));
    expect(track).toHaveBeenCalledWith('connect.prompt_copied', { client: 'claude-code', surface: 'home' });

    // A connection seen later marks step 2 done and leaves step 3 open.
    await agentConnects();
    await waitFor(() => expect(stepEl(2).dataset.state).toBe('done'));
    expect(stepEl(3).dataset.state).toBe('open');
  });
});

describe('the first result is unchanged', () => {
  it('opens on step 3 with the result link, and nothing left to do', () => {
    tagAc(AC(23));
    features.state = {
      features: {},
      firstAgentResultAt: '2026-11-19T00:00:00.000Z',
      firstAgentResult: { docType: 'spec', handle: 'spec-7' },
    };
    renderHome();
    expect(openSteps()).toEqual([stepEl(3)]);
    expect(stepEl(2).dataset.state).toBe('done');
    expect(step(3).getByRole('status')).toHaveTextContent('Your first result is ready');
    expect(step(3).getByTestId('home-first-result')).toHaveAttribute('href', '/acme/team/specs/spec-7');
    expect(screen.queryByTestId('home-prompt')).not.toBeInTheDocument();
    expect(api.connection).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Email me these steps' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('home-no-agent')).not.toBeInTheDocument();
  });

  it('opens step 3 when the result arrives while the page is open', async () => {
    tagAc(AC(23));
    const user = setupUser();
    const view = renderHome();
    await choose(user, /Plan a new feature/);
    expect(stepEl(2).dataset.state).toBe('open');
    features.state = {
      features: {},
      firstAgentResultAt: '2026-11-19T00:00:00.000Z',
      firstAgentResult: { docType: 'standard', handle: 'std-1' },
    };
    view.rerender(
      <MemoryRouter>
        <FirstRunHome />
      </MemoryRouter>,
    );
    expect(openSteps()).toEqual([stepEl(3)]);
    expect(step(3).getByRole('link', { name: 'Open your Standards' })).toHaveAttribute('href', '/acme/team/standards');
  });
});

describe('a closed step can be reopened', () => {
  it('reopens the connect step after the person skipped ahead to the prompt', async () => {
    tagAc(AC(20));
    const user = setupUser();
    renderHome();
    await choose(user, /Plan a new feature/);
    await user.click(await step(2).findByRole('button', { name: "I've connected, show the prompt" }));
    expect(openSteps()).toEqual([stepEl(3)]);
    expect(step(2).getByTestId('home-step-summary')).toHaveTextContent('Not connected yet');

    await user.click(step(2).getByRole('button', { name: 'Show the connect steps again' }));
    expect(openSteps()).toEqual([stepEl(2)]);
    expect(screen.getByTestId('home-install-block')).toBeInTheDocument();
  });

  it('lets a connected person reopen the connect step without being moved on again', async () => {
    tagAc(AC(20));
    tagAc(AC(22));
    const user = setupUser();
    renderHome();
    await choose(user, /Plan a new feature/);
    await agentConnects();
    await waitFor(() => expect(openSteps()).toEqual([stepEl(3)]));

    await user.click(step(2).getByRole('button', { name: 'Show the connect steps again' }));
    expect(openSteps()).toEqual([stepEl(2)]);
    expect(screen.getByTestId('home-install-block')).toBeInTheDocument();
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(openSteps()).toEqual([stepEl(2)]);

    await user.click(step(3).getByRole('button', { name: 'Show the prompt again' }));
    expect(openSteps()).toEqual([stepEl(3)]);
  });
});
