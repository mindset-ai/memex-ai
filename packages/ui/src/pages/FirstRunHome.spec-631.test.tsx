import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MemexFeatureState } from '@memex/shared';
import { agentInstallRoutes, mcpUrl } from '../utils/mcpUrl';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-631/acs/ac-${n}`;

const { features, api, track, auth } = vi.hoisted(() => ({
  features: { state: { features: {} } as MemexFeatureState },
  auth: { experience: null as string | null, kind: 'org' },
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
  useAuth: () => ({
    session: {
      user: { experience: auth.experience },
      memberships: [{ slug: 'acme', memexSlug: 'team', kind: auth.kind }],
    },
  }),
}));
vi.mock('../components/PageHeader', () => ({ PageHeader: () => null }));
vi.mock('../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));

import { useAgentConnection } from '../hooks/useAgentConnection';
import { FirstRunHome } from './FirstRunHome';

const NOW = '2026-11-18T00:00:00.000Z';
const writeText = vi.fn();

function renderHome() {
  window.history.pushState({}, '', '/acme/team/home');
  return render(
    <MemoryRouter>
      <FirstRunHome />
    </MemoryRouter>,
  );
}

// spec-634 issue-11: the steps are 1 goal, 2 connect, 3 prompt, and one is open at a time.
const step = (n: number) => within(screen.getByTestId(`home-step-${n}`));
const goal = (name: RegExp | string) => step(1).getByRole('button', { name });
/** spec-652: choose a listed goal, which shows what it asks, then Continue to the next step. */
const choose = async (user: { click: (el: Element) => Promise<void> }, name: RegExp) => {
  await user.click(goal(name));
  await user.click(step(1).getByRole('button', { name: 'Continue' }));
};
const prompt = () => screen.getByTestId('home-prompt').textContent;
const connectionRead = () => waitFor(() => expect(api.connection).toHaveBeenCalled());
type User = ReturnType<typeof userEvent.setup>;
/** From step 2, open the prompt step by hand, as someone whose agent is slow to show. */
const showPrompt = (user: User) => user.click(step(2).getByRole('button', { name: "I've connected, show the prompt" }));

beforeEach(() => {
  vi.clearAllMocks();
  features.state = { features: {} };
  auth.experience = null;
  auth.kind = 'org';
  api.connection.mockResolvedValue(false);
  api.email.mockResolvedValue('sent');
  api.spec.mockResolvedValue(null);
  writeText.mockResolvedValue(undefined);
});

// userEvent installs its own clipboard, so ours goes on afterwards.
function setupUser() {
  const user = userEvent.setup();
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  return user;
}

describe('coming back (spec-633 issue-1)', () => {
  it('welcomes a returning user in the Memex they kept and leads to their Specs', async () => {
    auth.experience = 'returning';
    auth.kind = 'personal';
    renderHome();
    const welcome = screen.getByTestId('home-welcome-back');
    expect(welcome).toHaveTextContent('Welcome back. Everything you made is still here.');
    expect(within(welcome).getByRole('link', { name: 'Open your Specs' })).toHaveAttribute(
      'href',
      '/acme/team/specs',
    );
    await connectionRead();
  });

  it('says nothing to a returning user in their new Memex, or to a new user', async () => {
    auth.experience = 'returning';
    const { unmount } = renderHome();
    expect(screen.queryByTestId('home-welcome-back')).not.toBeInTheDocument();
    await connectionRead();
    unmount();
    auth.experience = 'new';
    auth.kind = 'personal';
    renderHome();
    expect(screen.queryByTestId('home-welcome-back')).not.toBeInTheDocument();
    await connectionRead();
  });
});

describe('choosing a goal', () => {
  it('asks the question with nothing selected and no prompt yet', async () => {
    tagAc(AC(2));
    renderHome();
    expect(screen.getByRole('heading', { name: 'What should your agent do first?' })).toBeInTheDocument();
    // spec-634 issue-11: four listed goals and a "something else" field, nothing chosen.
    const goals = step(1).getAllByRole('button', { pressed: false });
    expect(goals).toHaveLength(4);
    expect(step(1).queryAllByRole('button', { pressed: true })).toHaveLength(0);
    expect(step(1).getByLabelText('Or describe something else')).toHaveValue('');
    expect(screen.queryByTestId('home-prompt')).not.toBeInTheDocument();
    await connectionRead();
    expect(track).toHaveBeenCalledWith('home.viewed');
  });

  it('shows the prompt for the chosen goal and records only its category', async () => {
    tagAc(AC(2));
    tagAc(AC(8));
    const user = setupUser();
    renderHome();
    await choose(user, /Build a Spec/);
    await showPrompt(user);
    // spec-652: with no open Spec in the Memex, the Build prompt asks which Spec to build.
    expect(prompt()).toContain('to build the Spec I name:');
    expect(track).toHaveBeenCalledWith('home.goal_selected', { goal_category: 'build' });
    await user.click(step(3).getByRole('button', { name: 'Copy the prompt' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(prompt()));
    expect(track).toHaveBeenCalledWith('connect.prompt_copied', { client: 'claude-code', surface: 'home' });
  });

  it('shows the Standards import prompt (now the drift report)', async () => {
    tagAc(AC(17));
    const user = setupUser();
    renderHome();
    await choose(user, /Run a drift report/);
    await showPrompt(user);
    expect(prompt()).toMatch(/^Find the coding standards in this codebase/);
  });

  it('Something else is one bounded field, and the words stay out of analytics and email', async () => {
    tagAc(AC(2));
    tagAc(AC(8));
    const typed = 'migrate the private harbour billing';
    const user = setupUser();
    renderHome();
    const field = step(1).getByLabelText('Or describe something else');
    expect(field).toHaveAttribute('maxlength', '200');
    expect(step(1).getByRole('button', { name: 'Use this' })).toBeDisabled();
    await user.type(field, typed);
    await user.click(step(1).getByRole('button', { name: 'Use this' }));
    await showPrompt(user);
    expect(prompt()).toContain(`<goal>\n${typed}\n</goal>`);

    await user.click(step(3).getByRole('button', { name: 'Copy the prompt' }));
    await user.click(screen.getByRole('button', { name: 'Email me these steps' }));
    await screen.findByText('Sent. Check your inbox.');

    expect(api.email).toHaveBeenCalledWith('custom');
    expect(track).toHaveBeenCalledWith('home.goal_selected', { goal_category: 'custom' });
    expect(JSON.stringify(track.mock.calls)).not.toContain('harbour');
    expect(JSON.stringify(api.email.mock.calls)).not.toContain('harbour');
  });
});

describe('installing', () => {
  it('defaults to Claude Code with its command for this environment', async () => {
    tagAc(AC(3));
    tagAc(AC(15));
    const user = setupUser();
    renderHome();
    await choose(user, /Plan a new feature/);
    const agent = await step(2).findByLabelText('Your coding agent');
    expect(agent).toHaveValue('claude-code');
    const command = `claude mcp add --transport http memex ${mcpUrl}`;
    expect(screen.getByTestId('home-install-block')).toHaveTextContent(command);
    expect(step(2).getByText(/run \/mcp in Claude Code to sign in/)).toBeInTheDocument();
    await user.click(step(2).getByRole('button', { name: /Copy the Claude Code install command/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(command));
    expect(track).toHaveBeenCalledWith('connect.install_action', {
      client: 'claude-code',
      action: 'copy_command',
      surface: 'home',
    });
  });

  it('gives every other agent its own action', async () => {
    tagAc(AC(3));
    tagAc(AC(15));
    const user = setupUser();
    renderHome();
    await choose(user, /Plan a new feature/);
    const agent = await step(2).findByLabelText('Your coding agent');

    await user.selectOptions(agent, 'cursor');
    expect(track).toHaveBeenCalledWith('connect.client_selected', { client: 'cursor', surface: 'home' });
    expect(step(2).getByRole('link', { name: 'Add to Cursor' }).getAttribute('href')).toMatch(
      /^cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install\?name=memex&config=/,
    );

    await user.selectOptions(agent, 'vscode');
    expect(step(2).getByRole('link', { name: 'Add to VS Code' }).getAttribute('href')).toMatch(
      /^https:\/\/vscode\.dev\/redirect\?url=vscode%3Amcp%2Finstall/,
    );

    // spec-634: the local test environment cannot be reached from Claude, so no link is offered.
    await user.selectOptions(agent, 'claude-app');
    expect(step(2).queryByRole('link')).not.toBeInTheDocument();

    await user.selectOptions(agent, 'other');
    expect(screen.getByTestId('home-install-block')).toHaveTextContent(mcpUrl);
    await user.click(step(2).getByRole('button', { name: /Copy the Other install URL/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(mcpUrl));
  });

  it('sends the Claude app to the directory on production only', () => {
    tagAc(AC(15));
    const url = 'https://memex.ai/mcp';
    const prod = agentInstallRoutes(url, 'https://memex.ai').find((r) => r.id === 'claude-app')!;
    expect(prod.primary?.action).toMatchObject({ kind: 'link', href: 'https://claude.ai/directory/memex' });
    const int = agentInstallRoutes('https://int.example/mcp', 'https://int.example').find(
      (r) => r.id === 'claude-app',
    )!;
    expect(int.primary?.action).toMatchObject({ href: expect.stringContaining('add-custom-connector') });
    expect(int.fields?.map((field) => field.value)).toEqual(['Memex', 'https://int.example/mcp']);
  });

  it('does not ask a connected user to install again', async () => {
    tagAc(AC(16));
    api.connection.mockResolvedValue(true);
    const user = setupUser();
    renderHome();
    expect(await step(2).findByTestId('home-step-summary')).toHaveTextContent('Connected');
    await choose(user, /Plan a new feature/);
    expect(screen.getByTestId('home-step-3').dataset.state).toBe('open');
    expect(screen.queryByTestId('home-install-block')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Your coding agent')).not.toBeInTheDocument();
  });

  it('keeps the prompt step usable before any connection is seen', async () => {
    tagAc(AC(3));
    const user = setupUser();
    renderHome();
    await choose(user, /Plan a new feature/);
    await step(2).findByText('Waiting for connection');
    await showPrompt(user);
    expect(step(3).getByRole('button', { name: 'Copy the prompt' })).toBeEnabled();
  });
});

describe('the first result', () => {
  it.each([
    [{ docType: 'spec', handle: 'spec-7' }, 'Open your Spec', '/acme/team/specs/spec-7'],
    [{ docType: 'standard', handle: 'std-9' }, 'Open your Standards', '/acme/team/standards'],
    [{ docType: 'skill', handle: 'skill-2' }, 'Open your Skill', '/acme/team/skills/skill-2'],
    [{ docType: 'document', handle: 'doc-3' }, 'Open your document', '/acme/team/docs/doc-3'],
    [undefined, 'Open your Specs', '/acme/team/specs'],
  ])('links to %j', (result, label, href) => {
    tagAc(AC(4));
    tagAc(AC(18));
    features.state = { features: {}, firstAgentResultAt: NOW, firstAgentResult: result };
    renderHome();
    expect(step(2).getByText('Connected')).toBeInTheDocument();
    expect(step(3).getByText('Your first result is ready')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: label })).toHaveAttribute('href', href);
    expect(api.connection).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Email me these steps' })).not.toBeInTheDocument();
  });
});

describe('help for someone not ready yet', () => {
  it('reports what happened to the email request', async () => {
    tagAc(AC(6));
    api.email.mockResolvedValueOnce('limited').mockResolvedValueOnce('failed');
    const user = setupUser();
    renderHome();
    await choose(user, /Plan a new feature/);
    await user.click(screen.getByRole('button', { name: 'Email me these steps' }));
    await screen.findByText(/asked for this a few times/);
    expect(api.email).toHaveBeenCalledWith('plan');
    await user.click(screen.getByRole('button', { name: 'Email me these steps' }));
    await screen.findByText(/couldn't send that/);
  });

  it('tells someone without a coding agent how to get one, and shows no video', () => {
    tagAc(AC(1));
    tagAc(AC(13));
    const { container } = renderHome();
    const help = within(screen.getByTestId('home-no-agent'));
    expect(help.getByText(/Don't have a coding agent yet/)).toBeInTheDocument();
    expect(help.getByRole('link', { name: 'Claude Code' })).toBeInTheDocument();
    expect(help.getByRole('link', { name: 'Cursor' })).toBeInTheDocument();
    expect(container.querySelector('video, iframe')).toBeNull();
  });
});

describe('useAgentConnection', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const flush = () => act(() => vi.advanceTimersByTimeAsync(0));

  it('updates without a refresh, at a slow pace, and stops once connected', async () => {
    tagAc(AC(4));
    const { result } = renderHook(() => useAgentConnection(true));
    await flush();
    expect(result.current).toBe(false);
    expect(api.connection).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    expect(api.connection).toHaveBeenCalledTimes(1);

    api.connection.mockResolvedValue(true);
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    expect(api.connection).toHaveBeenCalledTimes(2);
    expect(result.current).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(api.connection).toHaveBeenCalledTimes(2);
  });

  it('checks when the person returns, not while the tab is hidden, and stops on unmount', async () => {
    tagAc(AC(4));
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const { unmount } = renderHook(() => useAgentConnection(true));
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(api.connection).not.toHaveBeenCalled();

    visibility.mockReturnValue('visible');
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await flush();
    expect(api.connection).toHaveBeenCalledTimes(1);

    unmount();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(api.connection).toHaveBeenCalledTimes(1);
    visibility.mockRestore();
  });

  it('treats a failed first read as not connected, so the steps still show', async () => {
    tagAc(AC(4));
    api.connection.mockRejectedValue(new Error('down'));
    const { result } = renderHook(() => useAgentConnection(true));
    await flush();
    expect(result.current).toBe(false);
  });
});
