// spec-695: Getting Started is two steps. Connect your coding agent (the shared install picker,
// Claude Code first, its one-paste command inside), then ask it for the next thing you were
// going to build. No phrases to copy and nothing to type. Mounts the page (std-45) with the
// server calls mocked. The copy behaviour carries over from spec-693 (ac-15), now through the
// shared SetupCommand.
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
const REAL = `claude mcp remove --scope local memex; claude mcp remove --scope user memex; claude mcp add --scope user --transport http memex ${mcpUrl} --header "Authorization: Bearer ${TOKEN}" && claude "Set me up in Memex"`;
const REAL_WINDOWS = `powershell -NoProfile -Command "claude mcp add --scope user … ${TOKEN} …"`;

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
const connectionRead = () => waitFor(() => expect(api.connection).toHaveBeenCalled());

beforeEach(() => {
  vi.clearAllMocks();
  features.state = { features: {} };
  auth.experience = 'new';
  auth.specOffer = true;
  api.connection.mockResolvedValue(false);
  api.email.mockResolvedValue('sent');
  api.setup.mockResolvedValue({ token: TOKEN, command: REAL, windowsCommand: REAL_WINDOWS, expiresAt: NOW });
  api.hide.mockResolvedValue({ gettingStarted: 'hidden' });
  writeText.mockResolvedValue(undefined);
});

