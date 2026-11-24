// spec-643: the ONE next-step resolver for Getting Started.
//
// Given the facts about a person in a Memex it answers where they are (a stage) and what
// they should do next (actions). Route A (FirstRunHome) reads it for which checklist step
// is open; route B's agent relays it, and route B's page renders it. Because both routes
// read this function, they can never disagree about what's next.
//
// It holds no prose and no commands. An action names a KIND and a TARGET: an install route
// (rendered by the shared install picker from agentInstallRoutes), a Scaffold prompt-button
// id (rendered through toButtonPrompt, std-23), or a spec / decision ref. Stage names and
// action labels live in ONBOARDING_COPY below, the one table every surface reads.
//
// Pure: no I/O, no clock, no globals.

import { HOME_GOALS, type HomeGoalId } from './home-goals.js';
import { HANDOFF_BUTTON_BY_PHASE } from './scaffold-model.js';
import type { SpecPhase } from './spec-readiness.js';

/** The stages, in order (spec-643 Design & UX). Index is the ordinal. */
export const ONBOARDING_STAGES = [
  'welcome',
  'connect',
  'first_spec',
  'specify',
  'build',
  'verify_close',
  'later',
] as const;

export type OnboardingStage = (typeof ONBOARDING_STAGES)[number];

/** One spec the person owns in this Memex, as the server reads it. */
export interface OnboardingSpecFact {
  /** Canonical ref, `<ns>/<mx>/specs/spec-N`. */
  ref: string;
  title: string;
  phase: SpecPhase;
  /** Canonical refs of the decisions still open on it. */
  waitingDecisionRefs: readonly string[];
  /** Whether the readiness check for its next phase passes. */
  readyForNextPhase: boolean;
  acsPassing: number;
  acsTotal: number;
  hasQaReport: boolean;
}

export interface OnboardingFacts {
  /** The coding agent has connected over MCP (journey rung first_connection). */
  mcpConnected: boolean;
  /** The coding agent has called a tool (journey rung first_tool_call). */
  mcpToolCalled: boolean;
  /** When the first result from the coding agent landed in this Memex, or null. */
  firstAgentResultAt: string | null;
  specs: readonly OnboardingSpecFact[];
  /** The Memex has a member other than this person. */
  hasTeammates: boolean;
  /** Browser-local choices this visit has made; the server never knows them. */
  agentChosen?: string | null;
  goalChosen?: HomeGoalId | null;
  /** The invited Getting Started (spec-634): no goal step, one prompt. */
  invited?: boolean;
}

export type OnboardingActionKind =
  | 'choose_agent'
  | 'install'
  | 'choose_goal'
  | 'prompt'
  | 'answer_decision'
  | 'invite'
  | 'open'
  | 'close';

export type OnboardingTarget =
  /** An install route id from agentInstallRoutes; null until an agent is chosen. */
  | { type: 'install_route'; route: string | null }
  /** A choice between Scaffold prompt buttons (the Getting Started goals). */
  | { type: 'prompt_buttons'; buttonIds: readonly string[] }
  /** One Scaffold prompt button, for a spec when it carries spec tokens. */
  | { type: 'prompt_button'; buttonId: string; specRef?: string }
  | { type: 'spec'; ref: string }
  | { type: 'decision'; ref: string; specRef: string }
  /** The Memex's member invite, done in the browser. */
  | { type: 'members' };

/** What has to happen for an action to be done. The host watches for these. */
export type OnboardingEvent =
  | 'agent_chosen'
  | 'mcp_connected'
  | 'goal_chosen'
  | 'first_result'
  | 'decision_resolved'
  | 'phase_moved'
  | 'member_joined'
  | 'spec_closed';

export type OnboardingLabel = keyof typeof ONBOARDING_COPY.actions;

export interface OnboardingAction {
  kind: OnboardingActionKind;
  target: OnboardingTarget;
  completesOn: OnboardingEvent;
  /** Key into ONBOARDING_COPY.actions. */
  label: OnboardingLabel;
}

export interface OnboardingStep {
  stage: OnboardingStage;
  /** Outstanding actions, most pressing first. actions[0] is the next step. */
  actions: OnboardingAction[];
}

/**
 * The one copy table: stage names for the "Where you are" rail and the agent, and a label
 * per action. Labels say what the person does, in plain words; they never carry a command or
 * prompt text (those come from agentInstallRoutes and the Scaffold).
 */
export const ONBOARDING_COPY = {
  stages: {
    welcome: 'Welcome',
    connect: 'Connect your coding agent',
    first_spec: 'Your first spec',
    specify: 'Specify',
    build: 'Build',
    verify_close: 'Verify and close',
    later: 'What needs you',
  } satisfies Record<OnboardingStage, string>,
  actions: {
    choose_agent: 'Choose your coding agent',
    install: 'Install Memex in your coding agent',
    choose_goal: 'Choose what you want to do first',
    prompt_goal: 'Paste the prompt into your coding agent',
    prompt_invited: 'Paste the prompt into your coding agent',
    answer_decision: 'Answer a decision',
    prompt_specify: 'Work through the spec with your coding agent',
    invite_reviewer: 'Ask a teammate to review',
    move_to_build: 'Move the spec to build',
    prompt_build: 'Hand the build to your coding agent',
    prompt_verify: 'Hand verification to your coding agent',
    close_spec: 'Close the spec',
  },
} as const;

/** Later visits list at most this many actions, so a busy Memex stays a short list. */
const MAX_LATER_ACTIONS = 8;

const INVITED_BUTTON_ID = 'home-invited';

