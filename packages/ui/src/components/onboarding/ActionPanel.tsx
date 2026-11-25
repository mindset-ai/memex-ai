// spec-643 (dec-3): Getting Started B's action panel — where the onboarding agent SHOWS what
// a step points at, by calling a render page tool. The panel draws the shared components and
// nothing else: spec-642's AgentInstallPicker (install steps from agentInstallRoutes), Scaffold
// Prompt Buttons (std-23), a spec card, a decision to answer, the invite dialog. The agent
// never types a command or a prompt (std-34).
//
// ⚠ The arguments come from the model, which is prompt-injectable. `panelItemFor` accepts only
// install routes that exist, prompt buttons Getting Started offers, and specs and decisions
// that are in the person's own onboarding state; anything else is refused with an error the
// agent can read, and nothing is drawn.

import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  HANDOFF_BUTTON_BY_PHASE,
  HOME_CUSTOM_GOAL_MAX_LENGTH,
  HOME_GOALS,
  boundCustomGoal,
  type HomeGoalId,
  type OnboardingAction,
} from '@memex/shared';
import { AgentInstallPicker, installRoutes, type InstallActionKind } from '../AgentInstallPicker';
import { InviteMembersDialog } from '../InviteMembersDialog';
import { PromptButton } from '../PromptButton';
import { specHandoffContext } from '../PhaseHandoffLines';
import { Button } from '../ui';
import type { OnboardingStateResponse } from '../../mindset/api';
import type { AgentClientId, AgentInstallRoute } from '../../utils/mcpUrl';
import { buildTenantUrl } from '../../utils/tenantUrl';

export type PanelItem =
  | { kind: 'install'; client: AgentClientId | null }
  | { kind: 'prompts'; buttonIds: string[]; specRef?: string }
  | { kind: 'spec'; ref: string }
  | { kind: 'decision'; ref: string }
  | { kind: 'invite' };

const GOAL_BUTTONS = new Map(HOME_GOALS.map((goal) => [goal.buttonId, goal.id]));
const SPEC_BUTTONS = new Set<string>([...Object.values(HANDOFF_BUTTON_BY_PHASE), 'review-handoff']);
const INVITED_BUTTON = 'home-invited';
/** What each spec handoff prompt asks the coding agent to do, for its sentence. */
const SPEC_PROMPT_PURPOSE: Partial<Record<string, string>> = {
  [HANDOFF_BUTTON_BY_PHASE.specify!]: 'work through',
  [HANDOFF_BUTTON_BY_PHASE.build!]: 'build',
  ...(HANDOFF_BUTTON_BY_PHASE.verify ? { [HANDOFF_BUTTON_BY_PHASE.verify]: 'verify' } : {}),
};
const MAX_BUTTONS = HOME_GOALS.length;

const str = (v: unknown, max: number): string | undefined =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= max ? v.trim() : undefined;

/** spec-643: what the panel shows for the resolver's next action before (or without) the
 *  agent drawing anything, so the step never waits on the model. */
export function panelItemForAction(action: OnboardingAction | undefined): PanelItem | null {
  if (!action) return null;
  const t = action.target;
  switch (t.type) {
    case 'install_route':
      return { kind: 'install', client: null };
    case 'prompt_buttons':
      return { kind: 'prompts', buttonIds: [...t.buttonIds] };
    case 'prompt_button':
      // A spec's prompt is in the card docked under the chat: the panel shows the spec itself.
      return t.specRef ? { kind: 'spec', ref: t.specRef } : { kind: 'prompts', buttonIds: [t.buttonId] };
    case 'spec':
      return { kind: 'spec', ref: t.ref };
    case 'decision':
      return { kind: 'decision', ref: t.ref };
    case 'members':
      return { kind: 'invite' };
  }
}

/** Under the install steps: the page is listening, and says so the moment the agent connects. */
function ConnectionStatus({ connected, label }: { connected: boolean | null; label: string }) {
  return (
    <p
      role="status"
      data-testid="onboarding-connection-status"
      className={`mt-3 flex items-center gap-2 text-sm ${connected ? 'text-status-success-text' : 'text-muted'}`}
    >
      <span
        aria-hidden="true"
        className={`h-2 w-2 flex-none rounded-full ${connected ? 'bg-status-success-text' : 'bg-edge-strong motion-safe:animate-pulse'}`}
      />
      {connected
        ? `${label} is connected.`
        : connected === null
          ? 'Checking the connection…'
          : `Waiting for ${label} to connect. This updates by itself.`}
    </p>
  );
}