describe('ac-5: two steps, nothing to copy but the install and nothing to type', () => {
  it('shows exactly the two steps, in order', async () => {
    tagAc(AC(5));
    renderPage();
    const steps = screen.getAllByTestId(/^home-step-/);
    expect(steps.map((step) => step.dataset.testid)).toEqual(['home-step-1', 'home-step-2']);
    expect(within(steps[0]!).getByRole('heading', { level: 2 })).toHaveTextContent('Connect your coding agent');
    expect(within(steps[1]!).getByRole('heading', { level: 2 })).toHaveTextContent(
      'Ask it for the next thing you were going to build',
    );
    await connectionRead();
  });

  it('has no phrases, no text box, no link-a-repo step, and only the install is copyable', async () => {
    tagAc(AC(5));
    tagAc(AC(7));
    renderPage();
    await connectionRead();
    const page = screen.getByTestId('first-run-home');
    expect(screen.queryByTestId('home-phrases')).not.toBeInTheDocument();
    expect(screen.queryByTestId('home-phrase')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(page.textContent).not.toMatch(/\blink (this|your|a) (repo|repository|project)\b/i);
    expect(page.textContent).not.toMatch(/\brepo(sitory)?\b/i);
    expect(page.textContent).not.toMatch(/CLAUDE\.md|AGENTS\.md/);
    // The one copy button on the page is step 1's install command.
    const copyButtons = screen.getAllByRole('button', { name: /copy/i });
    expect(copyButtons).toHaveLength(1);
    expect(screen.getByTestId('home-step-1')).toContainElement(copyButtons[0]!);
    expect(within(screen.getByTestId('home-step-2')).queryByRole('button')).not.toBeInTheDocument();
    expect(track.mock.calls.map(([name]) => name)).not.toContain('getting_started.phrase_copied');
  });

  it('step 2 explains the offer and shows an example exchange to read, not to copy', async () => {
    tagAc(AC(5));
    renderPage();
    await connectionRead();
    const step = within(screen.getByTestId('home-step-2'));
    expect(step.getByText(/checks Memex first/)).toBeInTheDocument();
    expect(step.getByText(/doesn't ask about small fixes/)).toBeInTheDocument();
    const example = step.getByTestId('home-example');
    expect(within(example).getByText('Let customers download their invoices.')).toBeInTheDocument();
    expect(within(example).queryByRole('button')).not.toBeInTheDocument();
  });

  it('says the offer is off, and shows no example, for a person who switched it off', async () => {
    tagAc(AC(5));
    tagAc(AC(13));
    auth.specOffer = false;
    renderPage();
    await connectionRead();
    const step = within(screen.getByTestId('home-step-2'));
    expect(step.getByText(/You've turned off your agent's own offer/)).toBeInTheDocument();
    expect(step.queryByTestId('home-example')).not.toBeInTheDocument();
  });
});

describe('step 1: the install picker, Claude Code first', () => {
  it('starts on Claude Code, showing its whole command with the token masked, and mints nothing on load', async () => {
    tagAc(AC(11));
    tagAc(AC693(15));
    renderPage();
    expect(stepOne().getByLabelText('Your coding agent')).toHaveValue('claude-code');
    expect(commandText()).toHaveAttribute('data-state', 'masked');
    expect(commandText().textContent).toBe(maskedSetupCommand(mcpUrl, 'unix'));
    expect(commandText().textContent).not.toMatch(/claude plugin/);
    expect(copyCommand()).toBeEnabled();
    await connectionRead();
    expect(api.setup).not.toHaveBeenCalled();
    expect(track).toHaveBeenCalledWith('home.viewed');
  });

  // Picker order and the "Then say" line. Not tagged to ac-4: that AC is a person following each
  // route on a real machine, which no unit test can prove.
  it('offers the agents most used first, and every other agent says the setup line, never a token', async () => {
    tagAc(AC(5));
    const user = setupUser();
    renderPage();
    const agent = stepOne().getByLabelText('Your coding agent') as HTMLSelectElement;
    expect([...agent.options].map((option) => option.value)).toEqual([
      'claude-code',
      'codex',
      'vscode',
      'cursor',
      'claude-app',
      'other',
    ]);
    expect(screen.queryByTestId('home-then-say')).not.toBeInTheDocument();
    for (const id of ['vscode', 'cursor', 'other']) {
      await user.selectOptions(agent, id);
      expect(screen.getByTestId('home-then-say')).toHaveTextContent(`Then say to your agent: ${setupLine()}`);
      expect(screen.getByTestId('home-step-1').textContent).not.toMatch(/mxt_|Bearer|Authorization/);
    }
    // Codex's command starts Codex on the setup line itself.
    await user.selectOptions(agent, 'codex');
    expect(screen.queryByTestId('home-then-say')).not.toBeInTheDocument();
    expect(screen.getByTestId('home-install-block')).toHaveTextContent(`codex "${setupLine()}"`);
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

  it('copies the Windows form after choosing Windows', async () => {
    tagAc(AC(11));
    const user = setupUser();
    renderPage();
    await user.click(screen.getByRole('button', { name: 'Windows' }));
    expect(screen.getByRole('button', { name: 'Windows' })).toHaveAttribute('aria-pressed', 'true');
    expect(commandText().textContent).toBe(maskedSetupCommand(mcpUrl, 'windows'));
    await user.click(copyCommand());
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(REAL_WINDOWS));
    expect(api.setup).toHaveBeenCalledTimes(1);
  });

  it('asks the server again on every copy, so an unused token is replaced', async () => {
    tagAc(AC693(15));
    const second = REAL.replace(TOKEN, 'mxt_second');
    api.setup
      .mockResolvedValueOnce({ token: TOKEN, command: REAL, windowsCommand: REAL_WINDOWS, expiresAt: NOW })
      .mockResolvedValueOnce({ token: 'mxt_second', command: second, windowsCommand: REAL_WINDOWS, expiresAt: NOW });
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
  it('shows the connection under step 1 as it arrives, without a reload, and keeps step 2', async () => {
    tagAc(AC(5));
    renderPage();
    const status = () => screen.getByTestId('home-connection-status');
    await waitFor(() => expect(status()).toHaveTextContent('Waiting for your agent to connect'));
    api.connection.mockResolvedValue(true);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(status()).toHaveTextContent('Connected'));
    expect(screen.getByTestId('home-step-1')).toContainElement(status());
    expect(screen.getByTestId('home-step-2')).toBeInTheDocument();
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
    expect(screen.queryByRole('button', { name: 'Email me these steps' })).not.toBeInTheDocument();
  });
});
