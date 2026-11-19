// spec-631: Home in the new experience. One decision, then two steps that happen in the
// person's coding agent, each reporting its own progress.
//
// The goal stays in this component's state. In particular, words typed under "Something
// else" are used to build the prompt on this page and go nowhere else.

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  HOME_CUSTOM_GOAL_MAX_LENGTH,
  HOME_GOALS,
  homeGoalPrompt,
  type FirstAgentResult,
  type HomeGoalId,
} from '@memex/shared';
import { emailSetupSteps, type SetupEmailResult } from '../api/firstRunHome';
import { useAuth } from '../components/AuthContext';
import { useMemexFeatures } from '../components/features/MemexFeatures';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/ui';
import { useAgentConnection } from '../hooks/useAgentConnection';
import { useTelemetry } from '../hooks/useTelemetry';
import {
  agentInstallRoutes,
  installBase,
  mcpUrl,
  type AgentClientId,
  type AgentInstallAction,
  type AgentInstallRoute,
} from '../utils/mcpUrl';
import { buildTenantUrl, tenantPath } from '../utils/tenantUrl';

const SURFACE = 'home';
const COPIED_MS = 2000;

const CODING_AGENTS = [
  { label: 'Claude Code', href: 'https://claude.com/product/claude-code' },
  { label: 'Cursor', href: 'https://cursor.com' },
  { label: 'VS Code', href: 'https://code.visualstudio.com' },
];

function resultLink(result: FirstAgentResult | undefined): { to: string; label: string } {
  switch (result?.docType) {
    case 'standard':
      return { to: tenantPath('/standards'), label: 'Open your Standards' };
    case 'skill':
      return { to: tenantPath(`/skills/${result.handle}`), label: 'Open your Skill' };
    case 'spec':
      return { to: tenantPath(`/specs/${result.handle}`), label: 'Open your Spec' };
    case undefined:
      return { to: tenantPath('/specs'), label: 'Open your Specs' };
    default:
      return { to: tenantPath(`/docs/${result!.handle}`), label: 'Open your document' };
  }
}

function StepStatus({ done, children }: { done: boolean; children: ReactNode }) {
  return (
    <span
      role="status"
      className={`inline-flex items-center gap-1.5 text-xs font-medium ${
        done ? 'text-status-success-text' : 'text-muted'
      }`}
    >
      <span
        aria-hidden="true"
        className={`h-2 w-2 flex-none rounded-full ${
          done ? 'bg-status-success-text' : 'bg-edge-strong motion-safe:animate-pulse'
        }`}
      />
      {children}
    </span>
  );
}

function CopyAction({
  text,
  label,
  name,
  disabled,
  onCopied,
}: {
  text: string;
  label: string;
  name: string;
  disabled?: boolean;
  onCopied: () => void;
}) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = async () => {
    window.clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
      onCopied();
    } catch {
      setState('failed');
    }
    timer.current = window.setTimeout(() => setState('idle'), COPIED_MS);
  };

  return (
    <Button type="button" onClick={() => void copy()} disabled={disabled} aria-label={name} className="flex-none">
      <span aria-live="polite">
        {state === 'copied' ? 'Copied' : state === 'failed' ? 'Select and copy' : label}
      </span>
    </Button>
  );
}

function Step({
  number,
  title,
  status,
  emphasised,
  children,
}: {
  number: number;
  title: string;
  status: ReactNode;
  emphasised: boolean;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      data-testid={`home-step-${number}`}
      className={`rounded-lg border p-4 sm:p-5 ${
        emphasised ? 'border-edge bg-panel' : 'border-edge-subtle bg-surface/40'
      }`}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span
          aria-hidden="true"
          className={`flex h-6 w-6 flex-none items-center justify-center rounded-full text-xs font-semibold ${
            emphasised ? 'bg-btn-primary text-white' : 'bg-card-hover text-secondary'
          }`}
        >
          {number}
        </span>
        <h3 id={headingId} className="min-w-0 flex-1 text-sm font-semibold text-heading">
          {title}
        </h3>
        {status}
      </div>
      {children}
    </section>
  );
}

