// spec-631: the goals Home offers. The prompt text itself lives in the Scaffold (std-15,
// std-23); this is the list of choices and the one way a goal becomes a prompt, shared by
// the page and the setup email.

import { BASE_SCAFFOLD } from './scaffold-data.js';
import { toButtonPrompt } from './scaffold-model.js';

export const HOME_CUSTOM_GOAL_MAX_LENGTH = 200;

export type HomeGoalId = 'plan' | 'standards' | 'prove' | 'idea' | 'custom';

export interface HomeGoal {
  id: HomeGoalId;
  label: string;
  /** One line under the label. Null when the card reveals a field instead. */
  description: string | null;
  buttonId: string;
}

export const HOME_GOALS: readonly HomeGoal[] = [
  {
    id: 'plan',
    label: "Plan what I'm building next",
    description: 'Draft a Spec from this codebase',
    buttonId: 'home-goal-plan',
  },
  {
    id: 'standards',
    label: 'Give every agent the same coding standards',
    description: 'Import the coding standards already in this codebase',
    buttonId: 'home-goal-standards',
  },
  {
    id: 'prove',
    label: 'Prove a change I just made',
    description: 'Write a Spec from the latest diff and link a test',
    buttonId: 'home-goal-prove',
  },
  {
    id: 'idea',
    label: 'Turn an idea into a Spec',
    description: 'Start from an idea, with or without code',
    buttonId: 'home-goal-idea',
  },
  { id: 'custom', label: 'Something else', description: null, buttonId: 'home-goal-custom' },
];

export function isHomeGoalId(value: unknown): value is HomeGoalId {
  return HOME_GOALS.some((goal) => goal.id === value);
}

/**
 * A typed goal made safe to place between the prompt's markers: one line, no control
 * characters, no angle brackets that could close the markers, and a bounded length.
 */
export function boundCustomGoal(raw: string): string {
  const oneLine = raw
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return [...oneLine].slice(0, HOME_CUSTOM_GOAL_MAX_LENGTH).join('').trim();
}

/**
 * spec-634: the Memex a prompt is for. `ref` is `<namespace>/<memex>`, the form the MCP tools
 * take as `memex`; `url` is its address on the current environment. They fill the Scaffold's
 * `{memexRef}` and `{memexUrl}` tokens, so an agent with several Memexes never has to guess.
 */
export interface HomeGoalMemex {
  ref: string;
  url: string;
}

/** The prompt for a goal, or null while "Something else" has nothing in it yet. */
export function homeGoalPrompt(id: HomeGoalId, memex: HomeGoalMemex, customGoal = ''): string | null {
  const goal = HOME_GOALS.find((candidate) => candidate.id === id);
  if (!goal) return null;
  const target = { memexRef: memex.ref, memexUrl: memex.url };
  if (id !== 'custom') {
    return toButtonPrompt({ dataset: BASE_SCAFFOLD, buttonId: goal.buttonId, context: target });
  }
  const bounded = boundCustomGoal(customGoal);
  if (!bounded) return null;
  return toButtonPrompt({
    dataset: BASE_SCAFFOLD,
    buttonId: goal.buttonId,
    context: { ...target, goal: bounded },
  });
}

/** spec-634 issue-13: the Scaffold prompt button behind the invited Getting Started. */
const HOME_INVITED_BUTTON_ID = 'home-invited';

/** spec-634 issue-13: the prompt an invited person pastes, naming the Memex they joined. */
export function invitedHomePrompt(memex: HomeGoalMemex): string | null {
  return toButtonPrompt({
    dataset: BASE_SCAFFOLD,
    buttonId: HOME_INVITED_BUTTON_ID,
    context: { memexRef: memex.ref, memexUrl: memex.url },
  });
}
