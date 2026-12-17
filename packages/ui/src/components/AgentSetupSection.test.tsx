import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';

const { track } = vi.hoisted(() => ({ track: vi.fn() }));
vi.mock('../hooks/useTelemetry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../hooks/useTelemetry')>()),
  useTelemetry: () => ({ track, optedOut: false, setOptOut: vi.fn() }),
}));

// spec-695: the section also holds the Spec-offer switch, which reads the session.
vi.mock('./AuthContext', () => ({
  useAuth: () => ({ session: { specOffer: true }, token: 'test-token', updateSession: vi.fn() }),
}));

import { AgentSetupSection } from './AgentSetupSection';
import { agentInstallRoutes, installBase, maskedSetupCommand, mcpUrl } from '../utils/mcpUrl';

const installRoutes = () => agentInstallRoutes(mcpUrl, installBase);

// spec-642: Settings → Integrations shows the shared install picker, MCP only.
const AC642 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-642/acs/ac-${n}`;
// spec-201 ac-15: the connect instructions use the environment-derived MCP URL.
const AC201_URL = 'mindset-prod/memex-building-itself/specs/spec-201/acs/ac-15';
// spec-452 ac-8 (no duplicate "Copy install prompt" CTA) and ac-9 (Claude Code by default,
// `?client=` selects a known client) still hold for the picker.
const S452 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-452/acs/ac-${n}`;

const writeText = vi.fn().mockResolvedValue(undefined);
Object.assign(navigator, { clipboard: { writeText } });

// spec-695: the agent choice is a group of radios (shown as pills), not a <select>.
function agentRadios(): HTMLInputElement[] {
  const group = screen.getByRole('group', { name: 'Your coding agent' });
  return within(group).getAllByRole('radio') as HTMLInputElement[];
}

function chosenAgent(): string | undefined {
  return agentRadios().find((radio) => radio.checked)?.value;
}

function choose(id: string) {
  const radio = agentRadios().find((candidate) => candidate.value === id);
  if (!radio) throw new Error(`no agent radio for ${id}`);
  fireEvent.click(radio);
}

beforeEach(() => {
  track.mockClear();
  writeText.mockClear();
  window.history.replaceState({}, '', '/settings/integrations');
});
afterEach(() => {
  window.history.replaceState({}, '', '/');
});

describe('spec-642: "Set up Memex" renders the shared install picker', () => {
  it('keeps the heading and the #install-memex anchor McpTokensSection links to', () => {
    tagAc(AC642(1));
    render(<AgentSetupSection />);
    expect(screen.getByRole('heading', { name: 'Set up Memex' })).toBeInTheDocument();
    expect(document.getElementById('install-memex')).not.toBeNull();
    // spec-695 dec-3: Claude Code's line carries a sign-in token, so the old "no token to
    // paste" promise is gone.
    expect(document.getElementById('install-memex')!.textContent).not.toMatch(/no token to paste/i);
  });

  it('offers every agent from agentInstallRoutes, defaulting to Claude Code', () => {
    tagAc(AC642(1));
    tagAc(AC642(2));
    tagAc(S452(9));
    render(<AgentSetupSection />);
    expect(screen.getByTestId('agent-install-picker')).toBeInTheDocument();
    const options = agentRadios().map((o) => o.value);
    expect(options).toEqual(installRoutes().map((r) => r.id));
    expect(chosenAgent()).toBe('claude-code');
    // spec-695: Claude Code's step 1 is the add command, token masked, one line for every shell.
    expect(screen.getByTestId('home-setup-command-text').textContent).toBe(maskedSetupCommand(mcpUrl));
  });

  it('switching agents swaps the steps', () => {
    tagAc(AC642(1));
    render(<AgentSetupSection />);
    choose('cursor');
    expect(screen.getByRole('link', { name: 'Add to Cursor' })).toBeInTheDocument();
    expect(screen.getByTestId('home-install-fallback').textContent).toContain('.cursor/mcp.json');
    choose('codex');
    expect(screen.getByTestId('home-install-block').textContent).toBe(
      `codex mcp add memex --url ${mcpUrl}`,
    );
  });

  it('uses the environment-derived MCP URL', () => {
    tagAc(AC201_URL);
    render(<AgentSetupSection />);
    choose('other');
    expect(screen.getByTestId('home-install-block').textContent).toBe(`${installBase}/mcp`);
  });

  it('shows no plugin, genesis prompt or hand-written token config; npx only as the headless line', () => {
    tagAc(AC642(3));
    render(<AgentSetupSection />);
    for (const id of installRoutes().map((r) => r.id)) {
      choose(id);
      const text = document.getElementById('install-memex')!.textContent ?? '';
      expect(text).not.toContain('claude plugin');
      expect(text).not.toContain('CLAUDE.md');
      expect(text).not.toContain('YOUR_TOKEN_HERE');
      expect(text).not.toContain('mcp-remote');
      // The CLI appears once, in the CI / no-browser line, never in the agent steps.
      expect(text.split('memex-ai install').length - 1).toBe(1);
      expect(screen.getByTestId('agent-install-picker').textContent).not.toContain('memex-ai install');
    }
    // spec-452 ac-8: no duplicate "Copy install prompt for Claude Code" button.
    tagAc(S452(8));
    expect(screen.queryByRole('button', { name: /copy install prompt/i })).toBeNull();
    expect(document.getElementById('install-memex')!.textContent).not.toContain('INSTALL_PROMPT');
    const headless = screen.getByTestId('install-headless');
    expect(headless.textContent).toMatch(/On a machine with no browser, run npx -y memex-ai install/);
    expect(headless.querySelector('a')?.getAttribute('href')).toBe('#mcp-tokens');
  });
});