function BlockRow({ literal, children, action }: { literal: boolean; children: ReactNode; action: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 p-3 sm:flex-row sm:items-start">
      <div
        className={`min-w-0 flex-1 max-h-56 overflow-y-auto whitespace-pre-wrap break-words text-sm ${
          literal ? 'font-mono text-primary' : 'text-secondary'
        }`}
      >
        {children}
      </div>
      {action}
    </div>
  );
}

type InstallActionKind = 'copy_command' | 'one_click';

function InstallAction({
  route,
  action,
  onInstall,
}: {
  route: AgentInstallRoute;
  action: AgentInstallAction;
  onInstall: (action: InstallActionKind) => void;
}) {
  if (action.kind === 'copy') {
    return (
      <CopyAction
        text={action.text}
        label={action.label}
        name={`Copy the ${route.label} install ${route.id === 'other' ? 'URL' : 'command'}`}
        onCopied={() => onInstall('copy_command')}
      />
    );
  }
  return (
    <a
      href={action.href}
      target={action.href.startsWith('https:') ? '_blank' : undefined}
      rel="noopener noreferrer"
      onClick={() => onInstall('one_click')}
      className="flex-none rounded-lg bg-btn-primary px-3 py-1.5 text-center text-sm font-medium text-white transition-colors hover:bg-btn-primary-hover"
    >
      {action.label}
    </a>
  );
}

/** spec-634: one agent's install step: ordered instruction, one primary action, a fallback. */
function InstallDetails({
  route,
  onInstall,
  onChooseInstead,
}: {
  route: AgentInstallRoute;
  onInstall: (action: InstallActionKind) => void;
  onChooseInstead: (id: AgentClientId) => void;
}) {
  const instead = route.instead ?? null;
  return (
    <>
      {route.primary && (
        <BlockRow
          literal={route.primary.literal}
          action={<InstallAction key={route.id} route={route} action={route.primary.action} onInstall={onInstall} />}
        >
          <span data-testid="home-install-block">{route.primary.block}</span>
        </BlockRow>
      )}
      {route.fields?.map((field) => (
        <div key={field.label} className="border-t border-edge-subtle">
          <BlockRow
            literal
            action={<CopyAction text={field.value} label="Copy" name={field.name} onCopied={() => onInstall('copy_command')} />}
          >
            <span className="mr-2 font-sans text-xs text-muted">{field.label}</span>
            {field.value}
          </BlockRow>
        </div>
      ))}
      {route.fallback && (
        <div className="border-t border-edge-subtle" data-testid="home-install-fallback">
          <p className="px-3 pt-3 text-xs text-secondary">{route.fallback.instruction}</p>
          <BlockRow
            literal
            action={
              <CopyAction
                text={route.fallback.text}
                label="Copy"
                name={`Copy the ${route.label} configuration`}
                onCopied={() => onInstall('copy_command')}
              />
            }
          >
            {route.fallback.text}
          </BlockRow>
        </div>
      )}
      {instead && (
        <div className="p-3">
          <Button type="button" onClick={() => onChooseInstead(instead)}>
            Use Claude Code instead
          </Button>
        </div>
      )}
    </>
  );
}

const EMAIL_RESULT: Record<SetupEmailResult, string> = {
  sent: 'Sent. Check your inbox.',
  limited: "You've asked for this a few times. Try again later.",
  failed: "We couldn't send that. Try again.",
};

