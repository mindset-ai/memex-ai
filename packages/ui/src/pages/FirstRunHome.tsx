// spec-631: Home in the new experience, now called Getting Started. It ends on the agent's
// first result, not on connection (spec-631 dec-1). spec-634 issue-12: once it is no longer
// someone's landing it offers "Hide Getting Started", stored per person on the server.
//
// spec-695: two numbered steps, each with one thing to copy or click, rendered by the install
// picker with Claude Code already chosen. 1 adds Memex to the agent; 2 starts the agent on the
// setup line, which the server's onboarding script answers: it confirms the connection, asks
// what they build next and offers to plan it as their first Spec. Step 2's expectation line
// says what that script does, so the two change together.
//
// spec-634 issue-13: an invited person gets the same page, with a line naming their team's
// Memex, no setup email, and their team's existing results are not theirs.

import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { FirstAgentResult } from '@memex/shared';
import { hideGettingStartedApi } from '../api/auth';
import { emailSetupSteps, type SetupEmailResult } from '../api/firstRunHome';
import { AgentInstallPicker } from '../components/AgentInstallPicker';
import { useAuth } from '../components/AuthContext';
import { useMemexFeatures } from '../components/features/MemexFeatures';
import type { GettingStartedVariant } from '../components/features/useFirstRun';
import { PageHeader } from '../components/PageHeader';
import { useAgentConnection } from '../hooks/useAgentConnection';
import { useTelemetry } from '../hooks/useTelemetry';
import type { AgentClientId } from '../utils/mcpUrl';
import { tenantPath } from '../utils/tenantUrl';

const SURFACE = 'home';

const CODING_AGENTS = [
  { label: 'Claude Code', href: 'https://claude.com/product/claude-code' },
  { label: 'Codex', href: 'https://developers.openai.com/codex' },
  { label: 'GitHub Copilot', href: 'https://github.com/features/copilot' },
  { label: 'Cursor', href: 'https://cursor.com' },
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

function TickIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 12l5 5 9-10" />
    </svg>
  );
}

function StatusLine({
  tone,
  testId,
  children,
}: {
  tone: 'waiting' | 'done';
  testId: string;
  children: ReactNode;
}) {
  const done = tone === 'done';
  const colour = done ? 'text-status-success-text' : 'text-secondary';
  return (
    <div role="status" data-testid={testId} className={`flex min-w-0 items-center gap-2 text-sm ${colour}`}>
      {done ? (
        <TickIcon />
      ) : (
        <span aria-hidden="true" className="h-2 w-2 flex-none rounded-full bg-amber-400 motion-safe:animate-pulse" />
      )}
      {children}
    </div>
  );
}

function QuietButton({ children, className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...props}
      className={`inline-flex min-h-11 flex-none items-center font-medium text-accent hover:underline disabled:opacity-50 ${className}`}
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

/** spec-695: what step 2 leads to, in the words of the onboarding script the server serves. */
function StartOutcome({ invited, clientId }: { invited: boolean; clientId: AgentClientId }) {
  const project = clientId !== 'claude-app';
  return (
    <p className="text-sm text-secondary" data-testid="home-start-outcome">
      {invited
        ? "Your agent confirms it's connected, names your team's Memex and offers to show you where a Spec stands. Then it asks what you're working on next."
        : `Your agent confirms it's connected and which Memex it's using, ${
            project ? 'looks at your project and asks' : 'asks'
          } what you're building next. Then it offers to plan that with you as your first Spec, before any code changes.`}
    </p>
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
  const [clientId, setClientId] = useState<AgentClientId>('claude-code');
  const [emailing, setEmailing] = useState(false);
  const [emailResult, setEmailResult] = useState<SetupEmailResult | null>(null);
  // An invited person's team may have results already; none of them is this person's.
  const hasResult = !invited && !!state?.firstAgentResultAt;
  const connection = useAgentConnection(!hasResult);
  const connected = hasResult || connection === true;

  const viewed = useRef(false);
  useEffect(() => {
    if (viewed.current) return;
    viewed.current = true;
    track('home.viewed');
  }, [track]);

  const result = hasResult ? resultLink(state?.firstAgentResult) : null;
  const memexRef = namespace && memex ? `${namespace}/${memex}` : null;

  const chooseClient = (id: AgentClientId) => {
    setClientId(id);
    track('connect.client_selected', { client: id, surface: SURFACE });
  };
  const sendEmail = async () => {
    setEmailing(true);
    setEmailResult(null);
    setEmailResult(await emailSetupSteps());
    setEmailing(false);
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
        <p className="text-base text-secondary" data-testid="home-intro">
          {hasResult
            ? 'Your agent is connected and has made your first result.'
            : 'Memex works through your coding agent. Two steps: add Memex to your agent, then start it.'}
        </p>
        {(invited || hasResult) && <HideGettingStarted />}
      </div>
      {invited && memexRef && (
        <p className="mt-1 text-sm text-secondary" data-testid="home-team-memex">
          You're joining your org's Memex, <span className="font-mono text-primary">{memexRef}</span>. Your agent
          will work in it.
        </p>
      )}

      <div className="mt-6 space-y-8">
        {result ? (
          <>
            <StatusLine tone="done" testId="home-connection-status">
              Your agent is connected
            </StatusLine>
            <section
              aria-labelledby="home-first-result-heading"
              className="space-y-3 rounded-xl border border-edge-subtle bg-panel p-5"
            >
              <h2 id="home-first-result-heading" className="text-sm font-medium text-status-success-text">
                Your first result is ready
              </h2>
              <Link
                to={result.to}
                data-testid="home-first-result"
                className="inline-flex min-h-11 items-center rounded-lg bg-btn-primary px-4 text-sm font-medium text-white transition-colors hover:bg-btn-primary-hover"
              >
                {result.label}
              </Link>
            </section>
            <p className="text-sm text-secondary" data-testid="home-what-next">
              When you start the next thing you want to build, ask your agent for it in the same way.
            </p>
          </>
        ) : (
          <>
            <AgentInstallPicker
              clientId={clientId}
              onChooseClient={chooseClient}
              onInstall={(route, action) =>
                track('connect.install_action', { client: route.id, action, surface: SURFACE })
              }
              outcome={<StartOutcome invited={invited} clientId={clientId} />}
              status={
                <StatusLine tone={connected ? 'done' : 'waiting'} testId="home-connection-status">
                  {connected
                    ? 'Connected. Your agent is setting you up.'
                    : connection === null
                      ? 'Checking for your agent'
                      : 'Waiting for your agent to connect'}
                </StatusLine>
              }
            />
          </>
        )}
      </div>

      {!hasResult && (
        <div className="mt-6 space-y-1 text-sm text-secondary">
          {!invited && (
            <p className="flex flex-wrap items-center gap-x-2">
              Not at your dev machine?
              <QuietButton onClick={() => void sendEmail()} disabled={emailing}>
                {emailing ? 'Sending…' : 'Email me these steps'}
              </QuietButton>
              {emailResult && (
                <span role="status" className="text-muted">
                  {EMAIL_RESULT[emailResult]}
                </span>
              )}
            </p>
          )}
          <details data-testid="home-no-agent">
            <summary className="inline-flex min-h-11 cursor-pointer items-center">Don't have a coding agent yet?</summary>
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
