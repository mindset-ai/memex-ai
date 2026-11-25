// spec-643 (t-5, t-6): Getting Started B mounts the ONE shared Mindset host in mode
// onboarding, draws what the agent's render tools ask for into its action panel from the
// shared components, shows the resolver's stages, and tells the agent once when the answer
// moves (the coding agent connects).
import { act, render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { homeGoalPrompt, type OnboardingFacts } from '@memex/shared';
import type { MindsetAgentHostProps } from '../mindset/MindsetAgentHost';
import type { OnboardingStateResponse } from '../mindset/api';
import { installRoute } from '../components/AgentInstallPicker';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-643/acs/ac-${n}`;

const h = vi.hoisted(() => ({
  host: null as null | MindsetAgentHostProps,
  hostMounts: 0,
  send: vi.fn(),
  connection: { value: false as boolean | null },
  state: null as unknown as OnboardingStateResponse,
  track: vi.fn(),
}));

vi.mock('../mindset/MindsetAgentHost', () => ({
  MindsetAgentHost: (props: MindsetAgentHostProps) => {
    h.host = props;
    return <div data-testid="mindset-agent-host" data-mode={props.mode} />;
  },
}));
vi.mock('../mindset/useMindsetConfig', () => ({ useMindsetConfig: () => ({ status: 'on', fake: true, engines: {} }) }));
vi.mock('../mindset/api', () => ({ fetchOnboardingState: vi.fn(async () => h.state) }));
vi.mock('../hooks/useAgentConnection', () => ({ useAgentConnection: () => h.connection.value }));
vi.mock('../hooks/useListChangeStream', () => ({ useBoardChangeStream: () => {} }));
vi.mock('../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: h.track }) }));
vi.mock('../components/features/MemexFeatures', () => ({
  useMemexFeatures: () => ({ state: { features: {} }, namespace: 'acme', memex: 'team' }),
}));
vi.mock('../components/AuthContext', () => ({
  useAuth: () => ({ session: { memberships: [{ slug: 'acme', memexSlug: 'team', kind: 'org', name: 'Acme' }] } }),
}));
vi.mock('../components/PageHeader', () => ({ PageHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));

import { GettingStartedB } from './GettingStartedB';

const facts = (over: Partial<OnboardingFacts> = {}): OnboardingFacts => ({
  mcpConnected: false,
  mcpToolCalled: false,
  firstAgentResultAt: null,
  specs: [],
  hasTeammates: false,
  ...over,
});

function renderPage() {
  return render(
    <MemoryRouter>
      <GettingStartedB />
    </MemoryRouter>,
  );
}
const panel = () => within(screen.getByTestId('onboarding-action-panel'));
async function tool(name: string, args: Record<string, unknown> = {}) {
  let result = '';
  await act(async () => {
    result = h.host!.onPanelTool!(name, args);
  });
  return result;
}
async function ready(resumed = false) {
  await waitFor(() => expect(h.host).not.toBeNull());
  await act(async () => {
    h.host!.onReady!({ send: h.send, clear: vi.fn(), resumed });
  });
}

beforeEach(() => {
  window.localStorage.clear();
  h.host = null;
  h.send.mockReset();
  h.track.mockReset();
  h.connection.value = false;
  h.state = { facts: facts(), step: { stage: 'welcome', actions: [] }, decisions: [] };
});

describe('route B mounts the shared Mindset host', () => {
  it('in mode onboarding, full page, not bridged into the docked panel', async () => {
    tagAc(AC(11));
    renderPage();
    await waitFor(() => expect(screen.getByTestId('mindset-agent-host')).toHaveAttribute('data-mode', 'onboarding'));
    expect(h.host).toMatchObject({ mode: 'onboarding', bridge: false });
    expect(screen.getByRole('heading', { name: 'Getting Started' })).toBeInTheDocument();
  });

  it('shows the resolver stages as "Where you are", the current one marked', async () => {
    tagAc(AC(6));
    renderPage();
    await ready();
    const rail = within(screen.getByRole('navigation', { name: 'Where you are' }));
    // The resolver's "welcome" reads as connecting: the rail has no step with nothing to do.
    await waitFor(() => expect(rail.getByText('Connect your coding agent')).toHaveAttribute('aria-current', 'step'));
    expect(rail.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Connect your coding agent',
      'Your first spec',
      'Specify',
      'Build',
      'Verify and close',
      'What needs you',
    ]);
  });
});

describe('the action panel draws what the agent asks for, from the shared components', () => {
  it('render_install_picker shows the chosen agent install steps, the same steps route A shows', async () => {
    tagAc(AC(3));
    tagAc(AC(10));
    renderPage();
    await ready();
    expect(await tool('render_install_picker', { client: 'cursor' })).toBe('shown');
    expect(panel().getByTestId('agent-install-picker')).toBeInTheDocument();
    expect(panel().getByLabelText('Your coding agent')).toHaveValue('cursor');
    for (const text of installRoute('cursor').steps) expect(panel().getByText(text)).toBeInTheDocument();
  });

  it('the person can still change the agent after the agent drew the picker for one', async () => {
    tagAc(AC(3));
    renderPage();
    await ready();
    expect(await tool('render_install_picker', { client: 'claude-app' })).toBe('shown');
    await userEvent.selectOptions(panel().getByLabelText('Your coding agent'), 'cursor');
    expect(panel().getByLabelText('Your coding agent')).toHaveValue('cursor');
    for (const text of installRoute('cursor').steps) expect(panel().getByText(text)).toBeInTheDocument();
  });

  it('refuses arguments it cannot honour, and draws nothing', async () => {
    tagAc(AC(10));
    renderPage();
    await ready();
    expect(await tool('render_install_picker', { client: 'evil' })).toMatch(/^Error:/);
    expect(await tool('render_prompt_buttons', { buttonIds: ['plan-handoff'] })).toMatch(/^Error:/);
    expect(await tool('render_prompt_buttons', { buttonIds: ['not-a-button'] })).toMatch(/^Error:/);
    expect(await tool('render_spec_card', { ref: 'other/memex/specs/spec-9' })).toMatch(/^Error:/);
    expect(await tool('render_decision', { ref: 'x' })).toMatch(/^Error:/);
    // Nothing the agent asked for was drawn: the panel still shows the resolver's own step.
    expect(panel().getByLabelText('Your coding agent')).toHaveValue('claude-code');
  });

  it('render_prompt_buttons shows the goals as Scaffold Prompt Buttons with route A prompts', async () => {
    tagAc(AC(4));
    tagAc(AC(10));
    const user = userEvent.setup();
    renderPage();
    await ready();
    expect(await tool('render_prompt_buttons', { buttonIds: ['home-goal-plan', 'home-goal-idea'] })).toBe('shown');
    await user.click(panel().getByRole('button', { name: /Plan what I'm building next/ }));
    const expected = homeGoalPrompt('plan', { ref: 'acme/team', url: `${window.location.protocol}//${window.location.host}/acme/team` })!;
    expect(await screen.findByText((_, el) => el?.textContent === expected && el.tagName !== 'BODY')).toBeInTheDocument();
  });

  it('render_spec_card and render_decision show the person their spec and the decision waiting on them', async () => {
    tagAc(AC(5));
    const ref = 'acme/team/specs/spec-3';
    const dec = `${ref}/decisions/dec-1`;
    h.state = {
      facts: facts({
        mcpConnected: true,
        specs: [{ ref, title: 'Cache layer', phase: 'specify', waitingDecisionRefs: [dec], readyForNextPhase: false, acsPassing: 0, acsTotal: 2, hasQaReport: false }],
      }),
      step: { stage: 'specify', actions: [] },
      decisions: [{ ref: dec, specRef: ref, title: 'Which store?', options: ['Postgres', 'Redis'] }],
    };
    const user = userEvent.setup();
    renderPage();
    await ready();
    await waitFor(() => expect(h.send).toHaveBeenCalled());
    expect(await tool('render_spec_card', { ref })).toBe('shown');
    expect(panel().getByText('Cache layer')).toBeInTheDocument();
    expect(panel().getByRole('link', { name: /^Open spec-3/ })).toHaveAttribute('href', `/${ref}`);
    expect(await tool('render_decision', { ref: dec })).toBe('shown');
    await user.click(panel().getByRole('button', { name: 'Postgres' }));
    expect(h.send).toHaveBeenLastCalledWith('For dec-1, my answer is: Postgres');
  });
});

