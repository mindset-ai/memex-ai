// spec-643 t-1 (ac-6): the one next-step resolver, over every stage transition.
import { describe, expect, it } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import {
  ONBOARDING_COPY,
  ONBOARDING_STAGES,
  nextOnboardingStep,
  onboardingStepKey,
  type OnboardingFacts,
  type OnboardingSpecFact,
} from './onboarding-step.js';
import { BASE_SCAFFOLD } from './scaffold-data.js';
import { HOME_GOALS } from './home-goals.js';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-643/acs/ac-${n}`;

const fresh: OnboardingFacts = {
  mcpConnected: false,
  mcpToolCalled: false,
  firstAgentResultAt: null,
  specs: [],
  hasTeammates: false,
};

const spec = (over: Partial<OnboardingSpecFact> = {}): OnboardingSpecFact => ({
  ref: 'acme/main/specs/spec-1',
  title: 'First',
  phase: 'specify',
  waitingDecisionRefs: [],
  readyForNextPhase: false,
  acsPassing: 0,
  acsTotal: 0,
  hasQaReport: false,
  ...over,
});

const kinds = (facts: OnboardingFacts) => nextOnboardingStep(facts).actions.map((a) => a.kind);

describe('nextOnboardingStep — first run', () => {
  it('welcomes a new person and asks which coding agent they use', () => {
    tagAc(AC(6));
    const step = nextOnboardingStep(fresh);
    expect(step.stage).toBe('welcome');
    expect(step.actions[0]).toMatchObject({ kind: 'choose_agent', completesOn: 'agent_chosen' });
  });

  it('moves to connect once an agent is chosen, pointing at that agent install route', () => {
    tagAc(AC(6));
    const step = nextOnboardingStep({ ...fresh, agentChosen: 'cursor' });
    expect(step.stage).toBe('connect');
    expect(step.actions[0]).toEqual({
      kind: 'install',
      target: { type: 'install_route', route: 'cursor' },
      completesOn: 'mcp_connected',
      label: 'install',
    });
  });

  it('moves to the first spec on the first MCP connection or tool call, offering every goal button', () => {
    tagAc(AC(6));
    for (const signal of [{ mcpConnected: true }, { mcpToolCalled: true }]) {
      const step = nextOnboardingStep({ ...fresh, agentChosen: 'claude-code', ...signal });
      expect(step.stage).toBe('first_spec');
      expect(step.actions).toHaveLength(1);
      expect(step.actions[0]).toEqual({
        kind: 'choose_goal',
        target: { type: 'prompt_buttons', buttonIds: HOME_GOALS.map((g) => g.buttonId) },
        completesOn: 'goal_chosen',
        label: 'choose_goal',
      });
    }
  });

  it('points a chosen goal at its Scaffold prompt button', () => {
    tagAc(AC(6));
    const step = nextOnboardingStep({ ...fresh, mcpConnected: true, goalChosen: 'prove' });
    expect(step.actions[0]).toMatchObject({ kind: 'prompt', target: { type: 'prompt_button', buttonId: 'home-goal-prove' } });
  });

  it('still lists the goal and the prompt while not connected, after the install (route A reads them)', () => {
    tagAc(AC(6));
    expect(kinds({ ...fresh, agentChosen: 'claude-code' })).toEqual(['install', 'choose_goal']);
    expect(kinds({ ...fresh, agentChosen: 'claude-code', goalChosen: 'plan' })).toEqual(['install', 'prompt']);
  });

  it('gives an invited person the invited prompt and never a goal', () => {
    tagAc(AC(6));
    const step = nextOnboardingStep({ ...fresh, mcpConnected: true, invited: true, goalChosen: 'plan' });
    expect(step.actions).toEqual([
      { kind: 'prompt', target: { type: 'prompt_button', buttonId: 'home-invited' }, completesOn: 'first_result', label: 'prompt_invited' },
    ]);
  });

  it('after a Standards import with no spec yet, offers the goals that lead to a spec', () => {
    tagAc(AC(6));
    const step = nextOnboardingStep({ ...fresh, mcpConnected: true, firstAgentResultAt: '2026-11-24T00:00:00Z' });
    expect(step.stage).toBe('first_spec');
    const target = step.actions[0]!.target;
    expect(target.type === 'prompt_buttons' && target.buttonIds).not.toContain('home-goal-standards');
  });
});

describe('nextOnboardingStep — one spec', () => {
  const base = { ...fresh, mcpConnected: true, mcpToolCalled: true };

  it('draft: the one-line specify prompt first, then any waiting decision, then a review invite', () => {
    tagAc(AC(6));
    const step = nextOnboardingStep({
      ...base,
      specs: [spec({ phase: 'draft', waitingDecisionRefs: ['acme/main/specs/spec-1/decisions/dec-2'] })],
    });
    expect(step.actions.map((a) => a.kind)).toEqual(['prompt', 'answer_decision', 'invite']);
    expect(step.actions[0]).toEqual({ kind: 'prompt', target: { type: 'prompt_button', buttonId: 'gsb-specify', specRef: 'acme/main/specs/spec-1' }, completesOn: 'phase_moved', label: 'prompt_specify' });
  });

  it('specify, not ready: the resolve-the-decisions prompt, then the decisions themselves', () => {
    tagAc(AC(6));
    const step = nextOnboardingStep({
      ...base,
      specs: [spec({ waitingDecisionRefs: ['acme/main/specs/spec-1/decisions/dec-2'] })],
    });
    expect(step.stage).toBe('specify');
    expect(step.actions.map((a) => a.kind)).toEqual(['prompt', 'answer_decision', 'invite']);
    expect(step.actions[0]).toEqual({ kind: 'prompt', target: { type: 'prompt_button', buttonId: 'gsb-decisions', specRef: 'acme/main/specs/spec-1' }, completesOn: 'phase_moved', label: 'prompt_decisions' });
    expect(step.actions[1]!.target).toEqual({
      type: 'decision',
      ref: 'acme/main/specs/spec-1/decisions/dec-2',
      specRef: 'acme/main/specs/spec-1',
    });
  });

  it('specify and ready (the spec page gate is open): move it to build and build it; no invite with teammates', () => {
    tagAc(AC(6));
    const step = nextOnboardingStep({ ...base, hasTeammates: true, specs: [spec({ readyForNextPhase: true })] });
    expect(step.actions).toEqual([{ kind: 'prompt', target: { type: 'prompt_button', buttonId: 'gsb-build', specRef: 'acme/main/specs/spec-1' }, completesOn: 'phase_moved', label: 'prompt_build' }]);
  });

  it('build: keep building until every task is done, then move it to verify', () => {
    tagAc(AC(6));
    const building = nextOnboardingStep({ ...base, specs: [spec({ phase: 'build' })] });
    expect(building.stage).toBe('build');
    expect(building.actions).toEqual([{ kind: 'prompt', target: { type: 'prompt_button', buttonId: 'gsb-build-continue', specRef: 'acme/main/specs/spec-1' }, completesOn: 'phase_moved', label: 'prompt_build_continue' }]);
    const built = nextOnboardingStep({ ...base, specs: [spec({ phase: 'build', readyForNextPhase: true })] });
    expect(built.actions).toEqual([{ kind: 'prompt', target: { type: 'prompt_button', buttonId: 'gsb-verify', specRef: 'acme/main/specs/spec-1' }, completesOn: 'phase_moved', label: 'prompt_verify' }]);
  });

  it('verify: the finish-verifying prompt until ready, then close (the person’s button)', () => {
    tagAc(AC(6));
    expect(nextOnboardingStep({ ...base, specs: [spec({ phase: 'verify' })] }).actions[0]).toEqual({ kind: 'prompt', target: { type: 'prompt_button', buttonId: 'gsb-verify-continue', specRef: 'acme/main/specs/spec-1' }, completesOn: 'phase_moved', label: 'prompt_verify_continue' });
    const ready = nextOnboardingStep({ ...base, specs: [spec({ phase: 'verify', readyForNextPhase: true })] });
    expect(ready.stage).toBe('verify_close');
    expect(ready.actions[0]).toMatchObject({ kind: 'close', completesOn: 'spec_closed' });
  });

  it('done: later, with nothing to do', () => {
    tagAc(AC(6));
    expect(nextOnboardingStep({ ...base, specs: [spec({ phase: 'done' })] })).toEqual({ stage: 'later', actions: [] });
  });
});

describe('nextOnboardingStep — later visits', () => {
  it('lists only what needs the person across all specs, skipping work in code', () => {
    tagAc(AC(6));
    const step = nextOnboardingStep({
      ...fresh,
      mcpConnected: true,
      specs: [
        spec({ ref: 'a/b/specs/spec-1', waitingDecisionRefs: ['a/b/specs/spec-1/decisions/dec-1'] }),
        spec({ ref: 'a/b/specs/spec-2', phase: 'build' }),
        spec({ ref: 'a/b/specs/spec-3', phase: 'verify', readyForNextPhase: true }),
        spec({ ref: 'a/b/specs/spec-4', phase: 'specify', readyForNextPhase: true }),
      ],
    });
    expect(step.stage).toBe('later');
    const refOf = (a: (typeof step.actions)[number]) =>
      a.target.type === 'decision' || a.target.type === 'prompt_button' ? a.target.specRef : (a.target as { ref?: string }).ref;
    // spec-2's build is work in hand (keep building): not listed.
    expect(step.actions.map((a) => [a.label, refOf(a)])).toEqual([
      ['prompt_decisions', 'a/b/specs/spec-1'],
      ['answer_decision', 'a/b/specs/spec-1'],
      ['close_spec', 'a/b/specs/spec-3'],
      ['prompt_build', 'a/b/specs/spec-4'],
    ]);
  });

  it('caps the list', () => {
    tagAc(AC(6));
    const specs = Array.from({ length: 20 }, (_, i) =>
      spec({ ref: `a/b/specs/spec-${i}`, waitingDecisionRefs: [`a/b/specs/spec-${i}/decisions/dec-1`] }),
    );
    expect(nextOnboardingStep({ ...fresh, specs }).actions.length).toBeLessThanOrEqual(8);
  });
});

describe('the resolver carries no prose or commands', () => {
  it('every prompt target is a real Scaffold prompt button, and every label is in the copy table', () => {
    tagAc(AC(6));
    const ids = new Set(BASE_SCAFFOLD.promptButtons.map((b) => b.id));
    const samples: OnboardingFacts[] = [
      { ...fresh, mcpConnected: true, goalChosen: 'plan' },
      { ...fresh, mcpConnected: true, invited: true },
      { ...fresh, mcpConnected: true },
      ...(['specify', 'build', 'verify'] as const).map((phase) => ({ ...fresh, specs: [spec({ phase })] })),
    ];
    for (const facts of samples) {
      for (const action of nextOnboardingStep(facts).actions) {
        expect(ONBOARDING_COPY.actions[action.label]).toBeTruthy();
        if (action.target.type === 'prompt_button') expect(ids.has(action.target.buttonId)).toBe(true);
        if (action.target.type === 'prompt_buttons') for (const id of action.target.buttonIds) expect(ids.has(id)).toBe(true);
      }
    }
    for (const stage of ONBOARDING_STAGES) expect(ONBOARDING_COPY.stages[stage]).toBeTruthy();
  });

  it('the step key changes only when the answer does', () => {
    tagAc(AC(6));
    const a = nextOnboardingStep({ ...fresh, agentChosen: 'cursor' });
    expect(onboardingStepKey(a)).toBe(onboardingStepKey(nextOnboardingStep({ ...fresh, agentChosen: 'cursor' })));
    expect(onboardingStepKey(a)).not.toBe(onboardingStepKey(nextOnboardingStep({ ...fresh, agentChosen: 'cursor', mcpConnected: true })));
  });
});
