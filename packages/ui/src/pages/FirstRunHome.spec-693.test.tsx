// spec-693: Getting Started is one command to copy and four things to say. Mounts the page
// (std-45) with the server calls mocked; the setup-command route is t-2's, coded against the
// shared contract (SETUP_COMMAND_PATH / SetupCommandResponse).
import { act, cleanup as cleanupPage, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { AGENT_PHRASES, agentPhrasesFor, setupLine, type MemexFeatureState } from '@memex/shared';
import { mcpUrl } from '../utils/mcpUrl';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-693/acs/ac-${n}`;
const NOW = '2026-12-11T00:00:00.000Z';
const TOKEN = 'mxt_realSetupToken123';
const REAL = `claude mcp add --transport http memex ${mcpUrl} --header "Authorization: Bearer ${TOKEN}" && claude "Set me up in Memex"`;

const { features, api, track, auth } = vi.hoisted(() => ({
  features: { state: { features: {} } as MemexFeatureState },
  api: { connection: vi.fn(), email: vi.fn(), setup: vi.fn(), hide: vi.fn() },
  auth: { experience: 'new' as string, updateSession: vi.fn() },
  track: vi.fn(),
}));

vi.mock('../api/firstRunHome', () => ({
  fetchAgentConnection: api.connection,
  emailSetupSteps: api.email,
  fetchSetupCommand: api.setup,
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

function renderPage(variant: 'full' | 'invited' = 'full') {
  window.history.pushState({}, '', '/acme/team/home');
  return render(
    <MemoryRouter initialEntries={['/acme/team/home']}>
      <Routes>
        <Route path="/acme/team/home" element={<FirstRunHome variant={variant} />} />
        <Route path="/acme/team/specs" element={<div>Specs page</div>} />
      </Routes>
    </MemoryRouter>,
  );
}
/** userEvent installs its own clipboard, so ours goes on afterwards. */
function setupUser() {
  const user = userEvent.setup();
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  return user;
}
const commandText = () => screen.getByTestId('home-setup-command-text');
const copyCommand = () => screen.getByRole('button', { name: /Copy command/ });
const phrasesShown = () => screen.getAllByTestId('home-phrase').map((node) => node.textContent);
const connectionRead = () => waitFor(() => expect(api.connection).toHaveBeenCalled());
/** The phrases are for a connected agent: the page shows them once the agent has connected. */
async function renderConnected(variant: 'full' | 'invited' = 'full') {
  api.connection.mockResolvedValue(true);
  renderPage(variant);
  await screen.findByTestId('home-phrases');
}
const INTRO = 'Paste this into a terminal in your project folder. Claude Code connects to Memex and sets you up.';

beforeEach(() => {
  vi.clearAllMocks();
  features.state = { features: {} };
  auth.experience = 'new';
  api.connection.mockResolvedValue(false);
  api.email.mockResolvedValue('sent');
  api.setup.mockResolvedValue({ token: TOKEN, command: REAL, expiresAt: NOW });
  api.hide.mockResolvedValue({ gettingStarted: 'hidden' });
  writeText.mockResolvedValue(undefined);
});

describe('first view: one command, nothing to choose', () => {
  it('shows the whole command with the token masked, a Copy command button, and mints nothing on load', async () => {
    tagAc(AC(1));
    tagAc(AC(15));
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Getting Started' })).toBeInTheDocument();
    expect(screen.getByTestId('home-intro')).toHaveTextContent(INTRO);
    const text = commandText().textContent ?? '';
    expect(commandText()).toHaveAttribute('data-state', 'masked');
    expect(text).toContain(`claude mcp add --transport http memex ${mcpUrl} --header "Authorization: Bearer mxt_••••••••`);
    expect(text).toContain(`&& claude "${setupLine()}"`);
    expect(copyCommand()).toBeEnabled();
    await connectionRead();
    // Nothing to say to an agent that has not connected yet.
    expect(screen.queryByTestId('home-phrases')).not.toBeInTheDocument();
    expect(api.setup).not.toHaveBeenCalled();
    expect(track).toHaveBeenCalledWith('home.viewed');
  });

  it('has no goal cards, no Continue, no numbered steps and no separate prompt to paste', async () => {
    tagAc(AC(15));
    tagAc(AC(1));
    renderPage();
    expect(screen.queryByText('What should your agent do first?')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Continue' })).not.toBeInTheDocument();
    expect(screen.queryAllByRole('button', { pressed: true })).toHaveLength(0);
    expect(screen.queryAllByRole('button', { pressed: false })).toHaveLength(0);
    expect(screen.queryByTestId(/^home-step-/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Paste this prompt/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy the prompt' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    await connectionRead();
    expect(track.mock.calls.map(([name]) => name)).not.toContain('home.goal_selected');
  });
});

describe('copying the command', () => {
  it('mints on Copy, copies the real command, says Copied, records the install action and keeps the token off screen', async () => {
    tagAc(AC(15));
    tagAc(AC(1));
    const user = setupUser();
    renderPage();
    await user.click(copyCommand());
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(REAL));
    expect(api.setup).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('button', { name: /Copied/ })).toBeInTheDocument();
    expect(commandText()).toHaveAttribute('data-state', 'masked');
    expect(commandText().textContent).not.toContain(TOKEN);
    expect(track).toHaveBeenCalledWith('connect.install_action', {
      client: 'claude-code',
      action: 'copy_command',
      surface: 'home',
    });
  });

  it('asks the server again on every copy, so an unused token is replaced', async () => {
    tagAc(AC(15));
    const second = `${REAL.replace(TOKEN, 'mxt_second')}`;
    api.setup
      .mockResolvedValueOnce({ token: TOKEN, command: REAL, expiresAt: NOW })
      .mockResolvedValueOnce({ token: 'mxt_second', command: second, expiresAt: NOW });
    const user = setupUser();
    renderPage();
    await user.click(copyCommand());
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(REAL));
    await user.click(screen.getByRole('button', { name: /Copied|Copy command/ }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(second));
    expect(api.setup).toHaveBeenCalledTimes(2);
    expect(commandText().textContent).not.toMatch(/mxt_(realSetupToken123|second)/);
  });

  it('falls back to Select and copy, with the real command shown, when the clipboard refuses', async () => {
    tagAc(AC(15));
    writeText.mockRejectedValue(new Error('denied'));
    const user = setupUser();
    renderPage();
    await user.click(copyCommand());
    expect(await screen.findByRole('button', { name: /Select and copy/ })).toBeInTheDocument();
    expect(commandText()).toHaveTextContent(REAL);
    expect(window.getSelection()?.toString()).toBe(REAL);
  });

  it('says so and keeps the masked command when the token cannot be made', async () => {
    tagAc(AC(15));
    api.setup.mockRejectedValue(new Error('404'));
    const user = setupUser();
    renderPage();
    await user.click(copyCommand());
    expect(await screen.findByRole('alert')).toHaveTextContent("We couldn't make your command. Try again.");
    expect(commandText()).toHaveAttribute('data-state', 'masked');
    expect(writeText).not.toHaveBeenCalled();
    expect(copyCommand()).toBeEnabled();
  });
});