/** The panel item a render tool asks for, or an error string for the agent. */
export function panelItemFor(
  toolName: string,
  args: Record<string, unknown>,
  state: OnboardingStateResponse | null,
): PanelItem | string {
  const specRefs = new Set(state?.facts.specs.map((s) => s.ref) ?? []);
  switch (toolName) {
    case 'render_install_picker': {
      if (args.client === undefined) return { kind: 'install', client: null };
      const client = str(args.client, 40);
      const ids = installRoutes().map((r) => r.id);
      if (!client || !ids.includes(client as AgentClientId)) {
        return `Error: render_install_picker \`client\` must be one of ${ids.join(', ')}.`;
      }
      return { kind: 'install', client: client as AgentClientId };
    }
    case 'render_prompt_buttons': {
      const ids = Array.isArray(args.buttonIds) ? args.buttonIds.map((id) => str(id, 80)) : [];
      if (ids.length === 0 || ids.length > MAX_BUTTONS || ids.some((id) => !id)) {
        return 'Error: render_prompt_buttons needs `buttonIds`, the prompt button ids onboarding_state lists.';
      }
      const buttonIds = [...new Set(ids as string[])];
      const specRef = args.specRef === undefined ? undefined : str(args.specRef, 200);
      if (args.specRef !== undefined && (!specRef || !specRefs.has(specRef))) {
        return 'Error: render_prompt_buttons `specRef` must be one of the specs onboarding_state lists.';
      }
      for (const id of buttonIds) {
        const ok = GOAL_BUTTONS.has(id) || id === INVITED_BUTTON || (SPEC_BUTTONS.has(id) && !!specRef);
        if (!ok) return `Error: "${id}" is not a prompt Getting Started offers${SPEC_BUTTONS.has(id) ? ' without a specRef' : ''}.`;
      }
      return { kind: 'prompts', buttonIds, specRef };
    }
    case 'render_spec_card': {
      const ref = str(args.ref, 200);
      if (!ref || !specRefs.has(ref)) return 'Error: render_spec_card `ref` must be one of the specs onboarding_state lists.';
      return { kind: 'spec', ref };
    }
    case 'render_decision': {
      const ref = str(args.ref, 240);
      if (!ref || !state?.decisions.some((d) => d.ref === ref)) {
        return 'Error: render_decision `ref` must be an open decision onboarding_state lists.';
      }
      return { kind: 'decision', ref };
    }
    case 'render_invite':
      return { kind: 'invite' };
    default:
      return `Error: ${toolName} is not available on this page.`;
  }
}

export interface ActionPanelProps {
  item: PanelItem | null;
  state: OnboardingStateResponse | null;
  namespace: string;
  memex: string;
  orgName: string | null;
  clientId: AgentClientId;
  onChooseClient: (id: AgentClientId) => void;
  onInstall: (route: AgentInstallRoute, action: InstallActionKind) => void;
  onPromptCopied: (buttonId: string, goal: HomeGoalId | null) => void;
  /** The person answered a decision here: the agent is told, and confirms before writing. */
  onAnswer: (ref: string, answer: string) => void;
  /** spec-643: the resolver's own words for the step (ONBOARDING_COPY.actions), shown as the
   *  panel's heading so a button never has to explain itself. */
  heading?: string | null;
  /** The resolver's label for the step (ONBOARDING_COPY.actions key), for wording CTAs. */
  actionLabel?: string | null;
  /** The starting goal the person copied a prompt for, if any (the page remembers it). */
  goalChosen?: HomeGoalId | null;
  /** spec-643: whether the chosen coding agent has reached Memex yet, under the install
   *  steps, so the person can see the page is listening. null while unknown. */
  connected?: boolean | null;
}

