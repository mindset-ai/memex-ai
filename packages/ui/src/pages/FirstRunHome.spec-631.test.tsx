// spec-631: Getting Started in the new experience. spec-693 replaced the goal step and the
// prompt step, and spec-695 made the page two numbered steps, add Memex then start the agent
// (FirstRunHome.spec-695.test.tsx); what spec-631 still owns is held here: Claude Code by
// default with this environment's add command, every other agent's action (chosen from the
// "Your coding agent" radio group), the live connection read, the first result and help for
// someone not ready.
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
  api: { connection: vi.fn(), email: vi.fn(), setup: vi.fn() },
  track: vi.fn(),
}));

vi.mock('../api/firstRunHome', () => ({
  fetchAgentConnection: api.connection,
  emailSetupSteps: api.email,
  fetchSetupCommand: api.setup,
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
// spec-695: step 1 is only the add; starting the agent is step 2.
const COMMAND = `claude mcp add --scope user --transport http memex ${mcpUrl} --header "Authorization: Bearer mxt_abc"`;

function renderHome() {
  window.history.pushState({}, '', '/acme/team/home');
  return render(
    <MemoryRouter>
      <FirstRunHome />
    </MemoryRouter>,
  );
}

const connectionRead = () => waitFor(() => expect(api.connection).toHaveBeenCalled());
// spec-695: every agent is a radio in the picker, with Claude Code chosen first; the chosen
// agent's install action is in step 1.
const stepOne = () => within(screen.getByTestId('home-step-1'));
type User = ReturnType<typeof userEvent.setup>;
async function chooseAgent(user: User, name: string) {
  await user.click(within(screen.getByRole('group', { name: 'Your coding agent' })).getByRole('radio', { name }));
}

beforeEach(() => {
  vi.clearAllMocks();
  features.state = { features: {} };
  auth.experience = null;
  auth.kind = 'org';
  api.connection.mockResolvedValue(false);
  api.email.mockResolvedValue('sent');
  api.setup.mockResolvedValue({ token: 'mxt_abc', command: COMMAND, expiresAt: NOW });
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

describe('installing', () => {
  it('defaults to Claude Code with its command for this environment', async () => {
    tagAc(AC(15));
    const user = setupUser();
    renderHome();
    expect(screen.getByTestId('home-setup-command-text')).toHaveTextContent(
      `claude mcp add --scope user --transport http memex ${mcpUrl}`,
    );
    await user.click(screen.getByRole('button', { name: /Copy command/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(COMMAND));
    expect(track).toHaveBeenCalledWith('connect.install_action', {
      client: 'claude-code',
      action: 'copy_command',
      surface: 'home',
    });
  });

  it('gives every other agent its own action', async () => {
    tagAc(AC(15));
    const user = setupUser();
    renderHome();

    await chooseAgent(user, 'Cursor');
    expect(screen.getByRole('radio', { name: 'Cursor' })).toBeChecked();
    expect(track).toHaveBeenCalledWith('connect.client_selected', { client: 'cursor', surface: 'home' });
    expect(stepOne().getByRole('link', { name: 'Add to Cursor' }).getAttribute('href')).toMatch(
      /^cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install\?name=memex&config=/,
    );

    await chooseAgent(user, 'GitHub Copilot (VS Code)');
    expect(stepOne().getByRole('link', { name: 'Add to VS Code' }).getAttribute('href')).toMatch(
      /^https:\/\/vscode\.dev\/redirect\?url=vscode%3Amcp%2Finstall/,
    );

    // spec-634: the local test environment cannot be reached from Claude, so no link is offered.
    await chooseAgent(user, 'Claude app');
    expect(stepOne().queryByRole('link')).not.toBeInTheDocument();

    await chooseAgent(user, 'Codex');
    await user.click(stepOne().getByRole('button', { name: /Copy the Codex install command/ }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(`codex mcp add memex --url ${mcpUrl}`),
    );

    await chooseAgent(user, 'Other');
    expect(screen.getByTestId('home-install-block')).toHaveTextContent(mcpUrl);
    await user.click(stepOne().getByRole('button', { name: /Copy the Other install URL/ }));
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

  it('shows the connection as it arrives, with no reload', async () => {
    tagAc(AC(4));
    renderHome();
    await waitFor(() =>
      expect(screen.getByTestId('home-connection-status')).toHaveTextContent('Waiting for your agent to connect'),
    );
    api.connection.mockResolvedValue(true);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() =>
      expect(screen.getByTestId('home-connection-status')).toHaveTextContent(
        'Connected. Your agent is setting you up.',
      ),
    );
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
    expect(screen.getByTestId('home-connection-status')).toHaveTextContent('Your agent is connected');
    expect(screen.getByText('Your first result is ready')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: label })).toHaveAttribute('href', href);
    expect(api.connection).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Email me these steps' })).not.toBeInTheDocument();
  });
});

describe('help for someone not ready yet', () => {
  it('emails the steps and reports what happened to the request', async () => {
    tagAc(AC(6));
    api.email.mockResolvedValueOnce('sent').mockResolvedValueOnce('limited').mockResolvedValueOnce('failed');
    const user = setupUser();
    renderHome();
    await user.click(screen.getByRole('button', { name: 'Email me these steps' }));
    await screen.findByText('Sent. Check your inbox.');
    expect(api.email).toHaveBeenCalledWith();
    await user.click(screen.getByRole('button', { name: 'Email me these steps' }));
    await screen.findByText(/asked for this a few times/);
    await user.click(screen.getByRole('button', { name: 'Email me these steps' }));
    await screen.findByText(/couldn't send that/);
  });

  it('tells someone without a coding agent how to get one, and shows no video', () => {
    tagAc(AC(1));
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
