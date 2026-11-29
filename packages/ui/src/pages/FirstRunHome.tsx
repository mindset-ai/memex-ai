// spec-631: Home in the new experience, now called Getting Started. spec-634 issue-11 lays it
// out as a guided checklist: choose a goal, connect the coding agent, paste the prompt. One
// step is open at a time; a finished step folds to a tick and a summary.
//
// spec-634 issue-13: an invited person gets the `invited` variant: connect, then a prompt to
// work in the Memex they joined. Their team has set the direction, so there is no goal step.
// issue-12: once Getting Started is no longer someone's landing, it offers "Hide Getting
// Started", stored per person on the server.
//
// spec-652: step 1 offers four things to ask the agent for first. Choosing one keeps step 1
// open to show the sentence the person will say, what they get, and the full prompt folded
// away; Continue moves on. "Build a Spec" names the Memex's newest open Spec.
//
// The goal stays in this component's state. In particular, words typed under "Something
// else" are used to build the prompt on this page and go nowhere else.

import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  HOME_CUSTOM_GOAL_MAX_LENGTH,
  HOME_GOALS,
  boundCustomGoal,
  homeGoalCopy,
  homeGoalPrompt,
  invitedHomePrompt,
  type FirstAgentResult,
  type HomeGoalId,
  type HomeGoalSpec,
  type HomeListedGoalId,
} from '@memex/shared';
import { hideGettingStartedApi } from '../api/auth';
import { emailSetupSteps, fetchNewestOpenSpec, type SetupEmailResult } from '../api/firstRunHome';
import { useAuth } from '../components/AuthContext';
import { useMemexFeatures } from '../components/features/MemexFeatures';
import type { GettingStartedVariant } from '../components/features/useFirstRun';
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

type StepNumber = 1 | 2 | 3;

function Tick() {
  return (
    <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.25">
      <path d="M3.5 8.5l3 3 6-7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * spec-634 issue-11: one step of the checklist. Open, it shows its body; finished, it folds
 * to a tick and a one-line summary; not reached yet, it shows only its title.
 */
function Step({
  number,
  title,
  open,
  done,
  summary,
  summaryAction,
  headingRef,
  children,
}: {
  number: StepNumber;
  title: string;
  open: boolean;
  done: boolean;
  summary?: ReactNode;
  summaryAction?: ReactNode;
  headingRef: (node: HTMLHeadingElement | null) => void;
  children?: ReactNode;
}) {
  const headingId = useId();
  const state = open ? 'open' : done ? 'done' : 'todo';
  return (
    <li>
      <section
        aria-labelledby={headingId}
        aria-current={open ? 'step' : undefined}
        data-testid={`home-step-${number}`}
        data-state={state}
        className={`rounded-lg border px-4 sm:px-5 ${open ? 'border-accent ring-1 ring-accent bg-panel py-4 sm:py-5' : 'border-edge-subtle bg-surface/40 py-3'}`}
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span
            aria-hidden="true"
            className={`flex h-6 w-6 flex-none items-center justify-center rounded-full text-xs font-semibold ${
              done
                ? 'bg-status-success-bg text-status-success-text'
                : open
                  ? 'bg-btn-primary text-white'
                  : 'bg-card-hover text-muted'
            }`}
          >
            {done ? <Tick /> : number}
          </span>
          <h3
            id={headingId}
            ref={headingRef}
            tabIndex={-1}
            className={`min-w-0 text-sm font-semibold focus:outline-hidden ${
              open || done ? 'text-heading' : 'text-muted'
            } ${open ? 'flex-1' : ''}`}
          >
            {title}
          </h3>
          <span className="sr-only">{done ? 'Done' : open ? 'Current step' : 'Not started'}</span>
          {!open && summary && (
            // On a phone the summary takes its own line under the title, so it is not cut short.
            <span className="flex w-full min-w-0 items-center gap-2 pl-9 text-sm text-secondary sm:w-auto sm:flex-1 sm:pl-0">
              <span role="status" className="min-w-0 truncate" data-testid="home-step-summary">
                {summary}
              </span>
              {summaryAction}
            </span>
          )}
        </div>
        {open && children}
      </section>
    </li>
  );
}

function QuietButton({ children, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...props}
      className="flex-none font-medium text-accent hover:underline disabled:opacity-50"
    >
      {children}
    </button>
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

const LISTED_GOALS = HOME_GOALS.filter(
  (goal): goal is (typeof HOME_GOALS)[number] & { id: HomeListedGoalId } => goal.id !== 'custom',
);

const isListedGoal = (id: HomeGoalId | null): id is HomeListedGoalId => id !== null && id !== 'custom';

/** spec-652: the sentence to say, with each `[bracket]` marked as the person's to fill in. */
function SayLine({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\[[^\]]+\])/).map((part, index) =>
        part.startsWith('[') && part.endsWith(']') ? (
          <mark key={index} className="rounded-sm bg-status-warning-bg px-0.5 text-status-warning-text">
            {part}
          </mark>
        ) : (
          <span key={index}>{part}</span>
        ),
      )}
    </>
  );
}

