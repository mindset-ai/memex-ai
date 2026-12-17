// spec-305 / spec-336 — step 1 "Connect to the Memex MCP".
// spec-421: Stage 2 (create the spec) moved to CreateFirstSpecStep (deleted in spec-697
// with the parked Home Canvas). This step completes
// on the MCP-connect journeyMilestone. spec-482 dec-5: that journeyMilestone is now observed MCP TRAFFIC
// (mcpToolCalled — an mcp.tool_called usage_event), not the mcp.connected handshake; the
// mocks below supply mcpToolCalled accordingly. The tests cover the MCP-connect flow only.
// spec-695: the step shows only step 1 of the shared picker (add Memex); the agent radios
// replace the old <select>.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';

const fetchJourneyStateApi = vi.hoisted(() => vi.fn());
vi.mock('../../api/journey', () => ({ fetchJourneyStateApi }));

import { CreateSpecStep } from './CreateSpecStep';
import { setCachedJourneyState, resetCachedJourneyState } from '../../journeys/journeyStateCache';
const AC372 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-372/acs/ac-${n}`;
const AC421 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-421/acs/ac-${n}`;
// spec-642 dec-2: this step renders the shared install picker, MCP only.
const AC642 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-642/acs/ac-${n}`;

function agentGroup() {
  return screen.getByRole('group', { name: 'Your coding agent' });
}

function choose(id: string) {
  const radio = within(agentGroup())
    .getAllByRole('radio')
    .find((candidate) => (candidate as HTMLInputElement).value === id);
  if (!radio) throw new Error(`no agent radio for ${id}`);
  fireEvent.click(radio);
}

beforeEach(() => {
  fetchJourneyStateApi.mockReset();
  fetchJourneyStateApi.mockResolvedValue({ journeyMilestones: { mcpToolCalled: false } });
  resetCachedJourneyState();
});
afterEach(() => {
  vi.useRealTimers();
});

// spec-421 issue-2 — same before-draw fix as CreateFirstSpecStep: a revisiting user who has
// already connected MCP must see the "Connected" card on first paint, not the connect card
// flipping to connected after an after-mount fetch.
describe('CreateSpecStep — assess connected before draw (spec-421 issue-2)', () => {
  it('a revisiting user (mcpToolCalled, cached assessment) sees the Connected card on the FIRST render (ac-21, ac-22)', () => {
    tagAc(AC421(21));
    tagAc(AC421(22));
    setCachedJourneyState({ journeyMilestones: { mcpToolCalled: true } } as never);

    render(<CreateSpecStep onComplete={vi.fn()} />);

    // Synchronous first render — no await: the connected done-badge (rendered only when
    // `connected` is true) is present immediately, never the not-connected→connected flip.
    expect(screen.getByTestId('create-spec-connected')).toBeInTheDocument();
    expect(screen.getByText('Connected to the Memex MCP')).toBeInTheDocument();
  });
});

describe('CreateSpecStep — spec-421: MCP connect only, completes on mcpToolCalled', () => {
  it('renders the MCP connect card with no Stage-2 prompt or source selectors', () => {
    tagAc(AC421(4)); // step 2 shows MCP connect card only, no "Create Your First Spec" section
    tagAc(AC421(11)); // no method selector / starting-point selector
    render(<CreateSpecStep preview />);
    expect(screen.getByTestId('journey-step-create-spec')).toBeInTheDocument();
    expect(screen.getByTestId('connect-stage')).toBeInTheDocument();
    // Stage 2 elements are gone (moved to CreateFirstSpecStep).
    expect(screen.queryByTestId('create-spec-prompt')).toBeNull();
    expect(screen.queryByTestId('source-sample')).toBeNull();
    expect(screen.queryByTestId('source-prd')).toBeNull();
  });

  it('advances the moment MCP is connected while the step is open (mcpToolCalled transition)', async () => {
    tagAc(AC421(5)); // step 2 completes on mcpToolCalled
    vi.useFakeTimers();
    fetchJourneyStateApi
      .mockResolvedValueOnce({ journeyMilestones: { mcpToolCalled: false } }) // on arrival: not yet connected
      .mockResolvedValue({ journeyMilestones: { mcpToolCalled: true } }); // a later poll: MCP connected
    const onComplete = vi.fn();
    render(<CreateSpecStep onComplete={onComplete} />);
    await vi.advanceTimersByTimeAsync(0); // first read — not met, no advance
    expect(onComplete).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4000); // next poll sees the transition → schedule advance
    await vi.advanceTimersByTimeAsync(1400);
    expect(onComplete).toHaveBeenCalled();
  });

  it('does NOT advance when MCP is already connected on arrival (revisiting a completed step)', async () => {
    // spec-336 dec-6: viewing a step you already finished shows it as connected but must
    // never bump you forward. spec-421: connected badge replaces the old "Created" badge.
    tagAc(AC421(5));
    vi.useFakeTimers();
    fetchJourneyStateApi.mockResolvedValue({ journeyMilestones: { mcpToolCalled: true } });
    const onComplete = vi.fn();
    render(<CreateSpecStep onComplete={onComplete} />);
    await vi.advanceTimersByTimeAsync(0); // first read — already met: show connected, suppress advance
    await vi.advanceTimersByTimeAsync(4000); // later poll still met, arrival already consumed
    await vi.advanceTimersByTimeAsync(2000);
    expect(onComplete).not.toHaveBeenCalled();
    const badge = screen.getByTestId('create-spec-connected');
    expect(badge.textContent).toContain('Connected');
    expect(badge.textContent).toContain('✓');
    expect(badge.className).toContain('rounded-full');
  });
});

describe('CreateSpecStep — spec-642: the shared install picker', () => {
  it('renders the shared picker, defaulting to the Claude Code MCP command', () => {
    tagAc(AC642(1));
    render(<CreateSpecStep preview />);
    expect(screen.getByTestId('agent-install-picker')).toBeInTheDocument();
    expect(within(agentGroup()).getByRole('radio', { name: 'Claude Code' })).toBeChecked();
    // spec-695: Claude Code's step 1 is the add command alone, token masked until Copy; no
    // remove prefix and no chained start.
    expect(screen.getByTestId('home-setup-command-text').textContent).toMatch(
      /^claude mcp add --scope user --transport http memex \S+\/mcp --header "Authorization: Bearer mxt_•+"$/,
    );
    // Only step 1 shows in the wizard.
    expect(screen.getByTestId('home-step-1')).toBeInTheDocument();
    expect(screen.queryByTestId('home-step-2')).toBeNull();
  });

  it('shows no npx installer, plugin or genesis prompt for any agent', () => {
    tagAc(AC642(3));
    render(<CreateSpecStep preview />);
    for (const id of ['claude-code', 'claude-app', 'cursor', 'vscode', 'codex', 'other']) {
      choose(id);
      const text = screen.getByTestId('connect-stage').textContent ?? '';
      expect(text).not.toContain('memex-ai install');
      expect(text).not.toContain('claude plugin');
      expect(text).not.toContain('CLAUDE.md');
    }
  });

  it('switching to Cursor swaps in the Cursor steps', () => {
    tagAc(AC642(1));
    render(<CreateSpecStep preview />);
    choose('cursor');
    expect(within(agentGroup()).getByRole('radio', { name: 'Cursor' })).toBeChecked();
    expect(screen.getByRole('link', { name: 'Add to Cursor' })).toBeInTheDocument();
    expect(screen.getByTestId('home-install-fallback').textContent).toContain('mcpServers');
  });
});

describe('CreateSpecStep — spec-372 step-1 polish (issues 5/6)', () => {
  it('issue-5: the subtitle has no glossary tooltip', () => {
    tagAc(AC372(33));
    render(<CreateSpecStep preview />);
    expect(screen.getByText(/Get the full magic of Memex/)).toBeInTheDocument();
    expect(screen.queryByTestId('glossary-term-spec')).toBeNull();
  });

  it('issue-6: the Connect-MCP card shows no manual OS selector', () => {
    tagAc(AC372(34));
    render(<CreateSpecStep preview />);
    expect(screen.queryByTestId('os-mac')).toBeNull();
    expect(screen.queryByText('Your machine')).toBeNull();
  });
});

// spec-372 issue-19 — the Connect-MCP card's connected (done) state. This is the slice of
// issue-19 that survived spec-421's onboarding-v4 split intact (the create-spec-card ACs
// ac-49/50/51/54/55/56 moved to / were redesigned in CreateFirstSpecStep, so they are not
// covered here). Reach the connected state via the polled journeyMilestone, as the advance tests
// above do.
describe('CreateSpecStep — spec-372 issue-19 connected-card state', () => {
  // Reach the connected state deterministically with fake timers (mirrors the
  // "does NOT advance … on arrival" test above) — the first poll's init branch sets
  // connected=true. Wall-clock findBy* is flaky under CI's coverage-instrumented load.
  const renderConnected = async () => {
    vi.useFakeTimers();
    fetchJourneyStateApi.mockResolvedValue({ journeyMilestones: { mcpToolCalled: true } });
    render(<CreateSpecStep />);
    await vi.advanceTimersByTimeAsync(0); // first read — init branch sets connected
    await vi.advanceTimersByTimeAsync(4000); // a later poll — settle the re-render
  };

  it('ac-52: the connected MCP card shows the "Connected to the Memex MCP" heading + manage-from-Integrations description', async () => {
    tagAc(AC372(52));
    await renderConnected();
    expect(screen.getByText('Connected to the Memex MCP')).toBeInTheDocument();
    expect(
      screen.getByText(/You're connected to the Memex MCP\. Need to make changes\? Manage it any time from the Integrations page under your profile menu\./),
    ).toBeInTheDocument();
  });

  it('ac-53: the connected MCP card uses the muted completed style (plain border, no glow ring) with a CSS transition', async () => {
    tagAc(AC372(53));
    await renderConnected();
    const stage = screen.getByTestId('connect-stage');
    expect(stage.className).toContain('border-edge'); // plain edge border
    expect(stage.className).not.toContain('ring-accent'); // glow ring gone
    expect(stage.className).toContain('transition-all'); // animated change
  });
});

// spec-421 issue-4 (Frederic Zingg, via Slack) — users paste the install command and
// expect the box to tick immediately; it only ticks once the agent first connects. The
// not-connected card must spell out when the step completes.
describe('CreateSpecStep — spec-421 issue-4: clarify when the step ticks', () => {
  it('shows a hint that the card ticks when the agent first connects, not on paste', () => {
    tagAc(AC421(27));
    render(<CreateSpecStep preview />);
    const hint = screen.getByTestId('connect-tick-hint');
    const text = hint.textContent?.toLowerCase() ?? '';
    expect(text).toContain('connects'); // tells the user the tick is gated on the agent connecting
    expect(text).toContain('agent'); // names what they must launch
  });

  it('hides the tick hint once connected', async () => {
    tagAc(AC421(27));
    vi.useFakeTimers();
    fetchJourneyStateApi.mockResolvedValue({ journeyMilestones: { mcpToolCalled: true } });
    render(<CreateSpecStep />);
    await vi.advanceTimersByTimeAsync(0); // first read — init branch sets connected
    await vi.advanceTimersByTimeAsync(4000); // settle the re-render
    expect(screen.queryByTestId('connect-tick-hint')).toBeNull();
  });
});
