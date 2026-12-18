// spec-634: each agent's install step is complete: an instruction, one primary action, and a
// fallback that works when it does not. spec-695 makes every agent two numbered steps (step 1
// adds Memex, step 2 starts the agent on the setup line), with the agent chosen from the "Your
// coding agent" radio group and Claude Code chosen first. issue-2's prompt (which named the
// Memex) went with spec-693.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MemexFeatureState } from '@memex/shared';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-634/acs/ac-${n}`;

const { tenant, env, api, track } = vi.hoisted(() => ({
  tenant: { namespace: 'acme', memex: 'team' },
  env: { mcp: 'http://localhost:8080/mcp', base: 'http://localhost:8080' },
  api: { connection: vi.fn(), email: vi.fn(), setup: vi.fn() },
  track: vi.fn(),
}));

vi.mock('../api/firstRunHome', () => ({
  fetchAgentConnection: api.connection,
  emailSetupSteps: api.email,
  fetchSetupCommand: api.setup,
}));
vi.mock('../components/features/MemexFeatures', () => ({
  useMemexFeatures: () => ({
    state: { features: {} } as MemexFeatureState,
    namespace: tenant.namespace,
    memex: tenant.memex,
  }),
}));
vi.mock('../components/AuthContext', () => ({
  useAuth: () => ({ session: { user: { experience: 'new' }, memberships: [] } }),
}));
vi.mock('../components/PageHeader', () => ({ PageHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));
vi.mock('../utils/mcpUrl', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/mcpUrl')>();
  return {
    ...actual,
    get mcpUrl() {
      return env.mcp;
    },
    get installBase() {
      return env.base;
    },
  };
});

import { FirstRunHome } from './FirstRunHome';

const writeText = vi.fn();

function home() {
  return (
    <MemoryRouter>
      <FirstRunHome />
    </MemoryRouter>
  );
}
function renderHome() {
  window.history.pushState({}, '', `/${tenant.namespace}/${tenant.memex}/home`);
  return render(home());
}
function setupUser() {
  const user = userEvent.setup();
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  return user;
}
type User = ReturnType<typeof userEvent.setup>;
const connectStep = () => within(screen.getByTestId('home-step-1'));
const startStep = () => within(screen.getByTestId('home-step-2'));
const chooseAgent = async (user: User, name: string) => {
  await user.click(within(screen.getByRole('group', { name: 'Your coding agent' })).getByRole('radio', { name }));
};

beforeEach(() => {
  vi.clearAllMocks();
  tenant.namespace = 'acme';
  tenant.memex = 'team';
  env.mcp = 'http://localhost:8080/mcp';
  env.base = 'http://localhost:8080';
  api.connection.mockResolvedValue(false);
  api.email.mockResolvedValue('sent');
  writeText.mockResolvedValue(undefined);
});