describe('spec-642 dec-3: ?client= deep links', () => {
  const cases: [string, string][] = [
    ['claude-code', 'claude-code'],
    ['claude-app', 'claude-app'],
    ['cursor', 'cursor'],
    ['vscode', 'vscode'],
    ['codex', 'codex'],
    ['other', 'other'],
    ['copilot', 'vscode'],
    ['claude-desktop', 'claude-app'],
    ['claude-web', 'claude-app'],
    ['emacs', 'claude-code'],
  ];
  it.each(cases)('?client=%s opens the picker on %s', (param, expected) => {
    tagAc(AC642(4));
    tagAc(S452(9));
    window.history.replaceState({}, '', `/settings/integrations?client=${param}`);
    render(<AgentSetupSection />);
    expect(chosenAgent()).toBe(expected);
  });

  it('writes the chosen agent back to the URL', () => {
    tagAc(AC642(4));
    render(<AgentSetupSection />);
    choose('vscode');
    expect(new URLSearchParams(window.location.search).get('client')).toBe('vscode');
  });
});

describe('spec-642: telemetry names the settings surface', () => {
  it('records connect.client_selected and connect.install_action with surface "settings"', async () => {
    tagAc(AC642(5));
    render(<AgentSetupSection />);
    choose('codex');
    expect(track).toHaveBeenCalledWith('connect.client_selected', { client: 'codex', surface: 'settings' });
    fireEvent.click(screen.getByRole('button', { name: 'Copy the Codex install command' }));
    await waitFor(() =>
      expect(track).toHaveBeenCalledWith('connect.install_action', {
        client: 'codex',
        action: 'copy_command',
        surface: 'settings',
      }),
    );
    expect(writeText).toHaveBeenCalledWith(`codex mcp add memex --url ${mcpUrl}`);
  });
});

describe('spec-695: Settings offers the Claude Code line and the Spec-offer switch', () => {
  const AC695 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-695/acs/ac-${n}`;

  it('shows the same one-paste Claude Code command as Getting Started, needing no Getting Started', () => {
    tagAc(AC695(12));
    render(<AgentSetupSection />);
    expect(chosenAgent()).toBe('claude-code');
    expect(screen.getByTestId('home-setup-command')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy command' })).toBeInTheDocument();
    expect(screen.getByTestId('home-setup-command-text').getAttribute('data-state')).toBe('masked');
    // The add command neither clears an older entry nor starts Claude Code; those live in the
    // help below it and in step 2.
    const shown = screen.getByTestId('home-setup-command-text').textContent ?? '';
    expect(shown).not.toContain('claude mcp remove');
    expect(shown).not.toContain('&& claude');
    expect(screen.queryByRole('group', { name: 'Your computer' })).toBeNull();
    expect(screen.getByTestId('home-install-help').textContent).toContain('claude mcp remove --scope user memex');
  });

  it('shows step 1 only: Settings adds Memex, it does not start the agent', () => {
    tagAc(AC695(12));
    render(<AgentSetupSection />);
    for (const id of installRoutes().map((r) => r.id)) {
      choose(id);
      expect(screen.getByTestId('home-step-1')).toBeInTheDocument();
      expect(screen.queryByTestId('home-step-2')).toBeNull();
      expect(screen.queryByTestId('home-start-line')).toBeNull();
    }
    choose('claude-code');
    expect(screen.getByRole('heading', { level: 3, name: /^Step 1: ?Add Memex to Claude Code$/ })).toBeInTheDocument();
  });

  it('offers the agents most used first: Claude Code, Codex, Copilot, Cursor, the Claude app, other', () => {
    tagAc(AC695(5)); // order only; ac-4 is a manual run on a real machine
    render(<AgentSetupSection />);
    const labels = [
      'Claude Code',
      'Codex',
      'GitHub Copilot (VS Code)',
      'Cursor',
      'Claude app',
      'Other',
    ];
    // Each radio's accessible name is the agent's label, in this order.
    expect(agentRadios().map((radio) => radio.labels?.[0]?.textContent)).toEqual(labels);
    for (const name of labels) expect(screen.getByRole('radio', { name })).toBeInTheDocument();
  });

  it('holds the Spec-offer switch', () => {
    tagAc(AC695(13));
    render(<AgentSetupSection />);
    expect(screen.getByRole('switch', { name: 'Offer to plan features as Specs' })).toBeInTheDocument();
  });
});
