// spec-695: Getting Started is two numbered steps, each with one thing to copy or click, both
// rendered by the shared install picker with Claude Code chosen first. Step 1 adds Memex to the
// agent (for Claude Code, the masked add command, through the shared SetupCommand); step 2
// starts the agent on the setup line, and holds the connection status and what the agent does
// next. No phrases, no example exchange and nothing to type. Mounts the page (std-45) with the
// server calls mocked. The copy behaviour carries over from spec-693 (ac-15).
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { setupLine, type MemexFeatureState } from '@memex/shared';
import { maskedSetupCommand, mcpUrl } from '../utils/mcpUrl';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-695/acs/ac-${n}`;
const AC693 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-693/acs/ac-${n}`;
const NOW = '2026-12-15T00:00:00.000Z';
const TOKEN = 'mxt_realSetupToken123';
// Step 1 is only the add: no remove prefix, no `&& claude`, one line for every shell.
const REAL = `claude mcp add --scope user --transport http memex ${mcpUrl} --header "Authorization: Bearer ${TOKEN}"`;
const START = `claude "${setupLine()}"`;

const { features, api, track, auth } = vi.hoisted(() => ({
  features: { state: { features: {} } as MemexFeatureState },
  api: { connection: vi.fn(), email: vi.fn(), setup: vi.fn(), hide: vi.fn() },
  auth: { experience: 'new' as string, specOffer: true as boolean | undefined, updateSession: vi.fn() },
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
    session: { user: { experience: auth.experience }, memberships: [], specOffer: auth.specOffer },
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
const stepOne = () => within(screen.getByTestId('home-step-1'));
const stepTwo = () => within(screen.getByTestId('home-step-2'));
const agentRadio = (name: string) =>
  within(screen.getByRole('group', { name: 'Your coding agent' })).getByRole('radio', { name });
type User = ReturnType<typeof userEvent.setup>;
const chooseAgent = (user: User, name: string) => user.click(agentRadio(name));
const connectionRead = () => waitFor(() => expect(api.connection).toHaveBeenCalled());

beforeEach(() => {
  vi.clearAllMocks();
  features.state = { features: {} };
  auth.experience = 'new';
  auth.specOffer = true;
  api.connection.mockResolvedValue(false);
  api.email.mockResolvedValue('sent');
  api.setup.mockResolvedValue({ token: TOKEN, command: REAL, expiresAt: NOW });
  api.hide.mockResolvedValue({ gettingStarted: 'hidden' });
  writeText.mockResolvedValue(undefined);
});

describe('ac-5: two steps, one thing to copy in each and nothing to type', () => {
  it('shows exactly the two steps, in order: add Memex, then start the agent', async () => {
    tagAc(AC(5));
    renderPage();
    const steps = screen.getAllByTestId(/^home-step-/);
    expect(steps.map((step) => step.dataset.testid)).toEqual(['home-step-1', 'home-step-2']);
    expect(within(steps[0]!).getByRole('heading', { level: 2 })).toHaveAccessibleName(
      /^Step 1:\s*Add Memex to Claude Code$/,
    );
    expect(within(steps[1]!).getByRole('heading', { level: 2 })).toHaveAccessibleName(
      /^Step 2:\s*Start Claude Code with Memex$/,
    );
    expect(screen.getByTestId('home-intro')).toHaveTextContent(
      'Memex works through your coding agent. Two steps: add Memex to your agent, then start it.',
    );
    await connectionRead();
  });

  it('has no phrases, no text box, no link-a-repo step, and one copy in each step', async () => {
    tagAc(AC(5));
    tagAc(AC(7));
    renderPage();
    await connectionRead();
    const page = screen.getByTestId('first-run-home');
    expect(screen.queryByTestId('home-phrases')).not.toBeInTheDocument();
    expect(screen.queryByTestId('home-phrase')).not.toBeInTheDocument();
    expect(screen.queryByTestId('home-then-say')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(page.textContent).not.toMatch(/\blink (this|your|a) (repo|repository|project)\b/i);
    expect(page.textContent).not.toMatch(/\brepo(sitory)?\b/i);
    expect(page.textContent).not.toMatch(/CLAUDE\.md|AGENTS\.md/);
    // Step 1's copy is the install command; step 2's is the start line. Nothing else copies.
    const copyButtons = screen.getAllByRole('button', { name: /copy/i });
    expect(copyButtons).toHaveLength(2);
    expect(screen.getByTestId('home-step-1')).toContainElement(copyButtons[0]!);
    expect(copyButtons[0]).toHaveTextContent('Copy command');
    expect(screen.getByTestId('home-step-2')).toContainElement(copyButtons[1]!);
    expect(copyButtons[1]).toHaveAccessibleName('Copy the Claude Code start command');
    expect(track.mock.calls.map(([name]) => name)).not.toContain('getting_started.phrase_copied');
  });

  it('step 2 copies the start line and says what the agent does next, with no example exchange', async () => {
    tagAc(AC(5));
    const user = setupUser();
    renderPage();
    await connectionRead();
    expect(stepTwo().getByTestId('home-start-line')).toHaveTextContent(START);
    const outcome = stepTwo().getByTestId('home-start-outcome');
    expect(outcome).toHaveTextContent(/confirms it's connected and which Memex it's using/);
    expect(outcome).toHaveTextContent(/offers to plan that with you as your first Spec, before any code changes/);
    expect(screen.queryByTestId('home-example')).not.toBeInTheDocument();
    await user.click(stepTwo().getByRole('button', { name: 'Copy the Claude Code start command' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(START));
    expect(api.setup).not.toHaveBeenCalled();
    expect(track).toHaveBeenCalledWith('connect.install_action', {
      client: 'claude-code',
      action: 'copy_command',
      surface: 'home',
    });
  });

  it('shows the same two steps and start line to a person who switched the offer off', async () => {
    tagAc(AC(5));
    tagAc(AC(13));
    auth.specOffer = false;
    renderPage();
    await connectionRead();
    expect(screen.getAllByTestId(/^home-step-/)).toHaveLength(2);
    expect(stepTwo().getByTestId('home-start-line')).toHaveTextContent(START);
    expect(stepTwo().getByTestId('home-start-outcome')).toBeInTheDocument();
    expect(screen.queryByTestId('home-example')).not.toBeInTheDocument();
  });
});

describe('step 1: the install picker, Claude Code first', () => {
  it('starts on Claude Code, showing its whole command with the token masked, and mints nothing on load', async () => {
    tagAc(AC(11));
    tagAc(AC693(15));
    renderPage();
    expect(agentRadio('Claude Code')).toBeChecked();
    expect(stepOne().getByRole('heading', { level: 2 })).toHaveAccessibleName(/^Step 1:\s*Add Memex to Claude Code$/);
    expect(commandText()).toHaveAttribute('data-state', 'masked');
    expect(commandText().textContent).toBe(maskedSetupCommand(mcpUrl));
    expect(commandText().textContent).toBe(
      `claude mcp add --scope user --transport http memex ${mcpUrl} --header "Authorization: Bearer mxt_••••••••"`,
    );
    expect(commandText().textContent).not.toMatch(/claude plugin|claude mcp remove|&&|;/);
    expect(copyCommand()).toBeEnabled();
    await connectionRead();
    expect(api.setup).not.toHaveBeenCalled();
    expect(track).toHaveBeenCalledWith('home.viewed');
  });

  // Picker order and each agent's start line. Not tagged to ac-4: that AC is a person following
  // each route on a real machine, which no unit test can prove.
  it('offers the agents most used first, and every other agent starts on the setup line, never a token', async () => {
    tagAc(AC(5));
    const user = setupUser();
    renderPage();
    const radios = within(screen.getByRole('group', { name: 'Your coding agent' })).getAllByRole('radio');
    expect(radios.map((radio) => (radio as HTMLInputElement).value)).toEqual([
      'claude-code',
      'codex',
      'vscode',
      'cursor',
      'claude-app',
      'other',
    ]);
    expect(radios.map((radio) => radio.closest('label')?.textContent)).toEqual([
      'Claude Code',
      'Codex',
      'GitHub Copilot (VS Code)',
      'Cursor',
      'Claude app',
      'Other',
    ]);
    const starts: [string, string, string][] = [
      ['Codex', `codex "${setupLine()}"`, 'Copy the Codex start command'],
      ['GitHub Copilot (VS Code)', setupLine(), 'Copy what to send GitHub Copilot (VS Code)'],
      ['Cursor', setupLine(), 'Copy what to send Cursor'],
      ['Other', setupLine(), 'Copy what to send Other'],
    ];
    for (const [name, line, copy] of starts) {
      await chooseAgent(user, name);
      expect(agentRadio(name)).toBeChecked();
      expect(stepTwo().getByTestId('home-start-line')).toHaveTextContent(line);
      expect(stepTwo().getByRole('button', { name: copy })).toBeInTheDocument();
      expect(screen.queryByTestId('home-then-say')).not.toBeInTheDocument();
      expect(screen.getByTestId('home-step-1').textContent).not.toMatch(/mxt_|Bearer|Authorization/);
      expect(screen.getByTestId('home-step-2').textContent).not.toMatch(/mxt_|Bearer|Authorization/);
    }
    // Codex is only added in step 1 (Windows PowerShell 5.1 cannot run `a && b`); step 2 starts it.
    await chooseAgent(user, 'Codex');
    expect(screen.getByTestId('home-install-block').textContent).not.toMatch(/&&/);
    expect(track).toHaveBeenCalledWith('connect.client_selected', { client: 'cursor', surface: 'home' });
    expect(api.setup).not.toHaveBeenCalled();
  });
});

describe('copying the Claude Code command', () => {
  it('mints on Copy, copies the real command, says Copied, records the install action and keeps the token off screen', async () => {
    tagAc(AC(11));
    tagAc(AC693(15));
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

  it('has one line for every shell, with help for an older entry and Windows folded away under step 1', async () => {
    tagAc(AC(11));
    const user = setupUser();
    renderPage();
    expect(screen.queryByRole('button', { name: 'Windows' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'macOS/Linux' })).not.toBeInTheDocument();
    const help = stepOne().getByTestId('home-install-help');
    expect(help).not.toHaveAttribute('open');
    expect(help).toHaveTextContent('Added Memex to Claude Code before, or using Windows?');
    expect(help).toHaveTextContent('claude mcp remove --scope local memex');
    expect(help).toHaveTextContent('claude mcp remove --scope user memex');
    expect(help).toHaveTextContent(/paste the same line into Command Prompt/);
    await user.click(copyCommand());
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(REAL));
    expect(api.setup).toHaveBeenCalledTimes(1);

    // Codex gets the Windows note only: it has no older entry to clear.
    await chooseAgent(user, 'Codex');
    const codexHelp = stepOne().getByTestId('home-install-help');
    expect(codexHelp).toHaveTextContent('Using Windows?');
    expect(codexHelp).toHaveTextContent(/Command Prompt/);
    expect(codexHelp.textContent).not.toMatch(/claude mcp remove/);
  });

  it('asks the server again on every copy, so an unused token is replaced', async () => {
    tagAc(AC693(15));
    const second = REAL.replace(TOKEN, 'mxt_second');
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
    tagAc(AC(11));
    tagAc(AC693(15));
    writeText.mockRejectedValue(new Error('denied'));
    const user = setupUser();
    renderPage();
    await user.click(copyCommand());
    expect(await screen.findByRole('button', { name: /Select and copy/ })).toBeInTheDocument();
    expect(commandText()).toHaveTextContent(REAL);
    expect(window.getSelection()?.toString()).toBe(REAL);
  });

  it('says so and keeps the masked command when the token cannot be made', async () => {
    tagAc(AC693(15));
    api.setup.mockRejectedValue(new Error('404'));
    const user = setupUser();
    renderPage();
    await user.click(copyCommand());
    expect(await screen.findByRole('alert')).toHaveTextContent("We couldn't make your command.");
    expect(commandText()).toHaveAttribute('data-state', 'masked');
    expect(writeText).not.toHaveBeenCalled();
    expect(copyCommand()).toBeEnabled();
  });
});

describe('connection and the first result', () => {
  it('shows the connection under step 2 as it arrives, without a reload', async () => {
    tagAc(AC(5));
    renderPage();
    const status = () => screen.getByTestId('home-connection-status');
    await waitFor(() => expect(status()).toHaveTextContent('Waiting for your agent to connect'));
    api.connection.mockResolvedValue(true);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(status()).toHaveTextContent('Connected. Your agent is setting you up.'));
    // A terminal agent first reaches Memex when it starts, so the status sits under step 2.
    expect(screen.getByTestId('home-step-2')).toContainElement(status());
    expect(screen.getByTestId('home-step-1')).not.toContainElement(status());
  });

  it('links to the first Spec and says to ask the same way next time, with no steps or phrases', () => {
    tagAc(AC(5));
    features.state = { features: {}, firstAgentResultAt: NOW, firstAgentResult: { docType: 'spec', handle: 'spec-7' } };
    renderPage();
    expect(screen.getByText('Your first result is ready')).toBeInTheDocument();
    expect(screen.getByTestId('home-first-result')).toHaveAttribute('href', '/acme/team/specs/spec-7');
    expect(screen.getByTestId('home-what-next')).toHaveTextContent('ask your agent for it in the same way');
    expect(screen.queryByTestId(/^home-step-/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('home-phrases')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hide Getting Started' })).toBeInTheDocument();
    expect(api.connection).not.toHaveBeenCalled();
  });
});

describe('invited', () => {
  it('gets the same two steps, a line naming the team Memex, and no setup email', async () => {
    tagAc(AC(5));
    auth.experience = 'invited';
    renderPage('invited');
    await connectionRead();
    expect(screen.getAllByTestId(/^home-step-/)).toHaveLength(2);
    expect(screen.getByTestId('home-team-memex')).toHaveTextContent("You're joining your org's Memex, acme/team.");
    expect(commandText()).toHaveAttribute('data-state', 'masked');
    expect(screen.getByTestId('home-start-outcome')).toHaveTextContent(/names your team's Memex/);
    expect(screen.queryByRole('button', { name: 'Email me these steps' })).not.toBeInTheDocument();
  });
});