describe('other agents', () => {
  it('keep their own install step, each followed by the setup line and never a token', async () => {
    tagAc(AC(15));
    const user = setupUser();
    renderPage();
    const other = screen.getByTestId('home-other-agents');
    await user.click(within(other).getByText('Using Cursor, VS Code, Codex or the Claude app?'));
    const agent = within(other).getByLabelText('Your coding agent');
    expect([...(agent as HTMLSelectElement).options].map((option) => option.value)).toEqual([
      'claude-app',
      'cursor',
      'vscode',
      'codex',
      'other',
    ]);
    for (const id of ['cursor', 'vscode', 'codex', 'other']) {
      await user.selectOptions(agent, id);
      expect(within(other).getByTestId('home-then-say')).toHaveTextContent(`Then say: ${setupLine()}`);
      expect(other.textContent).not.toMatch(/mxt_|Bearer|Authorization/);
    }
    expect(track).toHaveBeenCalledWith('connect.client_selected', { client: 'cursor', surface: 'home' });
    expect(api.setup).not.toHaveBeenCalled();
  });

  it('sends someone whose Claude app cannot reach this server back to the command', async () => {
    tagAc(AC(15));
    const user = setupUser();
    renderPage();
    const other = screen.getByTestId('home-other-agents') as HTMLDetailsElement;
    await user.click(within(other).getByText('Using Cursor, VS Code, Codex or the Claude app?'));
    await user.selectOptions(within(other).getByLabelText('Your coding agent'), 'claude-app');
    await user.click(within(other).getByRole('button', { name: 'Use Claude Code instead' }));
    expect(other.open).toBe(false);
    expect(copyCommand()).toHaveFocus();
  });
});

