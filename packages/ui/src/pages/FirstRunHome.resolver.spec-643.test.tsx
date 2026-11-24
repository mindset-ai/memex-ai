// spec-643 dec-1 (ac-8): route A's open step comes from the one next-step resolver
// (nextOnboardingStep in @memex/shared). The page no longer orders its steps itself: whatever
// the resolver lists first is the step that opens, and when its answer moves on, the page
// follows.
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MemexFeatureState, OnboardingFacts, OnboardingStep } from '@memex/shared';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-643/acs/ac-${n}`;

const { features, api, resolver } = vi.hoisted(() => ({
  features: { state: { features: {} } as MemexFeatureState },
  api: { connection: vi.fn(), email: vi.fn() },
  resolver: { override: null as null | ((facts: OnboardingFacts) => OnboardingStep), calls: [] as OnboardingFacts[] },
}));

vi.mock('@memex/shared', async (importOriginal) => {
  const real = await importOriginal<typeof import('@memex/shared')>();
  return {
    ...real,
    nextOnboardingStep: (facts: OnboardingFacts) => {
      resolver.calls.push(facts);
      return resolver.override ? resolver.override(facts) : real.nextOnboardingStep(facts);
    },
  };
});
vi.mock('../api/firstRunHome', () => ({ fetchAgentConnection: api.connection, emailSetupSteps: api.email }));
vi.mock('../components/features/MemexFeatures', () => ({
  useMemexFeatures: () => ({ state: features.state, namespace: 'acme', memex: 'team' }),
}));
vi.mock('../components/AuthContext', () => ({
  useAuth: () => ({ session: { user: { experience: 'new' }, memberships: [] } }),
}));
vi.mock('../components/PageHeader', () => ({ PageHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock('../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn() }) }));

import { FirstRunHome } from './FirstRunHome';

const openSteps = () =>
  screen
    .getAllByTestId(/^home-step-\d$/)
    .filter((el) => el.dataset.state === 'open')
    .map((el) => el.dataset.testid);

function renderHome() {
  return render(
    <MemoryRouter>
      <FirstRunHome />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  features.state = { features: {} };
  api.connection.mockReset().mockResolvedValue(false);
  resolver.override = null;
  resolver.calls = [];
});

describe('route A reads the next-step resolver', () => {
  it('asks the resolver with the page facts: connection, goal, chosen agent', async () => {
    tagAc(AC(8));
    const user = userEvent.setup();
    renderHome();
    await waitFor(() => expect(api.connection).toHaveBeenCalled());
    expect(resolver.calls.at(-1)).toMatchObject({ mcpConnected: false, goalChosen: null, agentChosen: 'claude-code', specs: [] });
    await user.click(screen.getByRole('button', { name: /Plan what/ }));
    expect(resolver.calls.some((f) => f.goalChosen === 'plan')).toBe(true);
  });

  it('opens the step the resolver points at, not one of its own choosing', () => {
    tagAc(AC(8));
    // The resolver says only the prompt is outstanding: the page opens step 3 straight away.
    resolver.override = () => ({
      stage: 'first_spec',
      actions: [{ kind: 'prompt', target: { type: 'prompt_button', buttonId: 'home-goal-plan' }, completesOn: 'first_result', label: 'prompt_goal' }],
    });
    renderHome();
    expect(openSteps()).toEqual(['home-step-3']);
  });

  it('follows the resolver when its answer moves on', async () => {
    tagAc(AC(8));
    let connected = false;
    resolver.override = (facts) => {
      connected = facts.mcpConnected;
      return connected
        ? { stage: 'first_spec', actions: [{ kind: 'prompt', target: { type: 'prompt_button', buttonId: 'home-goal-plan' }, completesOn: 'first_result', label: 'prompt_goal' }] }
        : { stage: 'connect', actions: [{ kind: 'install', target: { type: 'install_route', route: 'claude-code' }, completesOn: 'mcp_connected', label: 'install' }] };
    };
    renderHome();
    expect(openSteps()).toEqual(['home-step-2']);
    api.connection.mockResolvedValue(true);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(openSteps()).toEqual(['home-step-3']));
  });
});
