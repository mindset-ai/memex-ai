// spec-631: Home in the new experience, now called Getting Started. It ends on the agent's
// first result, not on connection (spec-631 dec-1). spec-634 issue-12: once it is no longer
// someone's landing it offers "Hide Getting Started", stored per person on the server.
//
// spec-693: one thing to copy and nothing to choose first. The page shows the Claude Code
// one-paste command in full, with the token masked until Copy is clicked: only then is a setup
// token minted (dec-1), and the real command is copied and shown. Other agents keep their own
// install step under a disclosure, each followed by the setup line, never a token (dec-2).
// Below it, the four things to say to the agent, read from the one shared list (dec-5), which
// the server guidance and the email read too. The goal cards, Continue, the three-step
// accordion and the separate prompt step are gone (dec-6).
//
// After a first look the page was trimmed to one thing at a time: the command, with the
// connection status inside it and the other agents behind a quiet link; the phrases appear
// once the agent has connected. The real token never stays on screen after Copy: it is shown
// only when the clipboard refused it, selected, so the person can copy it by hand.
//
// spec-634 issue-13: an invited person gets the same page, with a line naming their team's
// Memex, no setup email, and their team's existing results are not theirs.

import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  agentPhrasesFor,
  claudeCodeAddCommand,
  claudeCodeSetupCommand,
  setupLine,
  type FirstAgentResult,
} from '@memex/shared';
import { hideGettingStartedApi } from '../api/auth';
import { emailSetupSteps, fetchSetupCommand, type SetupEmailResult } from '../api/firstRunHome';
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
import { tenantPath } from '../utils/tenantUrl';

const SURFACE = 'home';
const COPIED_MS = 2000;
/** Shown in place of the setup token until Copy mints a real one. */
const TOKEN_MASK = 'mxt_••••••••';
const MASK_PLACEHOLDER = 'mxt_MASKED';

const CODING_AGENTS = [
  { label: 'Claude Code', href: 'https://claude.com/product/claude-code' },
  { label: 'Cursor', href: 'https://cursor.com' },
  { label: 'VS Code', href: 'https://code.visualstudio.com' },
];

/**
 * One line under each phrase on why to say it, by position in the shared list. Only the
 * phrases themselves come from `@memex/shared` (dec-5); these lines are this page's own.
 */
const PHRASE_WHY = [
  'Start a piece of work. Your agent drafts it from your project.',
  'Pick up where you left off, in any session.',
  'Settle the open choices one at a time.',
  'Get the status without reading the code.',
];

const SPEC_HANDLE = /^spec-\d+$/;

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

/** The command as shown before Copy: the real shape, with the token masked. */
function maskedSetupCommand(url: string): string {
  try {
    return claudeCodeSetupCommand(url, MASK_PLACEHOLDER).replace(MASK_PLACEHOLDER, TOKEN_MASK);
  } catch {
    // An address the builder refuses still gets a readable preview; the server builds the real one.
    return `${claudeCodeAddCommand(url)} --header "Authorization: Bearer ${TOKEN_MASK}" && claude "${setupLine()}"`;
  }
}

/**
 * Writes text that is still being fetched. Where the browser can take a pending clipboard
 * item, the write starts inside the click, so Safari does not refuse it once the mint returns.
 */
async function writeClipboard(text: Promise<string>): Promise<void> {
  const clipboard = navigator.clipboard;
  if (typeof ClipboardItem !== 'undefined' && typeof clipboard?.write === 'function') {
    const blob = text.then((value) => new Blob([value], { type: 'text/plain' }));
    await clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
    return;
  }
  await clipboard.writeText(await text);
}

function CopyIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="9" width="12" height="12" rx="2" />
      <path d="M5 15V5a2 2 0 0 1 2-2h10" />
    </svg>
  );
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
  onDark = false,
  children,
}: {
  tone: 'waiting' | 'done';
  testId: string;
  /** Inside the dark command block: zinc text, green tick. */
  onDark?: boolean;
  children: ReactNode;
}) {
  const done = tone === 'done';
  const colour = onDark
    ? done
      ? 'text-emerald-300'
      : 'text-zinc-400'
    : done
      ? 'text-status-success-text'
      : 'text-secondary';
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

function CopyAction({
  text,
  label,
  name,
  onCopied,
}: {
  text: string;
  label: string;
  name: string;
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
    <Button type="button" onClick={() => void copy()} aria-label={name} className="min-h-11 flex-none">
      <span aria-live="polite">
        {state === 'copied' ? 'Copied' : state === 'failed' ? 'Select and copy' : label}
      </span>
    </Button>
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
      className="inline-flex min-h-11 flex-none items-center justify-center rounded-lg bg-btn-primary px-3 text-center text-sm font-medium text-white transition-colors hover:bg-btn-primary-hover"
    >
      {action.label}
    </a>
  );
}

/** spec-634: one agent's install step: ordered instruction, one primary action, a fallback. */
function InstallDetails({
  route,
  onInstall,
  onUseClaudeCode,
}: {
  route: AgentInstallRoute;
  onInstall: (action: InstallActionKind) => void;
  onUseClaudeCode: () => void;
}) {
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
      {route.instead === 'claude-code' && (
        <div className="p-3">
          <Button type="button" className="min-h-11" onClick={onUseClaudeCode}>
            Use Claude Code instead
          </Button>
        </div>
      )}
    </>
  );
}

type SetupCopyState = 'idle' | 'minting' | 'copied' | 'failed' | 'error';

/**
 * spec-693 dec-1: the one command. Shown in full with the token masked; Copy mints a setup
 * token, copies the real command and shows it. Copying again mints again, which replaces an
 * unused token on the server.
 */
function SetupCommand({
  copyRef,
  onCopied,
  status,
}: {
  copyRef: (node: HTMLButtonElement | null) => void;
  onCopied: () => void;
  /** The connection status, shown beside the Copy button. */
  status: ReactNode;
}) {
  const [command, setCommand] = useState<string | null>(null);
  const [state, setState] = useState<SetupCopyState>('idle');
  const codeRef = useRef<HTMLElement | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const masked = maskedSetupCommand(mcpUrl);

  // A failed clipboard write leaves the real command selected, ready for the person to copy.
  useEffect(() => {
    if (state !== 'failed' || !codeRef.current) return;
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    range.selectNodeContents(codeRef.current);
    selection.removeAllRanges();
    selection.addRange(range);
  }, [state, command]);

  const copy = async () => {
    window.clearTimeout(timer.current);
    setState('minting');
    const minted = fetchSetupCommand();
    // Started inside the click, before the mint returns (see writeClipboard).
    const written = writeClipboard(minted.then((response) => response.command));
    written.catch(() => undefined);
    let response;
    try {
      response = await minted;
    } catch {
      setState('error');
      return;
    }
    setCommand(response.command);
    try {
      await written;
      setState('copied');
      onCopied();
      timer.current = window.setTimeout(() => setState('idle'), COPIED_MS);
    } catch {
      setState('failed');
    }
  };

  // The real command (and its token) is on screen only while the person has to copy it by hand.
  const shown = state === 'failed' ? command : null;
  const label =
    state === 'minting' ? 'Copying…' : state === 'copied' ? 'Copied' : state === 'failed' ? 'Select and copy' : 'Copy command';

  return (
    <div className="overflow-hidden rounded-xl border border-edge bg-zinc-900 p-4 sm:p-5" data-testid="home-setup-command">
      <code
        ref={codeRef}
        // Wraps at spaces; only an unbroken run longer than the line (a token) breaks inside.
        className="block whitespace-pre-wrap font-mono text-sm leading-relaxed text-zinc-100 [overflow-wrap:anywhere]"
        data-testid="home-setup-command-text"
        data-state={shown ? 'real' : 'masked'}
      >
        {shown ?? (
          <>
            {masked.split(TOKEN_MASK)[0]}
            <span className="text-violet-300" title="Your personal sign-in token is added when you copy.">
              {TOKEN_MASK}
            </span>
            {masked.split(TOKEN_MASK)[1]}
          </>
        )}
      </code>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        {status}
        <Button
          ref={copyRef}
          type="button"
          onClick={() => void copy()}
          disabled={state === 'minting'}
          className="inline-flex min-h-11 items-center gap-2 px-4"
        >
          {state === 'copied' ? <TickIcon /> : <CopyIcon />}
          <span aria-live="polite">{label}</span>
        </Button>
      </div>
      {state === 'error' && (
        <p role="alert" className="mt-3 text-sm text-status-danger-text">
          We couldn't make your command. Try again.
        </p>
      )}
      {state === 'failed' && (
        <p className="mt-3 text-xs text-zinc-400">
          Your browser blocked the copy. The command is selected: copy it with your keyboard. It carries your
          personal sign-in token.
        </p>
      )}
    </div>
  );
}