describe('connection', () => {
  it('waits, then says the agent is setting the person up and shows what to say, without a reload', async () => {
    tagAc(AC(15));
    renderPage();
    const status = screen.getByTestId('home-connection-status');
    await waitFor(() => expect(status).toHaveTextContent('Waiting for your agent to connect'));
    api.connection.mockResolvedValue(true);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(screen.getByTestId('home-connection-status')).toHaveTextContent(
      'Connected. Your agent is setting you up.',
    ));
    expect(screen.getByTestId('home-setup-command')).toContainElement(screen.getByTestId('home-connection-status'));
    expect(phrasesShown()).toEqual([...AGENT_PHRASES]);
  });
});

describe('what to say to the agent', () => {
  it('renders exactly the shared phrases, in order, each copied by its own labelled button', async () => {
    tagAc(AC(5));
    tagAc(AC(14));
    tagAc(AC(15));
    const user = setupUser();
    await renderConnected();
    expect(screen.getByRole('heading', { name: 'What to say to your agent' })).toBeInTheDocument();
    expect(phrasesShown()).toEqual([...AGENT_PHRASES]);
    for (const [index, phrase] of AGENT_PHRASES.entries()) {
      const button = screen.getByRole('button', { name: `Copy "${phrase}"` });
      expect(button).toHaveClass('h-11', 'w-11');
      await user.click(button);
      await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(phrase));
      expect(track).toHaveBeenLastCalledWith('getting_started.phrase_copied', { index });
    }
    // The phrase text is never sent with the event.
    expect(JSON.stringify(track.mock.calls)).not.toContain('Carry on');
  });

  it('copies a phrase from the keyboard', async () => {
    tagAc(AC(15));
    const user = setupUser();
    await renderConnected();
    screen.getByRole('button', { name: `Copy "${AGENT_PHRASES[3]}"` }).focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(AGENT_PHRASES[3]));
    expect(track).toHaveBeenCalledWith('getting_started.phrase_copied', { index: 3 });
  });
});

describe('the first result', () => {
  it('links to the Spec and names it in What to say next', async () => {
    tagAc(AC(15));
    tagAc(AC(5));
    tagAc(AC(14));
    features.state = { features: {}, firstAgentResultAt: NOW, firstAgentResult: { docType: 'spec', handle: 'spec-7' } };
    renderPage();
    expect(screen.getByText('Your first result is ready')).toBeInTheDocument();
    expect(screen.getByTestId('home-first-result')).toHaveAttribute('href', '/acme/team/specs/spec-7');
    expect(screen.getByRole('heading', { name: 'What to say next' })).toBeInTheDocument();
    expect(phrasesShown()).toEqual(agentPhrasesFor('spec-7'));
    expect(screen.queryByTestId('home-setup-command')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hide Getting Started' })).toBeInTheDocument();
    expect(api.connection).not.toHaveBeenCalled();
  });

  it('keeps the placeholder Spec in the phrases when the result is not a Spec', () => {
    tagAc(AC(14));
    features.state = { features: {}, firstAgentResultAt: NOW, firstAgentResult: { docType: 'standard', handle: 'std-2' } };
    renderPage();
    expect(phrasesShown()).toEqual([...AGENT_PHRASES]);
  });
});

describe('invited', () => {
  it('has the same command and phrases, a line naming the team Memex, and no setup email', async () => {
    tagAc(AC(15));
    auth.experience = 'invited';
    renderPage('invited');
    await connectionRead();
    expect(screen.queryByTestId('home-phrases')).not.toBeInTheDocument();
    expect(screen.getByTestId('home-team-memex')).toHaveTextContent("You're joining your org's Memex, acme/team.");
    expect(commandText()).toHaveAttribute('data-state', 'masked');
    expect(screen.queryByRole('button', { name: 'Email me these steps' })).not.toBeInTheDocument();
    cleanupPage();
    await renderConnected('invited');
    expect(phrasesShown()).toEqual([...AGENT_PHRASES]);
  });
});
