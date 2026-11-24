// spec-631: Home in the new experience, now called Getting Started. spec-634 issue-11 lays it
// out as a guided checklist: choose a goal, connect the coding agent, paste the prompt. One
// step is open at a time; a finished step folds to a tick and a summary.
//
// spec-634 issue-13: an invited person gets the `invited` variant: connect, then a prompt to
// work in the Memex they joined. Their team has set the direction, so there is no goal step.
// issue-12: once Getting Started is no longer someone's landing, it offers "Hide Getting
// Started", stored per person on the server.
//
// The goal stays in this component's state. In particular, words typed under "Something
// else" are used to build the prompt on this page and go nowhere else.

import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  HOME_CUSTOM_GOAL_MAX_LENGTH,
  HOME_GOALS,
  boundCustomGoal,
  homeGoalPrompt,
  invitedHomePrompt,
  nextOnboardingStep,
  type FirstAgentResult,
  type HomeGoalId,
  type OnboardingFacts,
  type OnboardingStep,
} from '@memex/shared';
import { hideGettingStartedApi } from '../api/auth';
import { emailSetupSteps, type SetupEmailResult } from '../api/firstRunHome';
import { useAuth } from '../components/AuthContext';
import { useMemexFeatures } from '../components/features/MemexFeatures';
import type { GettingStartedVariant } from '../components/features/useFirstRun';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/ui';
import { useAgentConnection } from '../hooks/useAgentConnection';
import { useTelemetry } from '../hooks/useTelemetry';
import { AgentInstallPicker, BlockRow, CopyAction, installRoute } from '../components/AgentInstallPicker';
import type { AgentClientId } from '../utils/mcpUrl';
import { buildTenantUrl, tenantPath } from '../utils/tenantUrl';

const SURFACE = 'home';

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

type StepNumber = 1 | 2 | 3;

/**
 * spec-643 dec-1: which checklist step the next-step resolver opens. The checklist is laid out
 * goal → connect → prompt, and the open step is the first one whose action the resolver still
 * lists. Once the first result is in, the third step is where it is shown.
 */
function checklistStep(answer: OnboardingStep, hasResult: boolean): StepNumber {
  if (hasResult) return 3;
  const kinds = new Set(answer.actions.map((action) => action.kind));
  if (kinds.has('choose_goal')) return 1;
  if (kinds.has('choose_agent') || kinds.has('install')) return 2;
  return 3;
}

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

const EMAIL_RESULT: Record<SetupEmailResult, string> = {
  sent: 'Sent. Check your inbox.',
  limited: "You've asked for this a few times. Try again later.",
  failed: "We couldn't send that. Try again.",
};

const LISTED_GOALS = HOME_GOALS.filter((goal) => goal.id !== 'custom');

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
  // An invited person's team may have results already; none of them is this person's.
  const hasResult = !invited && !!state?.firstAgentResultAt;
  const connection = useAgentConnection(!hasResult);
  const connected = hasResult || connection === true;
  const customFieldId = useId();

  // spec-643 dec-1: what's next comes from the one next-step resolver, never from this page.
  const facts: OnboardingFacts = {
    mcpConnected: connected,
    mcpToolCalled: false,
    firstAgentResultAt: hasResult ? (state?.firstAgentResultAt ?? null) : null,
    specs: [],
    hasTeammates: false,
    agentChosen: clientId,
    goalChosen: goalId,
    invited,
  };
  const resolvedStep = checklistStep(nextOnboardingStep(facts), hasResult);

  // spec-634 issue-11: one step open at a time.
  const [openStep, setOpenStep] = useState<StepNumber>(resolvedStep);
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

  // The resolver moved on (the agent connected, the first result arrived) while the person
  // was on the step it had opened: follow it, and take the focus along only if it was inside
  // the step that just folded. Only the moment the answer changes moves people on, so a
  // person who reopens an earlier step can stay there; the first result always shows.
  const followed = useRef({ step: resolvedStep, result: hasResult });
  useEffect(() => {
    const previous = followed.current;
    followed.current = { step: resolvedStep, result: hasResult };
    if (resolvedStep === previous.step && hasResult === previous.result) return;
    if (openStep !== previous.step && !hasResult) return;
    const section = headings.current[openStep]?.closest('section');
    focusOpened.current = !!section && section.contains(document.activeElement);
    setOpenStep(resolvedStep);
  }, [resolvedStep, openStep, hasResult]);

  const viewed = useRef(false);
  useEffect(() => {
    if (viewed.current) return;
    viewed.current = true;
    track('home.viewed');
  }, [track]);

  // spec-634: the prompt names the Memex this page is showing, so it follows a rename.
  const memexTarget =
    namespace && memex ? { ref: `${namespace}/${memex}`, url: buildTenantUrl(namespace, memex) } : null;
  const prompt = !memexTarget
    ? null
    : invited
      ? invitedHomePrompt(memexTarget)
      : goalId
        ? homeGoalPrompt(goalId, memexTarget, customGoal)
        : null;
  // Whatever the prompt needs before it can be shown: a goal, or for an invited person nothing.
  const ready = invited || goalId !== null;
  // The invited page has no goal step, so its steps are numbered from 1.
  const shown = (step: StepNumber): StepNumber => (invited ? ((step - 1) as StepNumber) : step);
  const result = hasResult ? resultLink(state?.firstAgentResult) : null;
  const goalSummary =
    goalId === 'custom' ? boundCustomGoal(customGoal) : HOME_GOALS.find((goal) => goal.id === goalId)?.label;

  const chooseGoal = (id: HomeGoalId) => {
    if (id !== goalId) {
      setGoalId(id);
      track('home.goal_selected', { goal_category: id });
    }
    openTo(checklistStep(nextOnboardingStep({ ...facts, goalChosen: id }), hasResult));
  };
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
          title="What do you want to achieve?"
          open={openStep === 1}
          done={goalId !== null || hasResult}
          headingRef={headingRef(1)}
          summary={goalSummary}
          summaryAction={
            goalSummary ? (
              <QuietButton aria-label="Change your goal" onClick={() => openTo(1)}>
                Change
              </QuietButton>
            ) : undefined
          }
        >
          <p className="mt-1 text-sm text-secondary">
            Choose one and we'll prepare the next steps for your coding agent.
          </p>
          <ul className="mt-3 grid gap-2 sm:grid-cols-2">
            {LISTED_GOALS.map((goal) => {
              const selected = goal.id === goalId;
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
                    <span className="text-sm font-medium text-primary">{goal.label}</span>
                    {goal.description && (
                      <span className="mt-0.5 text-xs text-secondary">{goal.description}</span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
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
                ? `${installRoute(clientId).label} connected`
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
            <AgentInstallPicker
              clientId={clientId}
              onChooseClient={chooseClient}
              onInstall={(route, action) =>
                track('connect.install_action', { client: route.id, action, surface: SURFACE })
              }
            />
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
          {result ? (
            <div className="mt-2 space-y-2">
              <StepStatus done>Your first result is ready</StepStatus>
              <p className="text-sm">
                <Link to={result.to} className="font-medium text-accent hover:underline" data-testid="home-first-result">
                  {result.label}
                </Link>
              </p>
            </div>
          ) : (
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
              {!invited && (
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