describe('issue-3: VS Code and Cursor', () => {
  it('VS Code: one instruction and primary link in step 1, a copyable mcp.json fallback, Agent mode in step 2', async () => {
    tagAc(AC(6));
    const user = setupUser();
    renderHome();
    await chooseAgent(user, 'GitHub Copilot (VS Code)');
    expect(
      connectStep().getByRole('heading', { level: 2, name: /^Step 1:\s*Add Memex to VS Code$/ }),
    ).toBeInTheDocument();
    expect(
      connectStep().getByText(
        'Click Add to VS Code. When VS Code asks, click Install, then sign in to Memex in your browser.',
      ),
    ).toBeInTheDocument();
    // Agent mode is where step 2's line is sent, not part of adding Memex.
    expect(connectStep().queryByText(/Agent mode/)).not.toBeInTheDocument();
    expect(startStep().getByRole('heading', { level: 2, name: /^Step 2:\s*Start Copilot with Memex$/ })).toBeInTheDocument();
    expect(
      startStep().getByText("Open Copilot Chat in Agent mode. Paste this into your agent's chat and send it."),
    ).toBeInTheDocument();
    expect(screen.getByTestId('home-start-line')).toHaveTextContent('Set me up in Memex');
    const links = connectStep().getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual(['Add to VS Code']);
    expect(links[0]!.getAttribute('href')).toMatch(/^https:\/\/vscode\.dev\/redirect\?url=vscode%3Amcp%2Finstall/);
    expect(connectStep().queryByText(/Insiders/)).not.toBeInTheDocument();

    const fallback = within(screen.getByTestId('home-install-fallback'));
    expect(fallback.getByText(/\.vscode\/mcp\.json/)).toBeVisible();
    await user.click(fallback.getByRole('button', { name: 'Copy the GitHub Copilot (VS Code) configuration' }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(JSON.parse(writeText.mock.calls[0]![0])).toEqual({
      servers: { memex: { type: 'http', url: env.mcp } },
    });
    expect(screen.getByTestId('home-step-1').textContent).not.toMatch(/mxt_|Bearer|Authorization/);
    expect(screen.getByTestId('home-step-2').textContent).not.toMatch(/mxt_|Bearer|Authorization/);
  });

  it('Cursor: the same structure, with a URL-only .cursor/mcp.json fallback', async () => {
    tagAc(AC(9));
    const user = setupUser();
    renderHome();
    await chooseAgent(user, 'Cursor');
    expect(connectStep().getByRole('heading', { level: 2, name: /^Step 1:\s*Add Memex to Cursor$/ })).toBeInTheDocument();
    expect(
      connectStep().getByText('Click Add to Cursor. When Cursor asks, click Install, then sign in to Memex in your browser.'),
    ).toBeInTheDocument();
    const links = connectStep().getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual(['Add to Cursor']);
    expect(links[0]!.getAttribute('href')).toMatch(/^cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install\?name=memex/);
    const fallback = within(screen.getByTestId('home-install-fallback'));
    expect(fallback.getByText(/\.cursor\/mcp\.json/)).toBeVisible();
    await user.click(fallback.getByRole('button', { name: 'Copy the Cursor configuration' }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(JSON.parse(writeText.mock.calls[0]![0])).toEqual({ mcpServers: { memex: { url: env.mcp } } });
    expect(startStep().getByRole('heading', { level: 2, name: /^Step 2:\s*Start Cursor with Memex$/ })).toBeInTheDocument();
    expect(
      startStep().getByText("Open the Agent chat. Paste this into your agent's chat and send it."),
    ).toBeInTheDocument();
    expect(screen.getByTestId('home-start-line')).toHaveTextContent('Set me up in Memex');
  });
});

describe('issue-4: the Claude app, per environment', () => {
  it('production: the directory, with "Click Add to Claude, then Connect, then sign in to Memex."', async () => {
    tagAc(AC(7));
    env.mcp = 'https://memex.ai/mcp';
    env.base = 'https://memex.ai';
    const user = setupUser();
    renderHome();
    await chooseAgent(user, 'Claude app');
    expect(
      connectStep().getByText('Click Add to Claude, then Connect, then sign in to Memex.'),
    ).toBeInTheDocument();
    expect(connectStep().getByRole('link', { name: 'Add to Claude' })).toHaveAttribute(
      'href',
      'https://claude.ai/directory/memex',
    );
    expect(
      startStep().getByText("Start a new chat. Paste this into your agent's chat and send it."),
    ).toBeInTheDocument();
    expect(screen.getByTestId('home-start-line')).toHaveTextContent('Set me up in Memex');
  });

  it('another HTTPS environment: one custom-connector instruction with Memex and the URL to copy', async () => {
    tagAc(AC(7));
    env.mcp = 'https://int.example/mcp';
    env.base = 'https://int.example';
    const user = setupUser();
    renderHome();
    await chooseAgent(user, 'Claude app');
    expect(
      connectStep().getByText(
        "Open Claude's connector settings and add a custom connector with this name and URL. Click Connect, then sign in to Memex.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('home-install-steps')).not.toBeInTheDocument();
    expect(connectStep().queryByRole('link', { name: /Add to Claude/ })).not.toBeInTheDocument();
    expect(connectStep().getByRole('link', { name: 'Open connector settings' })).toHaveAttribute(
      'href',
      expect.stringContaining('claude.ai/customize/connectors'),
    );

    await user.click(connectStep().getByRole('button', { name: 'Copy the connector name' }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith('Memex'));
    await user.click(connectStep().getByRole('button', { name: 'Copy the connector URL' }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith('https://int.example/mcp'));
    expect(screen.getByTestId('home-start-line')).toHaveTextContent('Set me up in Memex');
  });

  it('local or HTTP: says it is not available here and points to Claude Code, with no link', async () => {
    tagAc(AC(7));
    const user = setupUser();
    renderHome();
    await chooseAgent(user, 'Claude app');
    expect(connectStep().getByText(/Claude app can't connect to a Memex running on this computer/)).toBeInTheDocument();
    expect(connectStep().queryAllByRole('link')).toHaveLength(0);
    // Nothing to start when the agent cannot connect here.
    expect(screen.queryByTestId('home-step-2')).not.toBeInTheDocument();
    await user.click(connectStep().getByRole('button', { name: 'Use Claude Code instead' }));
    expect(screen.getByRole('radio', { name: 'Claude Code' })).toBeChecked();
    expect(screen.getByRole('button', { name: /Copy command/ })).toBeInTheDocument();
  });
});

describe('issue-8: the page is called Getting Started', () => {
  it('titles the page Getting Started, at the same address', async () => {
    tagAc(AC(16));
    renderHome();
    expect(screen.getByRole('heading', { level: 1, name: 'Getting Started' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1, name: 'Home' })).not.toBeInTheDocument();
    expect(window.location.pathname).toBe('/acme/team/home');
    await waitFor(() => expect(api.connection).toHaveBeenCalled());
  });
});
