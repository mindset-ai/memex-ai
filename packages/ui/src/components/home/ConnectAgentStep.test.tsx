// spec-305 — the connect-agent step (OS + tool tailored MCP setup + live green-tick).
// ac-3  — the first real task is connecting the agent; the card lights up automatically
//         the moment the connection is detected, no manual confirmation.
// ac-12 — the live tick is driven by the mcp.connected journeyMilestone; the card reuses the
//         existing install instructions (no bespoke per-tool page to maintain).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';

const fetchJourneyStateApi = vi.hoisted(() => vi.fn());
vi.mock('../../api/journey', () => ({ fetchJourneyStateApi }));
const fetchSetupCommand = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ token: 'mxt_t', command: 'unix-command', windowsCommand: 'windows-command', expiresAt: '' }),
);
vi.mock('../../api/firstRunHome', () => ({ fetchSetupCommand }));

import { ConnectAgentStep } from './ConnectAgentStep';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-305/acs/ac-${n}`;
// spec-642 dec-2: the step renders the shared install picker, MCP only.
const AC642 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-642/acs/ac-${n}`;

beforeEach(() => {
  fetchJourneyStateApi.mockReset();
  fetchJourneyStateApi.mockResolvedValue({ journeyMilestones: { mcpConnected: false } });
});

describe('ConnectAgentStep', () => {
  it('renders the shared agent picker, defaulting to the Claude Code MCP command', () => {
    tagAc(AC(3));
    tagAc(AC(12));
    tagAc(AC642(1));
    render(<ConnectAgentStep preview />);
    expect(screen.getByTestId('journey-step-connect-agent')).toBeInTheDocument();
    expect(screen.getByTestId('agent-install-picker')).toBeInTheDocument();
    expect(screen.getByLabelText('Your coding agent')).toHaveValue('claude-code');
    // spec-695 dec-3: Claude Code's step is the one-paste setup command, token masked until Copy.
    expect(screen.getByTestId('home-setup-command-text').textContent).toMatch(
      /^claude mcp remove --scope local memex; claude mcp remove --scope user memex; claude mcp add --scope user --transport http memex \S+\/mcp --header "Authorization: Bearer mxt_•+" && claude "Set me up in Memex"$/,
    );
  });

  it('shows no npx installer, plugin or genesis prompt for any agent', () => {
    tagAc(AC642(3));
    render(<ConnectAgentStep preview />);
    const select = screen.getByLabelText('Your coding agent');
    for (const id of ['claude-code', 'claude-app', 'cursor', 'vscode', 'codex', 'other']) {
      fireEvent.change(select, { target: { value: id } });
      const text = screen.getByTestId('journey-step-connect-agent').textContent ?? '';
      expect(text).not.toContain('memex-ai install');
      expect(text).not.toContain('claude plugin');
      expect(text).not.toContain('CLAUDE.md');
    }
  });

  it('records copy_install when an install action is used', async () => {
    tagAc(AC642(5));
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
    const onCtaClick = vi.fn();
    render(<ConnectAgentStep preview onCtaClick={onCtaClick} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy command' }));
    await waitFor(() => expect(onCtaClick).toHaveBeenCalledWith('copy_install'));
  });

  it('flips to the Memex-native reward state + latches when mcp.connected is detected', async () => {
    tagAc(AC(3));
    fetchJourneyStateApi.mockResolvedValue({ journeyMilestones: { mcpConnected: true } });
    const onConnected = vi.fn();
    render(<ConnectAgentStep onConnected={onConnected} />);
    expect(await screen.findByTestId('connect-reward')).toBeInTheDocument();
    expect(screen.getByTestId('connect-reward-prompt').textContent).toMatch(/get_information/);
    await waitFor(() => expect(onConnected).toHaveBeenCalled());
  });

  it('auto-dismisses (advances) on the first tool call', async () => {
    tagAc(AC(3));
    fetchJourneyStateApi.mockResolvedValue({ journeyMilestones: { mcpConnected: true, mcpToolCalled: true } });
    const onComplete = vi.fn();
    render(<ConnectAgentStep onComplete={onComplete} />);
    await waitFor(() => expect(onComplete).toHaveBeenCalled(), { timeout: 2500 });
  });

  it('Next advances manually from the reward state', async () => {
    fetchJourneyStateApi.mockResolvedValue({ journeyMilestones: { mcpConnected: true } });
    const onComplete = vi.fn();
    render(<ConnectAgentStep onComplete={onComplete} />);
    fireEvent.click(await screen.findByTestId('connect-next'));
    expect(onComplete).toHaveBeenCalled();
  });

  it('in operator preview it is render-only: no polling, no advance', () => {
    render(<ConnectAgentStep preview />);
    expect(screen.getByTestId('connect-waiting')).toBeInTheDocument();
    expect(fetchJourneyStateApi).not.toHaveBeenCalled();
  });
});