function goalButtonIds(exclude: readonly HomeGoalId[] = []): string[] {
  return HOME_GOALS.filter((goal) => !exclude.includes(goal.id)).map((goal) => goal.buttonId);
}

function goalButtonId(id: HomeGoalId): string {
  return HOME_GOALS.find((goal) => goal.id === id)!.buttonId;
}

/** The first-run actions, before any spec exists. */
function firstRunStep(facts: OnboardingFacts, connected: boolean): OnboardingStep {
  const actions: OnboardingAction[] = [];
  const hasResult = facts.firstAgentResultAt != null;
  const agent = facts.agentChosen ?? null;
  const goal = facts.invited ? null : (facts.goalChosen ?? null);

  if (!connected) {
    if (!agent) {
      actions.push({
        kind: 'choose_agent',
        target: { type: 'install_route', route: null },
        completesOn: 'agent_chosen',
        label: 'choose_agent',
      });
    }
    actions.push({
      kind: 'install',
      target: { type: 'install_route', route: agent },
      completesOn: 'mcp_connected',
      label: 'install',
    });
  }

  if (facts.invited) {
    actions.push({
      kind: 'prompt',
      target: { type: 'prompt_button', buttonId: INVITED_BUTTON_ID },
      completesOn: 'first_result',
      label: 'prompt_invited',
    });
  } else if (!goal) {
    // A first result without a spec is a Standards import: what's left is a spec.
    actions.push({
      kind: 'choose_goal',
      target: { type: 'prompt_buttons', buttonIds: goalButtonIds(hasResult ? ['standards'] : []) },
      completesOn: 'goal_chosen',
      label: 'choose_goal',
    });
  } else {
    actions.push({
      kind: 'prompt',
      target: { type: 'prompt_button', buttonId: goalButtonId(goal) },
      completesOn: 'first_result',
      label: 'prompt_goal',
    });
  }

  const stage: OnboardingStage = connected || hasResult ? 'first_spec' : agent ? 'connect' : 'welcome';
  return { stage, actions };
}

/** What one spec needs, most pressing first. `firstSpec` adds the review invite. */
function specActions(spec: OnboardingSpecFact, opts: { inviteReviewer: boolean }): OnboardingAction[] {
  const target = { type: 'spec', ref: spec.ref } as const;
  switch (spec.phase) {
    case 'draft':
    case 'specify': {
      const actions: OnboardingAction[] = spec.waitingDecisionRefs.map((ref) => ({
        kind: 'answer_decision',
        target: { type: 'decision', ref, specRef: spec.ref },
        completesOn: 'decision_resolved',
        label: 'answer_decision',
      }));
      if (spec.readyForNextPhase && spec.waitingDecisionRefs.length === 0) {
        // Moving a phase is the person's call, made on the spec page.
        actions.push({ kind: 'open', target, completesOn: 'phase_moved', label: 'move_to_build' });
      } else {
        actions.push({
          kind: 'prompt',
          target: { type: 'prompt_button', buttonId: HANDOFF_BUTTON_BY_PHASE.specify!, specRef: spec.ref },
          completesOn: 'phase_moved',
          label: 'prompt_specify',
        });
      }
      if (opts.inviteReviewer) {
        actions.push({ kind: 'invite', target: { type: 'members' }, completesOn: 'member_joined', label: 'invite_reviewer' });
      }
      return actions;
    }
    case 'build':
      return [
        {
          kind: 'prompt',
          target: { type: 'prompt_button', buttonId: HANDOFF_BUTTON_BY_PHASE.build!, specRef: spec.ref },
          completesOn: 'phase_moved',
          label: 'prompt_build',
        },
      ];
    case 'verify':
      // Closing is the person's button, never the agent's.
      if (spec.readyForNextPhase) return [{ kind: 'close', target, completesOn: 'spec_closed', label: 'close_spec' }];
      return [
        {
          kind: 'prompt',
          target: { type: 'prompt_button', buttonId: HANDOFF_BUTTON_BY_PHASE.verify!, specRef: spec.ref },
          completesOn: 'phase_moved',
          label: 'prompt_verify',
        },
      ];
    case 'done':
      return [];
  }
}

const STAGE_FOR_PHASE: Record<SpecPhase, OnboardingStage> = {
  draft: 'specify',
  specify: 'specify',
  build: 'build',
  verify: 'verify_close',
  done: 'later',
};

/** A later visit lists only what needs the person, not work their coding agent is doing. */
const NEEDS_THE_PERSON: ReadonlySet<OnboardingActionKind> = new Set(['answer_decision', 'open', 'close']);

/** Where this person is, and what they should do next. */
export function nextOnboardingStep(facts: OnboardingFacts): OnboardingStep {
  const connected = facts.mcpConnected || facts.mcpToolCalled;
  if (facts.specs.length === 0) return firstRunStep(facts, connected);

  if (facts.specs.length === 1) {
    const spec = facts.specs[0]!;
    return {
      stage: STAGE_FOR_PHASE[spec.phase],
      actions: specActions(spec, { inviteReviewer: !facts.hasTeammates }),
    };
  }

  const actions = facts.specs
    .flatMap((spec) => specActions(spec, { inviteReviewer: false }))
    .filter((action) => NEEDS_THE_PERSON.has(action.kind))
    .slice(0, MAX_LATER_ACTIONS);
  return { stage: 'later', actions };
}

/** A stable key for an answer: two answers with the same key need no new turn. */
export function onboardingStepKey(step: OnboardingStep): string {
  return JSON.stringify([step.stage, step.actions.map((a) => [a.kind, a.target, a.label])]);
}
