// spec-652: Getting Started step 1 asks what the agent should do first. Choosing a goal shows
// the sentence the person will say and what they get; the full prompt is shown in step 3 only.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MemexFeatureState } from '@memex/shared';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-652/acs/ac-${n}`;

const { features, api, track } = vi.hoisted(() => ({
  features: { state: { features: {} } as MemexFeatureState },
  api: { connection: vi.fn(), email: vi.fn(), spec: vi.fn() },
  track: vi.fn(),
}));

vi.mock('../api/firstRunHome', () => ({
  fetchAgentConnection: api.connection,
  emailSetupSteps: api.email,
  fetchNewestOpenSpec: api.spec,
}));
vi.mock('../components/features/MemexFeatures', () => ({
  useMemexFeatures: () => ({ state: features.state, namespace: 'acme', memex: 'team' }),
}));
vi.mock('../components/AuthContext', () => ({
  useAuth: () => ({ session: { user: { experience: 'new' }, memberships: [] } }),
}));
vi.mock('../components/PageHeader', () => ({ PageHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));

import { FirstRunHome } from './FirstRunHome';

const writeText = vi.fn();

function renderHome() {
  window.history.pushState({}, '', '/acme/team/home');
  return render(
    <MemoryRouter>
      <FirstRunHome />
    </MemoryRouter>,
  );
}
function setupUser() {
  const user = userEvent.setup();
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  return user;
}
const stepEl = (n: number) => screen.getByTestId(`home-step-${n}`);
const step = (n: number) => within(stepEl(n));
const goal = (name: RegExp) => step(1).getByRole('button', { name });

/** Continue from step 1 to the prompt in step 3 (through step 2 when not yet connected). */
async function continueToPrompt(user: ReturnType<typeof setupUser>): Promise<HTMLElement> {
  await user.click(step(1).getByRole('button', { name: 'Continue' }));
  if (stepEl(3).dataset.state !== 'open') {
    await user.click(await step(2).findByRole('button', { name: "I've connected, show the prompt" }));
  }
  return screen.getByTestId('home-prompt');
}
/** Reopen step 1 from its folded summary. */
async function changeGoal(user: ReturnType<typeof setupUser>) {
  await user.click(step(1).getByRole('button', { name: 'Change your goal' }));
}

beforeEach(() => {
  vi.clearAllMocks();
  features.state = { features: {} };
  api.connection.mockResolvedValue(false);
  api.email.mockResolvedValue('sent');
  api.spec.mockResolvedValue(null);
  writeText.mockResolvedValue(undefined);
});

describe('spec-652: the question and its four goals', () => {
  it('asks what the agent should do first, with four goals and no typed field', async () => {
    tagAc(AC(1));
    renderHome();
    expect(step(1).getByRole('heading', { name: 'What should your agent do first?' })).toBeInTheDocument();
    const goals = step(1).getAllByRole('button', { pressed: false });
    expect(goals).toHaveLength(4);
    ['Plan a new feature', 'Build a Spec', 'Run a drift report', 'Teach me about Memex'].forEach((label, index) =>
      expect(goals[index]).toHaveAccessibleName(new RegExp(`^${label}`)),
    );
    // The four goals are the whole choice: no typed field, no "Use this".
    expect(step(1).queryByRole('textbox')).not.toBeInTheDocument();
    expect(step(1).queryByText('Or describe something else')).not.toBeInTheDocument();
    expect(step(1).queryByRole('button', { name: 'Use this' })).not.toBeInTheDocument();
    for (const gone of [/Prove a change/, /same coding standards/, /Turn an idea/, /Plan what/]) {
      expect(step(1).queryByRole('button', { name: gone })).not.toBeInTheDocument();
    }
    await waitFor(() => expect(api.spec).toHaveBeenCalled());
  });
});

describe('spec-652: choosing a goal shows what it asks', () => {
  it("shows You'll say with its bracket marked and You get, and the full prompt only in step 3", async () => {
    tagAc(AC(2));
    tagAc(AC(5));
    const user = setupUser();
    renderHome();
    expect(screen.queryByTestId('home-goal-detail')).not.toBeInTheDocument();
    await user.click(goal(/Plan a new feature/));

    expect(stepEl(1).dataset.state).toBe('open');
    expect(track).toHaveBeenCalledWith('home.goal_selected', { goal_category: 'plan' });
    expect(screen.getByTestId('home-goal-say')).toHaveTextContent('Help me plan a new feature as a Spec in Memex');
    // Nothing for the person to fill in: the prompt is copied as it is, and the agent asks.
    expect(within(screen.getByTestId('home-goal-say')).queryByText(/\[/)).not.toBeInTheDocument();
    expect(screen.getByTestId('home-goal-gets')).toHaveTextContent(
      'A Spec for the feature, plus the decisions only you should make. Then build it with the next card.',
    );
    // No field to fill in: the agent asks for what it needs. Step 1 never shows the full prompt.
    expect(step(1).queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByTestId('home-goal-full-prompt')).not.toBeInTheDocument();
    expect(screen.queryByText('Show the full prompt')).not.toBeInTheDocument();
    expect(screen.queryByTestId('home-prompt')).not.toBeInTheDocument();

    // Continue moves on; step 3 shows and copies the full prompt.
    await user.click(step(1).getByRole('button', { name: 'Continue' }));
    expect(stepEl(2).dataset.state).toBe('open');
    expect(step(1).getByTestId('home-step-summary')).toHaveTextContent('Plan a new feature');
    await user.click(await step(2).findByRole('button', { name: "I've connected, show the prompt" }));
    const full = screen.getByTestId('home-prompt').textContent!;
    expect(full).toContain('to plan a new feature with me as a Spec.');
    await user.click(step(3).getByRole('button', { name: 'Copy the prompt' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(full));
  });

  it('reports each new goal id to home.goal_selected, and the drift and teach prompts', async () => {
    tagAc(AC(5));
    tagAc(AC(4));
    const user = setupUser();
    renderHome();
    await user.click(goal(/Run a drift report/));
    expect(screen.getByTestId('home-goal-say')).toHaveTextContent('Import our coding standards into Memex and run a drift report');
    expect(await continueToPrompt(user)).toHaveTextContent('at most the five most important per Standard');
    await changeGoal(user);
    await user.click(goal(/Teach me about Memex/));
    expect(screen.getByTestId('home-goal-say')).toHaveTextContent('Teach me how Memex works');
    expect(await continueToPrompt(user)).toHaveTextContent('the Memex get_information tool');
    await changeGoal(user);
    await user.click(goal(/Build a Spec/));
    expect(track.mock.calls.filter(([name]) => name === 'home.goal_selected').map(([, props]) => props)).toEqual([
      { goal_category: 'drift' },
      { goal_category: 'teach' },
      { goal_category: 'build' },
    ]);
  });
});

describe('spec-652 dec-2: Build a Spec', () => {
  it('on a Memex with no open Spec, says to plan first and asks which Spec to build', async () => {
    tagAc(AC(3));
    tagAc(AC(7));
    const user = setupUser();
    renderHome();
    await waitFor(() => expect(api.spec).toHaveBeenCalled());
    expect(screen.getByTestId('home-goal-build-description')).toHaveTextContent(
      'Plan a feature first, then build it here with sub-agents',
    );
    await user.click(goal(/Build a Spec/));
    expect(screen.getByTestId('home-goal-say')).toHaveTextContent('Build one of my Specs');
    expect(await continueToPrompt(user)).toHaveTextContent(
      'First list the Specs in that Memex that are ready to build and ask me which one. If there are none, offer to plan one with me first.',
    );
  });

  it('names the newest open Spec, in the card, the sentence and the prompt', async () => {
    tagAc(AC(3));
    tagAc(AC(7));
    api.spec.mockResolvedValue({ handle: 'spec-7', title: 'Retry failed checkout payments' });
    const user = setupUser();
    renderHome();
    await waitFor(() =>
      expect(screen.getByTestId('home-goal-build-description')).toHaveTextContent(
        'Build spec-7 "Retry failed checkout payments" with sub-agents',
      ),
    );
    await user.click(goal(/Build a Spec/));
    expect(screen.getByTestId('home-goal-say')).toHaveTextContent(/^Build spec-7$/);
    expect(screen.getByTestId('home-goal-gets')).toHaveTextContent(
      'The Spec built, tested against its acceptance criteria, and moved into verify',
    );
    const full = await continueToPrompt(user);
    expect(full).toHaveTextContent('to build Spec spec-7 ("Retry failed checkout payments").');
    expect(full).toHaveTextContent('sub-agents working in parallel in a separate git worktree');
    expect(full).not.toHaveTextContent('If I have not named a Spec');
  });

  it('after the first result, the goals stay reachable and Build gives its prompt', async () => {
    tagAc(AC(3));
    tagAc(AC(2));
    features.state = {
      features: {},
      firstAgentResultAt: '2026-11-29T00:00:00.000Z',
      firstAgentResult: { docType: 'spec', handle: 'spec-7' },
    };
    api.spec.mockResolvedValue({ handle: 'spec-7', title: 'Retry failed checkout payments' });
    const user = setupUser();
    renderHome();
    expect(stepEl(3).dataset.state).toBe('open');
    expect(screen.queryByTestId('home-prompt')).not.toBeInTheDocument();
    await user.click(step(1).getByRole('button', { name: 'Show the goals' }));
    await waitFor(() =>
      expect(screen.getByTestId('home-goal-build-description')).toHaveTextContent('Build spec-7'),
    );
    await user.click(goal(/Build a Spec/));
    await user.click(step(1).getByRole('button', { name: 'Continue' }));
    expect(stepEl(3).dataset.state).toBe('open');
    expect(step(3).getByRole('link', { name: 'Open your Spec' })).toBeInTheDocument();
    expect(screen.getByTestId('home-prompt')).toHaveTextContent('to build Spec spec-7 ("Retry failed checkout payments").');
    expect(step(3).queryByText('Waiting for your first result')).not.toBeInTheDocument();
  });
});