export function ActionPanel(props: ActionPanelProps) {
  const { item } = props;
  return (
    <section
      aria-label="Next step"
      data-testid="onboarding-action-panel"
      className="rounded-lg border border-edge border-t-2 border-t-accent bg-panel p-5 shadow-sm"
    >
      <h2 className="mb-1 text-xs font-semibold uppercase tracking-wide text-accent">Next step</h2>
      {props.heading && item && item.kind !== 'install' && item.kind !== 'decision' && (
        <p className="mb-2 text-base font-semibold text-heading">{props.heading}</p>
      )}
      {!item ? (
        <p className="text-sm text-muted">Your next step will show here.</p>
      ) : item.kind === 'install' ? (
        // The page owns the choice: it adopts the agent's pick when the tool runs, and the
        // person's own pick after that, so the picker never pins the agent's.
        <>
          <AgentInstallPicker clientId={props.clientId} onChooseClient={props.onChooseClient} onInstall={props.onInstall} />
          <ConnectionStatus connected={props.connected ?? null} label={installRoutes().find((r) => r.id === props.clientId)?.label ?? 'your coding agent'} />
        </>
      ) : item.kind === 'prompts' ? (
        <PromptList {...props} buttonIds={item.buttonIds} specRef={item.specRef} />
      ) : item.kind === 'spec' ? (
        <SpecCard {...props} specRef={item.ref} />
      ) : item.kind === 'decision' ? (
        <DecisionCard {...props} decisionRef={item.ref} />
      ) : (
        <InviteCard {...props} />
      )}
    </section>
  );
}

function PromptList({
  buttonIds,
  specRef,
  state,
  namespace,
  memex,
  onPromptCopied,
  clientId,
  goalChosen,
}: ActionPanelProps & { buttonIds: string[]; specRef?: string }) {
  const [customGoal, setCustomGoal] = useState('');
  // spec-643: after a copy the panel says what to do with it and that it is listening, rather
  // than offering the same choice again.
  const [copied, setCopied] = useState<string | null>(null);
  const fieldId = useId();
  const agentLabel = installRoutes().find((r) => r.id === clientId)?.label ?? 'your coding agent';
  const copiedId =
    copied && buttonIds.includes(copied)
      ? copied
      : goalChosen
        ? (HOME_GOALS.find((g) => g.id === goalChosen && buttonIds.includes(g.buttonId))?.buttonId ?? null)
        : null;
  const copiedLabel = copiedId ? (HOME_GOALS.find((g) => g.buttonId === copiedId)?.label ?? null) : null;
  const copy = (buttonId: string, goal: HomeGoalId | null) => {
    setCopied(buttonId);
    onPromptCopied(buttonId, goal);
  };
  const memexContext = { memexRef: `${namespace}/${memex}`, memexUrl: buildTenantUrl(namespace, memex) };
  const spec = specRef ? state?.facts.specs.find((s) => s.ref === specRef) : undefined;
  const specContext = spec ? specHandoffContext({ handle: spec.ref.split('/').pop()!, title: spec.title }) : null;
  const list = (
    <ul className="space-y-3" data-testid="onboarding-prompts">
      {buttonIds.map((buttonId) => {
        const goal = GOAL_BUTTONS.get(buttonId) ?? null;
        const label = HOME_GOALS.find((g) => g.buttonId === buttonId);
        if (goal === 'custom') {
          const bounded = boundCustomGoal(customGoal);
          return (
            <li key={buttonId} className="space-y-1">
              <label htmlFor={fieldId} className="block text-sm font-medium text-primary">
                {label?.label}
              </label>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <input
                  id={fieldId}
                  type="text"
                  autoComplete="off"
                  value={customGoal}
                  maxLength={HOME_CUSTOM_GOAL_MAX_LENGTH}
                  onChange={(e) => setCustomGoal(e.target.value)}
                  className="min-w-0 flex-1 rounded-md border border-edge bg-input px-2.5 py-1.5 text-sm text-primary"
                />
                <PromptButton
                  buttonId={buttonId}
                  context={{ ...memexContext, goal: bounded }}
                  disabled={!bounded}
                  onCopy={() => copy(buttonId, 'custom')}
                />
              </div>
            </li>
          );
        }
        // A spec handoff's node label ("Specify handoff") is Scaffold vocabulary: in the
        // sentence form it says what the copy is for, in plain words.
        if (spec && SPEC_BUTTONS.has(buttonId)) {
          return (
            <li key={buttonId} className="text-sm text-secondary">
              <PromptButton
                buttonId={buttonId}
                context={specContext ?? memexContext}
                onCopy={() => copy(buttonId, goal)}
                linkText="Copy the prompt"
                sentence={
                  <>
                    and paste it into {agentLabel} to {SPEC_PROMPT_PURPOSE[buttonId] ?? 'work through'}{' '}
                    {spec.ref.split('/').pop()}.
                  </>
                }
              />
            </li>
          );
        }
        return (
          <li key={buttonId} className="space-y-1">
            {/* The button's label is the Scaffold node's own, the same words route A shows. */}
            <PromptButton
              buttonId={buttonId}
              context={specContext ?? memexContext}
              onCopy={() => copy(buttonId, goal)}
            />
            {label?.description && <p className="text-xs text-secondary">{label.description}</p>}
          </li>
        );
      })}
    </ul>
  );
  const specLine = spec ? (
    <p className="mb-2 text-xs text-muted">
      For{' '}
      <Link to={`/${spec.ref}`} className="font-medium text-accent hover:underline">
        {spec.ref.split('/').pop()} · {spec.title}
      </Link>
    </p>
  ) : null;
  // The long stretches (build, verify) show their progress, live, so the wait never reads
  // as nothing happening.
  const progress =
    spec && (spec.phase === 'build' || spec.phase === 'verify') ? (
      <p role="status" data-testid="onboarding-progress" className="mt-3 text-xs text-muted">
        {spec.tasksTotal !== undefined && spec.phase === 'build' && (
          <>
            {spec.tasksTotal === 0 ? 'No tasks yet' : `Tasks ${spec.tasksDone ?? 0} of ${spec.tasksTotal} done`} ·{' '}
          </>
        )}
        Criteria {spec.acsPassing} of {spec.acsTotal} passing
      </p>
    ) : null;
  if (!copiedId) {
    return (
      <>
        {specLine}
        {!spec && (
          <p className="mb-3 text-sm text-secondary">
            {buttonIds.length > 1 ? 'Pick one. ' : ''}It copies a prompt for you to paste into {agentLabel}.
          </p>
        )}
        {list}
        {progress}
      </>
    );
  }
  return (
    <div data-testid="onboarding-prompt-copied">
      <p className="text-sm font-medium text-heading">
        {copiedLabel ? `Copied “${copiedLabel}”.` : 'Prompt copied.'} Paste it into {agentLabel}.
      </p>
      <p role="status" className="mt-2 flex items-center gap-2 text-sm text-muted">
        <span aria-hidden="true" className="h-2 w-2 flex-none rounded-full bg-edge-strong motion-safe:animate-pulse" />
        {specRef ? 'Waiting for the spec to move on. This updates by itself.' : 'Waiting for your first spec. This updates by itself.'}
      </p>
      {progress}
      <details className="mt-4 text-sm">
        <summary className="cursor-pointer text-secondary hover:text-primary">
          {buttonIds.length > 1 ? 'Copy it again, or pick a different one' : 'Copy it again'}
        </summary>
        <div className="mt-3">{list}</div>
      </details>
    </div>
  );
}