/** spec-652: what the chosen goal asks of the agent: You'll say, You get, and the full prompt. */
function GoalDetail({
  say,
  gets,
  prompt,
  onContinue,
}: {
  say: string;
  gets: string;
  prompt: string | null;
  onContinue: () => void;
}) {
  return (
    <div className="mt-3 space-y-3 border-t border-edge-subtle pt-3" data-testid="home-goal-detail">
      <div className="grid gap-1 sm:grid-cols-[6rem_1fr] sm:items-baseline sm:gap-3">
        <span className="text-xs font-medium uppercase tracking-wide text-muted">You'll say</span>
        <p className="min-w-0 break-words rounded-md bg-surface px-2.5 py-1.5 font-mono text-sm text-primary" data-testid="home-goal-say">
          <SayLine text={say} />
        </p>
      </div>
      <div className="grid gap-1 sm:grid-cols-[6rem_1fr] sm:items-baseline sm:gap-3">
        <span className="text-xs font-medium uppercase tracking-wide text-muted">You get</span>
        <p className="min-w-0 text-sm text-status-success-text" data-testid="home-goal-gets">
          {gets}
        </p>
      </div>
      {prompt && (
        <details className="rounded-md border border-edge-subtle bg-surface" data-testid="home-goal-full-prompt">
          <summary className="cursor-pointer px-3 py-2 text-sm font-medium text-accent">Show the full prompt</summary>
          <p className="max-h-56 overflow-y-auto whitespace-pre-wrap break-words px-3 pb-3 font-mono text-xs text-primary">
            {prompt}
          </p>
        </details>
      )}
      <div>
        <Button type="button" onClick={onContinue}>
          Continue
        </Button>
      </div>
    </div>
  );
}