describe('route B moves on by itself', () => {
  it('opens with one page event, then sends one more when the coding agent connects', async () => {
    tagAc(AC(9));
    tagAc(AC(4));
    const { rerender } = renderPage();
    await ready();
    await waitFor(() => expect(h.send).toHaveBeenCalledTimes(1));
    // The picker's default (Claude Code) counts as the choice, so the page opens on installing.
    expect(h.send.mock.calls[0]).toEqual(['[Getting Started] Getting Started opened. Next: Install Memex in your coding agent.', { silent: true }]);

    await tool('render_install_picker', { client: 'cursor' });
    await waitFor(() => expect(h.send).toHaveBeenCalledTimes(2));
    expect(h.host!.pageContext).toMatchObject({ codingAgent: 'cursor', onboardingStage: 'connect' });

    h.connection.value = true;
    rerender(
      <MemoryRouter>
        <GettingStartedB />
      </MemoryRouter>,
    );
    await waitFor(() => expect(h.send).toHaveBeenCalledTimes(3));
    expect(h.send.mock.calls[2]![0]).toBe('[Getting Started] Cursor just connected to Memex. Next: Choose what you want to do first.');
    expect(h.host!.pageContext).toMatchObject({ onboardingStage: 'first_spec', nextAction: 'Choose what you want to do first' });

    // Nothing new: nothing sent.
    rerender(
      <MemoryRouter>
        <GettingStartedB />
      </MemoryRouter>,
    );
    expect(h.send).toHaveBeenCalledTimes(3);
  });

  it('a reload into the same conversation does not re-announce an unchanged step', async () => {
    tagAc(AC(9));
    const first = renderPage();
    await ready();
    await waitFor(() => expect(h.send).toHaveBeenCalledTimes(1));
    first.unmount();

    h.host = null;
    h.send.mockReset();
    renderPage();
    await ready(true);
    // Give the page every chance to speak: it must not.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(h.send).not.toHaveBeenCalled();
  });

  it('remembers the coding agent the person picked across a reload', async () => {
    tagAc(AC(3));
    const first = renderPage();
    await ready();
    await userEvent.selectOptions(await waitFor(() => panel().getByLabelText('Your coding agent')), 'codex');
    first.unmount();

    h.host = null;
    renderPage();
    await ready(true);
    await waitFor(() => expect(panel().getByLabelText('Your coding agent')).toHaveValue('codex'));
  });
});
