// spec-634: Home's prompts name the Memex, and each agent's install step is complete:
// an ordered instruction, one primary action, and a fallback that works when it does not.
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
  api: { connection: vi.fn(), email: vi.fn(), spec: vi.fn() },
  track: vi.fn(),
}));

vi.mock('../api/firstRunHome', () => ({
  fetchAgentConnection: api.connection,
  emailSetupSteps: api.email,
  fetchNewestOpenSpec: api.spec,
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
// spec-634 issue-11: the steps are 1 goal, 2 connect, 3 prompt, and one is open at a time.
type User = ReturnType<typeof userEvent.setup>;
const step = (n: number) => within(screen.getByTestId(`home-step-${n}`));
const connectStep = () => step(2);
const prompt = () => screen.getByTestId('home-prompt').textContent ?? '';
/** Choose a listed goal, reopening step 1 first when it has folded. */
async function chooseGoal(user: User, name: RegExp) {
  if (screen.getByTestId('home-step-1').dataset.state !== 'open') {
    await user.click(step(1).getByRole('button', { name: 'Change your goal' }));
  }
  await user.click(step(1).getByRole('button', { name }));
  await user.click(step(1).getByRole('button', { name: 'Continue' }));
}
/** Choose a goal and open the prompt step by hand, as someone whose agent is slow to show. */
async function choosePrompt(user: User, name: RegExp) {
  await chooseGoal(user, name);
  await user.click(await step(2).findByRole('button', { name: "I've connected, show the prompt" }));
}
const chooseAgent = async (user: User, id: string) => {
  await chooseGoal(user, /Plan a new feature/);
  await user.selectOptions(await connectStep().findByLabelText('Your coding agent'), id);
};

beforeEach(() => {
  vi.clearAllMocks();
  tenant.namespace = 'acme';
  tenant.memex = 'team';
  env.mcp = 'http://localhost:8080/mcp';
  env.base = 'http://localhost:8080';
  api.connection.mockResolvedValue(false);
  api.email.mockResolvedValue('sent');
  api.spec.mockResolvedValue(null);
  writeText.mockResolvedValue(undefined);
});

describe('issue-2: the prompt names this Memex', () => {
  it('every goal names the Memex and its address here, and the copy matches', async () => {
    tagAc(AC(5));
    const user = setupUser();
    renderHome();
    const url = `${window.location.origin}/acme/team`;
    for (const name of [/Plan a new feature/, /Run a drift report/, /Teach me about Memex/, /Build a Spec/]) {
      await choosePrompt(user, name);
      expect(prompt()).toContain(`my Memex \`acme/team\` (${url})`);
    }
    await user.click(screen.getByRole('button', { name: 'Copy the prompt' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining('`acme/team`')));
  });

  it('follows a rename of the org or the Memex', async () => {
    tagAc(AC(5));
    const user = setupUser();
    const { rerender } = renderHome();
    await choosePrompt(user, /Plan a new feature/);
    expect(prompt()).toContain('`acme/team`');

    tenant.namespace = 'harbour';
    tenant.memex = 'core';
    window.history.pushState({}, '', '/harbour/core/home');
    rerender(home());
    expect(prompt()).toContain(`my Memex \`harbour/core\` (${window.location.origin}/harbour/core)`);
    expect(prompt()).not.toContain('acme/team');
  });

  it('keeps Something else delimited, and its words out of analytics', async () => {
    tagAc(AC(5));
    const typed = 'migrate the private harbour billing';
    const user = setupUser();
    renderHome();
    await user.type(step(1).getByLabelText('Or describe something else'), typed);
    await user.click(step(1).getByRole('button', { name: 'Use this' }));
    await user.click(await step(2).findByRole('button', { name: "I've connected, show the prompt" }));
    expect(prompt()).toContain(`<goal>\n${typed}\n</goal>`);
    expect(prompt()).toContain('my Memex `acme/team`');
    await user.click(screen.getByRole('button', { name: 'Copy the prompt' }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(JSON.stringify(track.mock.calls)).not.toContain('harbour');
  });
});

describe('issue-3: VS Code and Cursor', () => {
  it('VS Code: ordered instruction, Agent mode, one primary link and a copyable mcp.json fallback', async () => {
    tagAc(AC(6));
    const user = setupUser();
    renderHome();
    await chooseAgent(user, 'vscode');
    expect(
      connectStep().getByText(
        'Click Add to VS Code. When VS Code asks, click Install, then sign in to Memex in your browser.',
      ),
    ).toBeInTheDocument();
    expect(connectStep().getByText(/Copilot Chat in Agent mode/)).toBeInTheDocument();
    const links = connectStep().getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual(['Add to VS Code']);
    expect(links[0]!.getAttribute('href')).toMatch(/^https:\/\/vscode\.dev\/redirect\?url=vscode%3Amcp%2Finstall/);
    expect(connectStep().queryByText(/Insiders/)).not.toBeInTheDocument();
    expect(connectStep().queryByText('Add Memex to VS Code')).not.toBeInTheDocument();

    const fallback = within(screen.getByTestId('home-install-fallback'));
    expect(fallback.getByText(/\.vscode\/mcp\.json/)).toBeVisible();
    await user.click(fallback.getByRole('button', { name: 'Copy the VS Code configuration' }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(JSON.parse(writeText.mock.calls[0]![0])).toEqual({
      servers: { memex: { type: 'http', url: env.mcp } },
    });
    expect(screen.getByTestId('home-step-1').textContent).not.toMatch(/mxt_|Bearer|Authorization/);
  });

  it('Cursor: the same structure, with a URL-only .cursor/mcp.json fallback', async () => {
    tagAc(AC(9));
    const user = setupUser();
    renderHome();
    await chooseAgent(user, 'cursor');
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
  });
});

describe('issue-4: the Claude app, per environment', () => {
  it('production: the directory, with "Click Connect, then sign in to Memex."', async () => {
    tagAc(AC(7));
    env.mcp = 'https://memex.ai/mcp';
    env.base = 'https://memex.ai';
    const user = setupUser();
    renderHome();
    await chooseAgent(user, 'claude-app');
    expect(connectStep().getByText('Click Connect, then sign in to Memex.')).toBeInTheDocument();
    expect(connectStep().getByRole('link', { name: 'Add to Claude' })).toHaveAttribute(
      'href',
      'https://claude.ai/directory/memex',
    );
  });

  it('another HTTPS environment: ordered custom-connector steps with Memex and the URL to copy', async () => {
    tagAc(AC(7));
    env.mcp = 'https://int.example/mcp';
    env.base = 'https://int.example';
    const user = setupUser();
    renderHome();
    await chooseAgent(user, 'claude-app');
    const steps = within(screen.getByTestId('home-install-steps')).getAllByRole('listitem');
    expect(steps.map((item) => item.textContent)).toEqual([
      "Open Claude's connector settings.",
      'Add a custom connector with the name and URL below.',
      'Click Connect, then sign in to Memex.',
    ]);
    expect(connectStep().queryByRole('link', { name: /Add to Claude/ })).not.toBeInTheDocument();
    expect(connectStep().getByRole('link', { name: 'Open connector settings' })).toHaveAttribute(
      'href',
      expect.stringContaining('claude.ai/customize/connectors'),
    );

    await user.click(connectStep().getByRole('button', { name: 'Copy the connector name' }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith('Memex'));
    await user.click(connectStep().getByRole('button', { name: 'Copy the connector URL' }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith('https://int.example/mcp'));
  });

  it('local or HTTP: says it is not available here and points to Claude Code, with no link', async () => {
    tagAc(AC(7));
    const user = setupUser();
    renderHome();
    await chooseAgent(user, 'claude-app');
    expect(connectStep().getByText(/Claude app can't connect to a Memex running on this computer/)).toBeInTheDocument();
    expect(connectStep().queryAllByRole('link')).toHaveLength(0);
    await user.click(connectStep().getByRole('button', { name: 'Use Claude Code instead' }));
    expect(connectStep().getByLabelText('Your coding agent')).toHaveValue('claude-code');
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