// Where the spec card sends them, in words that say why (the move itself is the person's
// button on the spec page, never the agent's).
/** How the move is made on the spec page, which no button there spells out. */
const SPEC_HOW: Partial<Record<string, string>> = {
  close_spec: 'On the spec page, click Done in the phase bar, then Yes.',
};

const SPEC_CTA: Partial<Record<string, (handle: string) => string>> = {
  close_spec: (h) => `Open ${h} to close it`,
};

function SpecCard({ specRef, state, actionLabel }: ActionPanelProps & { specRef: string }) {
  const spec = state?.facts.specs.find((s) => s.ref === specRef);
  if (!spec) return null;
  const handle = spec.ref.split('/').pop()!;
  const decisions = spec.waitingDecisionRefs.length;
  // Before build nothing is meant to pass yet: count what is written, not what is green.
  const building = spec.phase === 'build' || spec.phase === 'verify' || spec.phase === 'done';
  const cta = (actionLabel && SPEC_CTA[actionLabel]?.(handle)) ?? `Open ${handle}`;
  return (
    <article data-testid="onboarding-spec-card" className="space-y-2">
      <p className="text-xs text-muted">
        {handle} · {spec.phase}
      </p>
      <h3 className="text-base font-semibold text-heading">{spec.title}</h3>
      <ul className="space-y-0.5 text-sm text-secondary">
        {spec.phase === 'build' && spec.tasksTotal !== undefined ? (
          <li>
            {spec.tasksTotal === 0
              ? 'No tasks yet'
              : spec.tasksDone === spec.tasksTotal
                ? `All ${spec.tasksTotal} tasks done`
                : `${spec.tasksDone ?? 0} of ${spec.tasksTotal} tasks done`}
          </li>
        ) : (
          <li>{decisions === 0 ? 'All decisions answered' : `${decisions} decision${decisions === 1 ? '' : 's'} to answer`}</li>
        )}
        <li>
          {spec.acsTotal === 0
            ? 'No acceptance criteria yet'
            : building
              ? `${spec.acsPassing} of ${spec.acsTotal} acceptance criteria passing`
              : `${spec.acsTotal} acceptance criteri${spec.acsTotal === 1 ? 'on' : 'a'} written`}
        </li>
        {spec.phase === 'verify' && <li>QA report: {spec.hasQaReport ? 'written' : 'not yet'}</li>}
      </ul>
      <Link
        to={`/${spec.ref}`}
        className="mt-1 inline-flex rounded-lg bg-btn-primary px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-btn-primary-hover"
      >
        {cta}
        <span aria-hidden="true">&nbsp;→</span>
      </Link>
      {actionLabel && SPEC_HOW[actionLabel] && <p className="text-xs text-muted">{SPEC_HOW[actionLabel]}</p>}
    </article>
  );
}

