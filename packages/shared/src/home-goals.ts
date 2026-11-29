// spec-631: the goals Home offers. The prompt text itself lives in the Scaffold (std-15,
// std-23); this is the list of choices and the one way a goal becomes a prompt, shared by
// the page and the setup email.
//
// spec-652: the four goals are things to ask the agent for first. Plan and Build are a pair,
// the habit Memex depends on: plan the work into a Spec, then tell the agent to build it.
// Each card shows the sentence the person will say and what they get back.

import { BASE_SCAFFOLD } from './scaffold-data.js';
import { toButtonPrompt } from './scaffold-model.js';

export const HOME_CUSTOM_GOAL_MAX_LENGTH = 200;

export type HomeGoalId = 'plan' | 'build' | 'drift' | 'teach' | 'custom';

/** The goals that are cards, as opposed to the typed "something else". */
export type HomeListedGoalId = Exclude<HomeGoalId, 'custom'>;

export interface HomeGoal {
  id: HomeGoalId;
  label: string;
  buttonId: string;
}

export const HOME_GOALS: readonly HomeGoal[] = [
  { id: 'plan', label: 'Plan a new feature', buttonId: 'home-goal-plan' },
  { id: 'build', label: 'Build a Spec', buttonId: 'home-goal-build' },
  { id: 'drift', label: 'Run a drift report', buttonId: 'home-goal-drift' },
  { id: 'teach', label: 'Teach me about Memex', buttonId: 'home-goal-teach' },
  { id: 'custom', label: 'Something else', buttonId: 'home-goal-custom' },
];

/** spec-652: the Build goal's prompt when the Memex has no open Spec to name. */
const HOME_BUILD_UNNAMED_BUTTON_ID = 'home-goal-build-unnamed';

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

/** spec-652: the Spec "Build a Spec" names: the Memex's newest open Spec. */
export interface HomeGoalSpec {
  handle: string;
  title: string;
}

/** The fields of a Spec list row that choosing the newest open Spec reads. */
export interface HomeGoalSpecRow {
  handle: string;
  title: string;
  status: string;
  createdAt: string | Date;
  archivedAt?: string | Date | null;
  docType?: string;
}

const SPEC_HANDLE = /^spec-\d+$/;
const HOME_SPEC_TITLE_MAX_LENGTH = 120;

/**
 * spec-652 dec-2: the newest open Spec in a Spec list read: not done, not archived, the most
 * recently created. Null when there is none. Its title is reduced to one bounded line,
 * because it is placed inside a prompt.
 */
export function newestOpenSpec(rows: readonly HomeGoalSpecRow[]): HomeGoalSpec | null {
  let newest: HomeGoalSpecRow | null = null;
  let newestAt = -Infinity;
  for (const row of rows) {
    if (row.docType !== undefined && row.docType !== 'spec') continue;
    if (row.status === 'done' || row.archivedAt) continue;
    if (!SPEC_HANDLE.test(row.handle)) continue;
    const at = new Date(row.createdAt).getTime();
    if (Number.isNaN(at) || at <= newestAt) continue;
    newest = row;
    newestAt = at;
  }
  if (!newest) return null;
  const title = [...boundCustomGoal(newest.title).replace(/"/g, "'")]
    .slice(0, HOME_SPEC_TITLE_MAX_LENGTH)
    .join('')
    .trim();
  return { handle: newest.handle, title };
}

/** spec-652: what a listed goal's card and its detail show. */
export interface HomeGoalCopy {
  /** One line under the label. */
  description: string;
  /** The sentence the person says to their agent. A `[bracket]` is theirs to fill in. */
  say: string;
  /** One line on what they get back. */
  gets: string;
}

export function homeGoalCopy(id: HomeListedGoalId, spec: HomeGoalSpec | null): HomeGoalCopy {
  switch (id) {
    case 'plan':
      return {
        description: 'Your agent drafts a Spec before any code is written',
        say: "Create a Spec in Memex for [what you're building next]",
        gets: 'A Spec for the feature, plus the decisions only you should make. Then build it with the next card.',
      };
    case 'build':
      return {
        description: spec
          ? `Build ${spec.handle} "${spec.title}" with sub-agents`
          : 'Plan a feature first, then build it here with sub-agents',
        say: spec ? `Build ${spec.handle}` : 'Build [the Spec, e.g. spec-1]',
        gets: 'The Spec built, tested against its acceptance criteria, and moved into verify',
      };
    case 'drift':
      return {
        description: 'Imports your coding standards, then checks the code against them',
        say: 'Import our coding standards into Memex and run a drift report',
        gets: "Your conventions saved as Standards, and every place the code doesn't follow them, in the Inbox",
      };
    case 'teach':
      return {
        description: 'Your agent explains the core ideas, using this project',
        say: 'Teach me how Memex works',
        gets: 'A short, plain-language tour of Memex, using this project as the example',
      };
  }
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

/**
 * The prompt for a goal, or null while "Something else" has nothing in it yet. spec-652: the
 * Build goal names `spec` through the Scaffold's `{specHandle}` and `{specTitle}` tokens, and
 * without one asks which Spec to build.
 */
export function homeGoalPrompt(
  id: HomeGoalId,
  memex: HomeGoalMemex,
  customGoal = '',
  spec: HomeGoalSpec | null = null,
): string | null {
  const goal = HOME_GOALS.find((candidate) => candidate.id === id);
  if (!goal) return null;
  const target = { memexRef: memex.ref, memexUrl: memex.url };
  if (id === 'build') {
    return spec
      ? toButtonPrompt({
          dataset: BASE_SCAFFOLD,
          buttonId: goal.buttonId,
          context: { ...target, specHandle: spec.handle, specTitle: spec.title },
        })
      : toButtonPrompt({ dataset: BASE_SCAFFOLD, buttonId: HOME_BUILD_UNNAMED_BUTTON_ID, context: target });
  }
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