export function FirstRunHome() {
  const { state, namespace, memex } = useMemexFeatures();
  const { session } = useAuth();
  // spec-633: someone back in the Memex they kept is told their work is still there.
  const backInTheirMemex =
    session?.user.experience === 'returning' &&
    session.memberships?.some(
      (m) => m.slug === namespace && m.memexSlug === memex && m.kind === 'personal',
    );
  const { track } = useTelemetry(true);
  const [goalId, setGoalId] = useState<HomeGoalId | null>(null);
  const [customGoal, setCustomGoal] = useState('');
  const [clientId, setClientId] = useState<AgentClientId>('claude-code');
  const [emailing, setEmailing] = useState(false);
  const [emailResult, setEmailResult] = useState<SetupEmailResult | null>(null);
  const hasResult = !!state?.firstAgentResultAt;
  const connection = useAgentConnection(!hasResult);
  const connected = hasResult || connection === true;
  const customFieldId = useId();

  const viewed = useRef(false);
  useEffect(() => {
    if (viewed.current) return;
    viewed.current = true;
    track('home.viewed');
  }, [track]);

  const routes = agentInstallRoutes(mcpUrl, installBase);
  const route = routes.find((candidate) => candidate.id === clientId) ?? routes[0]!;
  // spec-634: the prompt names the Memex this page is showing, so it follows a rename.
  const memexTarget =
    namespace && memex ? { ref: `${namespace}/${memex}`, url: buildTenantUrl(namespace, memex) } : null;
  const prompt = goalId && memexTarget ? homeGoalPrompt(goalId, memexTarget, customGoal) : null;
  const result = hasResult ? resultLink(state?.firstAgentResult) : null;

  const chooseGoal = (id: HomeGoalId) => {
    if (id === goalId) return;
    setGoalId(id);
    track('home.goal_selected', { goal_category: id });
  };
  const chooseClient = (id: AgentClientId) => {
    setClientId(id);
    track('connect.client_selected', { client: id, surface: SURFACE });
  };
  const sendEmail = async () => {
    setEmailing(true);
    setEmailResult(null);
    setEmailResult(await emailSetupSteps(goalId));
    setEmailing(false);
  };

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-6" data-testid="first-run-home">
      <PageHeader title="Getting Started" />

      {backInTheirMemex && (
        <p className="mt-2 text-sm text-secondary" data-testid="home-welcome-back">
          Welcome back. Everything you made is still here.{' '}
          <Link to={tenantPath('/specs')} className="font-medium text-accent hover:underline">
            Open your Specs
          </Link>
        </p>
      )}

      <h2 className="mt-4 text-xl font-semibold text-heading">What do you want to achieve?</h2>
      <p className="mt-1 text-sm text-secondary">
        Choose one and we'll prepare the next steps for your coding agent.
      </p>

      <div role="radiogroup" aria-label="What do you want to achieve?" className="mt-4 grid gap-2 sm:grid-cols-2">
        {HOME_GOALS.map((goal) => {
          const selected = goal.id === goalId;
          return (
            <div
              key={goal.id}
              className={`rounded-lg border transition-colors focus-within:ring-2 focus-within:ring-accent ${
                goal.id === 'custom' ? 'sm:col-span-2' : ''
              } ${selected ? 'border-accent bg-accent/10' : 'border-edge-subtle bg-panel hover:border-edge'}`}
            >
              <label className="flex cursor-pointer items-start gap-2.5 p-3">
                <input
                  type="radio"
                  name="home-goal"
                  value={goal.id}
                  checked={selected}
                  onChange={() => chooseGoal(goal.id)}
                  className="mt-0.5 accent-accent"
                />
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-primary">{goal.label}</span>
                  {goal.description && (
                    <span className="mt-0.5 block text-xs text-secondary">{goal.description}</span>
                  )}
                </span>
              </label>
              {goal.id === 'custom' && selected && (
                <div className="px-3 pb-3">
                  <label htmlFor={customFieldId} className="mb-1 block text-xs text-secondary">
                    Describe what you want to achieve
                  </label>
                  <input
                    id={customFieldId}
                    type="text"
                    autoFocus
                    autoComplete="off"
                    value={customGoal}
                    maxLength={HOME_CUSTOM_GOAL_MAX_LENGTH}
                    onChange={(event) => setCustomGoal(event.target.value)}
                    className="w-full rounded-md border border-edge bg-input px-2.5 py-1.5 text-sm text-primary focus:border-accent focus:outline-hidden"
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="mt-6 space-y-3">
        <Step
          number={1}
          title="Install Memex in your agent"
          emphasised={!connected}
          status={
            connected ? (
              <StepStatus done>Connected</StepStatus>
            ) : connection === null ? (
              <StepStatus done={false}>Checking connection</StepStatus>
            ) : (
              <StepStatus done={false}>Waiting for connection</StepStatus>
            )
          }
        >
          {connection === false && !connected && (
            <>
              {route.steps.length > 1 ? (
                <ol className="mt-2 list-decimal space-y-0.5 pl-5 text-sm text-secondary" data-testid="home-install-steps">
                  {route.steps.map((text) => (
                    <li key={text}>{text}</li>
                  ))}
                </ol>
              ) : (
                <p className="mt-2 text-sm text-secondary">{route.steps[0]}</p>
              )}
              {route.note && <p className="mt-1 text-sm text-secondary">{route.note}</p>}
              <div className="mt-3 rounded-md border border-edge bg-surface">
                <div className="flex items-center gap-2 border-b border-edge-subtle px-3 py-2">
                  <label htmlFor="home-agent" className="text-xs text-muted">
                    Coding agent
                  </label>
                  <select
                    id="home-agent"
                    value={clientId}
                    onChange={(event) => chooseClient(event.target.value as AgentClientId)}
                    className="min-w-0 rounded-sm border border-edge-subtle bg-input px-1.5 py-1 text-xs text-primary"
                  >
                    {routes.map((candidate) => (
                      <option key={candidate.id} value={candidate.id}>
                        {candidate.label}
                      </option>
                    ))}
                  </select>
                </div>
                <InstallDetails
                  route={route}
                  onInstall={(action) => track('connect.install_action', { client: route.id, action, surface: SURFACE })}
                  onChooseInstead={chooseClient}
                />
              </div>
            </>
          )}
        </Step>

        <Step
          number={2}
          title="Paste this prompt into your agent"
          emphasised={connected && !hasResult}
          status={
            result ? (
              <StepStatus done>Your first result is ready</StepStatus>
            ) : (
              <StepStatus done={false}>Waiting for your first result</StepStatus>
            )
          }
        >
          {result ? (
            <p className="mt-2 text-sm">
              <Link to={result.to} className="font-medium text-accent hover:underline" data-testid="home-first-result">
                {result.label}
              </Link>
            </p>
          ) : (
            <div className="mt-3 rounded-md border border-edge-subtle bg-surface">
              <BlockRow
                literal={!!prompt}
                action={
                  <CopyAction
                    text={prompt ?? ''}
                    label="Copy"
                    name="Copy the prompt"
                    disabled={!prompt}
                    onCopied={() => track('connect.prompt_copied', { client: clientId, surface: SURFACE })}
                  />
                }
              >
                <span data-testid="home-prompt">
                  {prompt ??
                    (goalId === 'custom' ? 'Describe what you want to achieve above' : 'Choose a goal above')}
                </span>
              </BlockRow>
            </div>
          )}
        </Step>
      </div>

      {!hasResult && (
        <div className="mt-5 space-y-2 text-sm text-secondary">
          <p>
            Not at your dev machine?{' '}
            <button
              type="button"
              onClick={() => void sendEmail()}
              disabled={emailing}
              className="font-medium text-accent hover:underline disabled:opacity-50"
            >
              {emailing ? 'Sending…' : 'Email me these steps'}
            </button>
            {emailResult && (
              <span role="status" className="ml-2 text-muted">
                {EMAIL_RESULT[emailResult]}
              </span>
            )}
          </p>
          <details data-testid="home-no-agent">
            <summary className="cursor-pointer">Don't have a coding agent yet?</summary>
            <p className="mt-1 text-secondary">
              Memex works through a coding agent that runs where your code lives. Install one, such as{' '}
              {CODING_AGENTS.map((agent, index) => (
                <span key={agent.href}>
                  {index > 0 && (index === CODING_AGENTS.length - 1 ? ' or ' : ', ')}
                  <a href={agent.href} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">
                    {agent.label}
                  </a>
                </span>
              ))}
              , then come back to these steps.
            </p>
          </details>
        </div>
      )}
    </div>
  );
}