function DecisionCard({ decisionRef, state, onAnswer }: ActionPanelProps & { decisionRef: string }) {
  const decision = state?.decisions.find((d) => d.ref === decisionRef);
  const [answer, setAnswer] = useState('');
  const fieldId = useId();
  if (!decision) return null;
  const handle = decision.ref.split('/').pop();
  const spec = state?.facts.specs.find((s) => s.ref === decision.specRef);
  const specHandle = decision.specRef.split('/').pop();
  return (
    <article data-testid="onboarding-decision" className="space-y-2">
      {/* Say where the question comes from, and let them open it: a first spec deserves a look. */}
      <p className="text-xs text-muted">
        A question on{' '}
        <Link to={`/${decision.specRef}`} className="font-medium text-accent hover:underline">
          {specHandle}
          {spec ? ` · ${spec.title}` : ''}
        </Link>
      </p>
      <h3 className="text-base font-semibold text-heading">
        {decision.title} <span className="font-normal text-muted">({handle})</span>
      </h3>
      {decision.options.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {decision.options.map((option) => (
            <Button key={option} type="button" variant="secondary" size="sm" onClick={() => onAnswer(decision.ref, option)}>
              {option}
            </Button>
          ))}
        </div>
      )}
      <form
        className="flex flex-col gap-2 sm:flex-row"
        onSubmit={(e) => {
          e.preventDefault();
          const text = answer.trim();
          if (!text) return;
          onAnswer(decision.ref, text);
          setAnswer('');
        }}
      >
        <label htmlFor={fieldId} className="sr-only">
          Your answer
        </label>
        <input
          id={fieldId}
          type="text"
          placeholder={decision.options.length > 0 ? 'Or write your own answer' : 'Your answer'}
          value={answer}
          maxLength={500}
          onChange={(e) => setAnswer(e.target.value)}
          className="min-w-0 flex-1 rounded-md border border-edge bg-input px-2.5 py-1.5 text-sm text-primary"
        />
        <Button type="submit" size="sm" disabled={!answer.trim()}>
          Answer
        </Button>
      </form>
      <p className="text-xs text-muted">You confirm before anything is recorded.</p>
    </article>
  );
}

function InviteCard({ namespace, memex, orgName }: ActionPanelProps) {
  const [open, setOpen] = useState(false);
  if (!orgName) {
    return <p className="text-sm text-secondary">Only you can see this Memex. Invite people from a shared Memex.</p>;
  }
  return (
    <div data-testid="onboarding-invite">
      <Button type="button" onClick={() => setOpen(true)}>
        Invite a teammate
      </Button>
      {open && <InviteMembersDialog namespaceSlug={namespace} memexSlug={memex} orgName={orgName} onClose={() => setOpen(false)} />}
    </div>
  );
}
