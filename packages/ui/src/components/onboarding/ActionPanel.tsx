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
const MAX_BUTTONS = HOME_GOALS.length;

const str = (v: unknown, max: number): string | undefined =>
  typeof v === 'string' && v.trim().length > 0 && v.length <= max ? v.trim() : undefined;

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
}

export function ActionPanel(props: ActionPanelProps) {
  const { item } = props;
  return (
    <section aria-label="Next step" data-testid="onboarding-action-panel" className="rounded-lg border border-edge bg-panel p-4">
      {!item ? (
        <p className="text-sm text-muted">Your next step will show here.</p>
      ) : item.kind === 'install' ? (
        <AgentInstallPicker clientId={item.client ?? props.clientId} onChooseClient={props.onChooseClient} onInstall={props.onInstall} />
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
}: ActionPanelProps & { buttonIds: string[]; specRef?: string }) {
  const [customGoal, setCustomGoal] = useState('');
  const fieldId = useId();
  const memexContext = { memexRef: `${namespace}/${memex}`, memexUrl: buildTenantUrl(namespace, memex) };
  const spec = specRef ? state?.facts.specs.find((s) => s.ref === specRef) : undefined;
  const specContext = spec ? specHandoffContext({ handle: spec.ref.split('/').pop()!, title: spec.title }) : null;
  return (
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
                  onCopy={() => onPromptCopied(buttonId, 'custom')}
                />
              </div>
            </li>
          );
        }
        return (
          <li key={buttonId} className="space-y-1">
            {/* The button's label is the Scaffold node's own, the same words route A shows. */}
            <PromptButton
              buttonId={buttonId}
              context={specContext ?? memexContext}
              onCopy={() => onPromptCopied(buttonId, goal)}
            />
            {label?.description && <p className="text-xs text-secondary">{label.description}</p>}
          </li>
        );
      })}
    </ul>
  );
}

function SpecCard({ specRef, state }: ActionPanelProps & { specRef: string }) {
  const spec = state?.facts.specs.find((s) => s.ref === specRef);
  if (!spec) return null;
  const handle = spec.ref.split('/').pop();
  return (
    <article data-testid="onboarding-spec-card" className="space-y-2">
      <p className="text-xs uppercase tracking-wide text-muted">
        {handle} · {spec.phase}
      </p>
      <h3 className="text-base font-semibold text-heading">{spec.title}</h3>
      <ul className="text-sm text-secondary">
        <li>
          {spec.waitingDecisionRefs.length} open decision{spec.waitingDecisionRefs.length === 1 ? '' : 's'}
        </li>
        <li>
          Acceptance criteria: {spec.acsPassing} of {spec.acsTotal} passing
        </li>
        {spec.phase === 'verify' && <li>QA report: {spec.hasQaReport ? 'written' : 'not yet'}</li>}
      </ul>
      <Link to={`/${spec.ref}`} className="inline-block text-sm font-medium text-accent hover:underline">
        Open {handle}
      </Link>
    </article>
  );
}

function DecisionCard({ decisionRef, state, onAnswer }: ActionPanelProps & { decisionRef: string }) {
  const decision = state?.decisions.find((d) => d.ref === decisionRef);
  const [answer, setAnswer] = useState('');
  const fieldId = useId();
  if (!decision) return null;
  const handle = decision.ref.split('/').pop();
  return (
    <article data-testid="onboarding-decision" className="space-y-2">
      <p className="text-xs uppercase tracking-wide text-muted">
        {decision.specRef.split('/').pop()} · {handle}
      </p>
      <h3 className="text-base font-semibold text-heading">{decision.title}</h3>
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
          placeholder="Or write your answer"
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