/** spec-634 issue-12: removes Getting Started for this person, everywhere, then opens Specs. */
function HideGettingStarted() {
  const { token, updateSession } = useAuth();
  const navigate = useNavigate();
  const [state, setState] = useState<'idle' | 'hiding' | 'failed'>('idle');
  const hide = async () => {
    setState('hiding');
    try {
      const session = await hideGettingStartedApi(token ?? null);
      updateSession(session);
      navigate(tenantPath('/specs'), { replace: true });
    } catch {
      setState('failed');
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <QuietButton onClick={() => void hide()} disabled={state === 'hiding'} data-testid="hide-getting-started">
        {state === 'hiding' ? 'Hiding…' : 'Hide Getting Started'}
      </QuietButton>
      {state === 'failed' && (
        <span role="status" className="text-muted">
          We couldn't hide it. Try again.
        </span>
      )}
    </div>
  );
}

export function FirstRunHome({ variant = 'full' }: { variant?: GettingStartedVariant }) {
  const { state, namespace, memex } = useMemexFeatures();
  const { session } = useAuth();
  const invited = variant === 'invited';
  // spec-633: someone back in the Memex they kept is told their work is still there.
  const backInTheirMemex =
    session?.user.experience === 'returning' &&
    session.memberships?.some(
      (m) => m.slug === namespace && m.memexSlug === memex && m.kind === 'personal',
    );
  const { track } = useTelemetry(true);
  const [goalId, setGoalId] = useState<HomeGoalId | null>(null);
  // The words in the "something else" field, and the words chosen with "Use this". Keeping
  // them apart means reopening step 1 to edit the field never changes the prompt by itself.
  const [customDraft, setCustomDraft] = useState('');
  const [customGoal, setCustomGoal] = useState('');
  const [clientId, setClientId] = useState<AgentClientId>('claude-code');
  const [emailing, setEmailing] = useState(false);
  const [emailResult, setEmailResult] = useState<SetupEmailResult | null>(null);
  // spec-652 dec-2: the Spec "Build a Spec" names, or null for the plan-first state.
  const [buildSpec, setBuildSpec] = useState<HomeGoalSpec | null>(null);
  // An invited person's team may have results already; none of them is this person's.
  const hasResult = !invited && !!state?.firstAgentResultAt;
  const connection = useAgentConnection(!hasResult);
  const connected = hasResult || connection === true;
  const customFieldId = useId();

  // spec-634 issue-11: one step open at a time.
  const [openStep, setOpenStep] = useState<StepNumber>(hasResult ? 3 : invited ? 2 : 1);
  // Whether this visit saw the agent not yet connected, so the summary can name the agent.
  const [sawWaiting, setSawWaiting] = useState(false);
  const headings = useRef<Partial<Record<StepNumber, HTMLHeadingElement | null>>>({});
  const focusOpened = useRef(false);

  const openTo = (step: StepNumber, focus = true) => {
    if (step === openStep) {
      if (focus) headings.current[step]?.focus();
      return;
    }
    focusOpened.current = focus;
    setOpenStep(step);
  };

  // Focus follows the step that opened, so keyboard and screen-reader users land on it.
  useEffect(() => {
    if (!focusOpened.current) return;
    focusOpened.current = false;
    headings.current[openStep]?.focus();
  }, [openStep]);

  useEffect(() => {
    if (connection === false) setSawWaiting(true);
  }, [connection]);

  // The agent connected while the person was on step 2: move them on to the prompt, and
  // take the focus along only if it was inside the step that just folded.
  // Only the moment of connecting moves people on, so a person who reopens step 2 after
  // connecting can stay there.
  const wasConnected = useRef(connected);
  useEffect(() => {
    const justConnected = connected && !wasConnected.current;
    wasConnected.current = connected;
    if (!justConnected || openStep !== 2) return;
    const section = headings.current[2]?.closest('section');
    focusOpened.current = !!section && section.contains(document.activeElement);
    setOpenStep(3);
  }, [connected, openStep]);

  useEffect(() => {
    if (hasResult) setOpenStep(3);
  }, [hasResult]);

  // spec-652: read again when the first result arrives, which is often the Spec to build.
  useEffect(() => {
    if (invited) return;
    let alive = true;
    void fetchNewestOpenSpec().then((spec) => {
      if (alive) setBuildSpec(spec);
    });
    return () => {
      alive = false;
    };
  }, [invited, state?.firstAgentResultAt]);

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
  const prompt = !memexTarget
    ? null
    : invited
      ? invitedHomePrompt(memexTarget)
      : goalId
        ? homeGoalPrompt(goalId, memexTarget, customGoal, buildSpec)
        : null;
  // Whatever the prompt needs before it can be shown: a goal, or for an invited person nothing.
  const ready = invited || goalId !== null;
  // The invited page has no goal step, so its steps are numbered from 1.
  const shown = (step: StepNumber): StepNumber => (invited ? ((step - 1) as StepNumber) : step);
  const result = hasResult ? resultLink(state?.firstAgentResult) : null;
  const goalSummary =
    goalId === 'custom' ? boundCustomGoal(customGoal) : HOME_GOALS.find((goal) => goal.id === goalId)?.label;

  const goNext = () => openTo(connected ? 3 : 2);
  const selectGoal = (id: HomeGoalId) => {
    if (id !== goalId) {
      setGoalId(id);
      track('home.goal_selected', { goal_category: id });
    }
  };
  // spec-652: a listed goal stays on step 1 to show what it asks; a typed one moves on.
  const chooseGoal = (id: HomeGoalId) => {
    selectGoal(id);
    if (id === 'custom') goNext();
  };
  const chosenCopy = isListedGoal(goalId) ? homeGoalCopy(goalId, buildSpec) : null;
  const chooseCustomGoal = (event: FormEvent) => {
    event.preventDefault();
    if (!boundCustomGoal(customDraft)) return;
    setCustomGoal(customDraft);
    chooseGoal('custom');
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
  const headingRef = (step: StepNumber) => (node: HTMLHeadingElement | null) => {
    headings.current[step] = node;
  };

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-6" data-testid="first-run-home">
      <PageHeader title="Getting Started" />

      {backInTheirMemex && (
        <p className="mb-2 text-sm text-secondary" data-testid="home-welcome-back">
          Welcome back. Everything you made is still here.{' '}
          <Link to={tenantPath('/specs')} className="font-medium text-accent hover:underline">
            Open your Specs
          </Link>
        </p>
      )}
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="text-sm text-secondary">
          {invited
            ? 'Connect your coding agent, then start working in this Memex.'
            : hasResult
              ? 'You are set up. Keep these steps for another machine or agent.'
              : 'Three steps to your first result.'}
        </p>
        {(invited || hasResult) && <HideGettingStarted />}
      </div>

      <ol className="mt-4 space-y-3" aria-label="Getting started steps">
        {!invited && (
        <Step
          number={1}
          title="What should your agent do first?"
          open={openStep === 1}
          done={goalId !== null || hasResult}
          headingRef={headingRef(1)}
          summary={goalSummary ?? (hasResult ? 'Choose what your agent does next' : undefined)}
          summaryAction={
            goalSummary ? (
              <QuietButton aria-label="Change your goal" onClick={() => openTo(1)}>
                Change
              </QuietButton>
            ) : hasResult ? (
              // spec-652: after the first result, the goals stay reachable, so the person
              // comes back to Build a Spec once the Memex has a Spec in it.
              <QuietButton aria-label="Show the goals" onClick={() => openTo(1)}>
                Show goals
              </QuietButton>
            ) : undefined
          }
        >
          <p className="mt-1 text-sm text-secondary">
            Pick one. We'll write the prompt for step 3.
          </p>
          <ul className="mt-3 grid gap-2 sm:grid-cols-2">
            {LISTED_GOALS.map((goal) => {
              const selected = goal.id === goalId;
              const copy = homeGoalCopy(goal.id, buildSpec);
              return (
                <li key={goal.id}>
                  <button
                    type="button"
                    aria-pressed={selected}
                    onClick={() => chooseGoal(goal.id)}
                    className={`flex h-full w-full flex-col items-start rounded-lg border p-3 text-left transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent ${
                      selected ? 'border-accent bg-accent/10' : 'border-edge-subtle bg-surface hover:border-edge'
                    }`}
                  >
                    <span className="text-sm font-medium text-primary">
                      {goal.label}
                      {goal.id === 'build' && (
                        // Plan, then Build: the pair Memex depends on.
                        <span
                          aria-hidden="true"
                          className="ml-1.5 rounded-sm bg-accent/10 px-1 py-0.5 align-middle text-[10px] font-medium uppercase tracking-wide text-accent"
                        >
                          then
                        </span>
                      )}
                    </span>
                    <span className="mt-0.5 text-xs text-secondary" data-testid={`home-goal-${goal.id}-description`}>
                      {copy.description}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {chosenCopy && (
            <GoalDetail say={chosenCopy.say} gets={chosenCopy.gets} prompt={prompt} onContinue={goNext} />
          )}
          <form onSubmit={chooseCustomGoal} className="mt-3">
            <label htmlFor={customFieldId} className="mb-1 block text-xs text-secondary">
              Or describe something else
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                id={customFieldId}
                type="text"
                autoComplete="off"
                value={customDraft}
                maxLength={HOME_CUSTOM_GOAL_MAX_LENGTH}
                onChange={(event) => setCustomDraft(event.target.value)}
                className={`min-w-0 flex-1 rounded-md border bg-input px-2.5 py-1.5 text-sm text-primary focus:border-accent focus:outline-hidden ${
                  goalId === 'custom' ? 'border-accent' : 'border-edge'
                }`}
              />
              <Button type="submit" disabled={!boundCustomGoal(customDraft)} className="flex-none">
                Use this
              </Button>
            </div>
          </form>
        </Step>
        )}

        <Step
          number={shown(2)}
          title="Connect your coding agent"
          open={openStep === 2}
          done={connected}
          headingRef={headingRef(2)}
          summary={
            connected
              ? sawWaiting
                ? `${route.label} connected`
                : 'Connected'
              : ready
                ? 'Not connected yet'
                : undefined
          }
          summaryAction={
            ready && openStep !== 2 ? (
              <QuietButton aria-label="Show the connect steps again" onClick={() => openTo(2)}>
                Show steps
              </QuietButton>
            ) : undefined
          }
        >
          {/* Still shown in the render where the connection arrives, so the effect above can
              see the focus was inside this step before the step folds. Also shown when a
              connected person reopens this step. */}
          {(connection === false || sawWaiting || connected) && (
            <>
              {/* The agent is chosen first, because every instruction below depends on it. */}
              <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-secondary">
                <label htmlFor="home-agent">Your coding agent</label>
                <select
                  id="home-agent"
                  value={clientId}
                  onChange={(event) => chooseClient(event.target.value as AgentClientId)}
                  className="min-w-0 rounded-md border border-edge bg-input px-2 py-1 text-sm text-primary"
                >
                  {routes.map((candidate) => (
                    <option key={candidate.id} value={candidate.id}>
                      {candidate.label}
                    </option>
                  ))}
                </select>
              </div>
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
                <InstallDetails
                  route={route}
                  onInstall={(action) => track('connect.install_action', { client: route.id, action, surface: SURFACE })}
                  onChooseInstead={chooseClient}
                />
              </div>
            </>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            <StepStatus done={connected}>
              {connected ? 'Connected' : connection === null ? 'Checking connection' : 'Waiting for connection'}
            </StepStatus>
            <span aria-hidden="true" className="text-muted">
              ·
            </span>
            <QuietButton onClick={() => openTo(3)}>
              {connected ? 'Show the prompt' : "I've connected, show the prompt"}
            </QuietButton>
          </div>
        </Step>

        <Step
          number={shown(3)}
          title="Paste this prompt into your agent"
          open={openStep === 3}
          done={hasResult}
          headingRef={headingRef(3)}
          summary={hasResult ? 'First result ready' : ready && connected ? 'Prompt ready' : undefined}
          summaryAction={
            !hasResult && ready && openStep !== 3 && (connected || openStep !== 2) ? (
              <QuietButton aria-label="Show the prompt again" onClick={() => openTo(3)}>
                Show prompt
              </QuietButton>
            ) : undefined
          }
        >
          {result && (
            <div className="mt-2 space-y-2">
              <StepStatus done>Your first result is ready</StepStatus>
              <p className="text-sm">
                <Link to={result.to} className="font-medium text-accent hover:underline" data-testid="home-first-result">
                  {result.label}
                </Link>
              </p>
            </div>
          )}
          {/* spec-652: after the first result, a goal chosen again still gets its prompt here. */}
          {(!result || prompt) && (
            <>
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
                  <span data-testid="home-prompt">{prompt ?? 'Choose a goal above'}</span>
                </BlockRow>
              </div>
              {!invited && !result && (
                <div className="mt-3">
                  <StepStatus done={false}>Waiting for your first result</StepStatus>
                </div>
              )}
            </>
          )}
        </Step>
      </ol>

      {!hasResult && (
        <div className="mt-5 space-y-2 text-sm text-secondary">
          {!invited && (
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
          )}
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