/** One thing to say to the agent, with an icon-only copy button (std-23: copy-to-clipboard). */
function Phrase({
  phrase,
  why,
  onCopied,
}: {
  phrase: string;
  why?: string;
  onCopied: () => void;
}) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async () => {
    window.clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(phrase);
      setState('copied');
      onCopied();
    } catch {
      setState('failed');
    }
    timer.current = window.setTimeout(() => setState('idle'), COPIED_MS);
  };
  return (
    <li className="group flex items-center justify-between gap-3 py-1">
      <span className="flex min-w-0 flex-col gap-x-3 sm:flex-row sm:items-baseline">
        <span className="break-words text-sm font-medium text-primary">
          <span aria-hidden="true">“</span>
          <span data-testid="home-phrase">{phrase}</span>
          <span aria-hidden="true">”</span>
        </span>
        {why && <span className="text-sm text-secondary">{why}</span>}
      </span>
      <span className="flex flex-none items-center gap-1">
        <span aria-live="polite" className={state === 'failed' ? 'text-xs text-muted' : 'sr-only'}>
          {state === 'copied' ? 'Copied' : state === 'failed' ? 'Select and copy' : ''}
        </span>
        <button
          type="button"
          aria-label={`Copy "${phrase}"`}
          onClick={() => void copy()}
          className={`flex h-11 w-11 items-center justify-center rounded-md text-secondary transition hover:bg-card-hover hover:text-primary focus-visible:opacity-100 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent ${
            // On a pointer that hovers, the icon shows on the row's hover; on touch it is always there.
            state === 'idle' ? '[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100' : ''
          }`}
        >
          {state === 'copied' ? <TickIcon /> : <CopyIcon />}
        </button>
      </span>
    </li>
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
  const [emailing, setEmailing] = useState(false);
  const [emailResult, setEmailResult] = useState<SetupEmailResult | null>(null);
  // An invited person's team may have results already; none of them is this person's.
  const hasResult = !invited && !!state?.firstAgentResultAt;
  const connection = useAgentConnection(!hasResult);
  const connected = hasResult || connection === true;
  // The phrases are for talking to a connected agent, so they wait until there is one.
  const showPhrases = connected;

  const routes = agentInstallRoutes(mcpUrl, installBase).filter((route) => route.id !== 'claude-code');
  const [clientId, setClientId] = useState<AgentClientId>(routes[0]!.id);
  const route = routes.find((candidate) => candidate.id === clientId) ?? routes[0]!;
  const otherAgents = useRef<HTMLDetailsElement | null>(null);
  const setupCopy = useRef<HTMLButtonElement | null>(null);

  const viewed = useRef(false);
  useEffect(() => {
    if (viewed.current) return;
    viewed.current = true;
    track('home.viewed');
  }, [track]);

  const result = hasResult ? resultLink(state?.firstAgentResult) : null;
  // spec-631 dec-1 / spec-693 dec-5: after a first Spec, the phrases name it.
  const resultHandle =
    state?.firstAgentResult?.docType === 'spec' && SPEC_HANDLE.test(state.firstAgentResult.handle)
      ? state.firstAgentResult.handle
      : undefined;
  const phrases = agentPhrasesFor(hasResult ? resultHandle : undefined);
  const memexRef = namespace && memex ? `${namespace}/${memex}` : null;

  const chooseClient = (id: AgentClientId) => {
    setClientId(id);
    track('connect.client_selected', { client: id, surface: SURFACE });
  };
  const useClaudeCode = () => {
    if (otherAgents.current) otherAgents.current.open = false;
    setupCopy.current?.focus();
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
            : 'Paste this into a terminal in your project folder. Claude Code connects to Memex and sets you up.'}
        </p>
        {(invited || hasResult) && <HideGettingStarted />}
      </div>
      {invited && memexRef && (
        <p className="mt-1 text-sm text-secondary" data-testid="home-team-memex">
          You're joining your org's Memex, <span className="font-mono text-primary">{memexRef}</span>. Your agent
          will work in it.
        </p>
      )}

      <div className="mt-6 space-y-6">
        {!hasResult && (
          <section aria-label="Connect your coding agent" className="space-y-3">
            <SetupCommand
              copyRef={(node) => {
                setupCopy.current = node;
              }}
              onCopied={() =>
                track('connect.install_action', { client: 'claude-code', action: 'copy_command', surface: SURFACE })
              }
              status={
                <StatusLine tone={connected ? 'done' : 'waiting'} testId="home-connection-status" onDark>
                  {connected
                    ? 'Connected. Your agent is setting you up.'
                    : connection === null
                      ? 'Checking for your agent'
                      : 'Waiting for your agent to connect'}
                </StatusLine>
              }
            />
            <details ref={otherAgents} className="group text-sm" data-testid="home-other-agents">
              <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-accent hover:underline [&::-webkit-details-marker]:hidden">
                Using Cursor, VS Code, Codex or the Claude app?
                <svg aria-hidden="true" viewBox="0 0 24 24" className="h-3.5 w-3.5 transition-transform group-open:rotate-180" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M6 9l6 6 6-6" />
                </svg>
              </summary>
              <div className="mt-1 rounded-lg border border-edge-subtle bg-surface p-3">
                <div className="flex flex-wrap items-center gap-2 text-secondary">
                  <label htmlFor="home-agent">Your coding agent</label>
                  <select
                    id="home-agent"
                    value={clientId}
                    onChange={(event) => chooseClient(event.target.value as AgentClientId)}
                    className="min-h-11 min-w-0 rounded-md border border-edge bg-input px-2 text-sm text-primary"
                  >
                    {routes.map((candidate) => (
                      <option key={candidate.id} value={candidate.id}>
                        {candidate.label}
                      </option>
                    ))}
                  </select>
                </div>
                {route.steps.length > 1 ? (
                  <ol className="mt-2 list-decimal space-y-0.5 pl-5 text-secondary" data-testid="home-install-steps">
                    {route.steps.map((text) => (
                      <li key={text}>{text}</li>
                    ))}
                  </ol>
                ) : (
                  <p className="mt-2 text-secondary">{route.steps[0]}</p>
                )}
                {route.note && <p className="mt-1 text-secondary">{route.note}</p>}
                <div className="mt-3 rounded-md border border-edge bg-panel">
                  <InstallDetails
                    route={route}
                    onInstall={(action) => track('connect.install_action', { client: route.id, action, surface: SURFACE })}
                    onUseClaudeCode={useClaudeCode}
                  />
                </div>
                {route.primary && (
                  // dec-2: every other agent starts with the same line, never a token.
                  <p className="mt-3 text-secondary" data-testid="home-then-say">
                    Then say: <span className="font-mono text-primary">{setupLine()}</span>
                  </p>
                )}
              </div>
            </details>
          </section>
        )}

        {result && (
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
          </>
        )}

        {showPhrases && (
        <section aria-labelledby="home-phrases-heading" className="space-y-2" data-testid="home-phrases">
          <div>
            <h2 id="home-phrases-heading" className="text-base font-semibold text-heading">
              {hasResult ? 'What to say next' : 'What to say to your agent'}
            </h2>
            {!hasResult && (
              <p className="mt-1 text-sm text-secondary">Your agent will teach you these. They are all you need to begin.</p>
            )}
          </div>
          <ul className="divide-y divide-edge-subtle">
            {phrases.map((phrase, index) => (
              <Phrase
                key={index}
                phrase={phrase}
                why={hasResult ? undefined : PHRASE_WHY[index]}
                onCopied={() => track('getting_started.phrase_copied', { index })}
              />
            ))}
          </ul>
        </section>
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
