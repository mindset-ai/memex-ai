// spec-642: the one "Your coding agent" install picker. Getting Started (spec-631 / spec-634),
// Settings → Integrations and the onboarding wizard's connect step all render this component,
// and it reads every agent's steps from one source, agentInstallRoutes (utils/mcpUrl.ts), which
// is built on the shared helpers in @memex/shared's mcp-install.ts. To change how an agent
// installs Memex, change agentInstallRoutes; nothing here builds a command or a config.
//
// The picker is controlled: the surface owns which agent is chosen (so it can name it, link to
// it or remember it) and records its own telemetry with its own surface name.
//
// spec-695: every agent is two numbered steps, each with one thing to copy or click: 1 adds
// Memex to the agent, 2 starts the agent on the setup line. The surface's connection status
// goes under the last step shown, because a terminal agent first reaches Memex when it starts.

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { claudeCodeRemoveCommands } from '../utils/mcpUrl';
import { Button } from './ui';
import { SetupCommand } from './SetupCommand';
import {
  agentInstallRoutes,
  installBase,
  mcpUrl,
  type AgentClientId,
  type AgentInstallAction,
  type AgentInstallRoute,
} from '../utils/mcpUrl';

const COPIED_MS = 2000;

export type InstallActionKind = 'copy_command' | 'one_click';

/** The install routes for this environment, read at call time so tests can stub the URL. */
function installRoutes(): AgentInstallRoute[] {
  return agentInstallRoutes(mcpUrl, installBase);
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
    <Button type="button" onClick={() => void copy()} disabled={disabled} aria-label={name} className="min-h-11 flex-none">
      <span aria-live="polite">
        {state === 'copied' ? 'Copied' : state === 'failed' ? 'Select and copy' : label}
      </span>
    </Button>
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
          <Button type="button" className="min-h-11" onClick={() => onChooseInstead(instead)}>
            Use Claude Code instead
          </Button>
        </div>
      )}
    </>
  );
}

function StepCard({
  number,
  title,
  headingLevel,
  testId,
  children,
}: {
  number: 1 | 2;
  title: string;
  headingLevel: 'h2' | 'h3';
  testId: string;
  children: ReactNode;
}) {
  const headingId = useId();
  const Heading = headingLevel;
  return (
    <section
      aria-labelledby={headingId}
      data-testid={testId}
      className="space-y-3 rounded-xl border border-edge bg-surface p-4 sm:p-5"
    >
      <Heading id={headingId} className="flex items-center gap-3 text-base font-semibold text-heading">
        <span
          aria-hidden="true"
          className="flex h-7 w-7 flex-none items-center justify-center rounded-full bg-btn-primary text-sm font-semibold text-white"
        >
          {number}
        </span>
        <span>
          <span className="sr-only">Step {number}:</span> {title}
        </span>
      </Heading>
      {children}
    </section>
  );
}

/** A dark terminal block with one Copy, for a command run in a terminal. */
function TerminalBlock({
  text,
  name,
  testId,
  onCopied,
}: {
  text: string;
  name: string;
  testId: string;
  onCopied: () => void;
}) {
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-edge bg-zinc-900 p-4 sm:flex-row sm:items-center sm:p-5">
      <code
        data-testid={testId}
        className="min-w-0 flex-1 whitespace-pre-wrap font-mono text-sm leading-relaxed text-zinc-100 [overflow-wrap:anywhere]"
      >
        {text}
      </code>
      <CopyAction text={text} label="Copy" name={name} onCopied={onCopied} />
    </div>
  );
}

/** A light message block with one Copy, for words sent in the agent's chat. */
function ChatBlock({
  text,
  name,
  testId,
  onCopied,
}: {
  text: string;
  name: string;
  testId: string;
  onCopied: () => void;
}) {
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-edge bg-panel p-4 sm:flex-row sm:items-center sm:p-5">
      <p data-testid={testId} className="min-w-0 flex-1 text-base text-primary">
        {text}
      </p>
      <CopyAction text={text} label="Copy" name={name} onCopied={onCopied} />
    </div>
  );
}

/** spec-695: help for a terminal step that went wrong, kept out of the main path. */
function TerminalHelp({ route }: { route: AgentInstallRoute }) {
  const claude = route.id === 'claude-code';
  return (
    <details className="text-sm text-secondary" data-testid="home-install-help">
      <summary className="inline-flex min-h-11 cursor-pointer items-center">
        {claude ? 'Added Memex to Claude Code before, or using Windows?' : 'Using Windows?'}
      </summary>
      <div className="space-y-2 pb-1">
        {claude && (
          <>
            <p>
              If Claude Code says memex already exists, remove the older entry first, then paste the command above
              again:
            </p>
            <pre className="whitespace-pre-wrap rounded-md bg-panel p-3 font-mono text-xs text-primary">
              {claudeCodeRemoveCommands().join('\n')}
            </pre>
          </>
        )}
        <p>If PowerShell says running scripts is disabled, paste the same line into Command Prompt instead.</p>
      </div>
    </details>
  );
}

/**
 * spec-642: the agent picker and the chosen agent's steps. The agent is chosen first, because
 * every instruction below depends on it. spec-695: then two numbered steps, add Memex and start
 * the agent. `status` is the surface's connection line; `outcome` what step 2 leads to.
 * `showStart` is false where the person is not starting out (Settings), so only step 1 shows.
 */
export function AgentInstallPicker({
  clientId,
  onChooseClient,
  onInstall,
  status,
  outcome,
  showStart = true,
  headingLevel = 'h2',
}: {
  clientId: AgentClientId;
  onChooseClient: (id: AgentClientId) => void;
  onInstall: (route: AgentInstallRoute, action: InstallActionKind) => void;
  status?: ReactNode;
  outcome?: ReactNode;
  showStart?: boolean;
  headingLevel?: 'h2' | 'h3';
}) {
  const groupName = useId();
  const routes = installRoutes();
  const route = routes.find((candidate) => candidate.id === clientId) ?? routes[0]!;
  const start = showStart ? route.start : undefined;
  const terminal = route.id === 'claude-code' || route.id === 'codex';
  return (
    <div data-testid="agent-install-picker" className="space-y-4">
      <fieldset>
        <legend className="mb-2 text-sm font-medium text-secondary">Your coding agent</legend>
        <div className="flex flex-wrap gap-2">
          {routes.map((candidate) => (
            <label key={candidate.id} className="relative">
              <input
                type="radio"
                name={groupName}
                value={candidate.id}
                checked={candidate.id === route.id}
                onChange={() => onChooseClient(candidate.id)}
                className="peer sr-only"
              />
              <span className="inline-flex min-h-11 cursor-pointer items-center rounded-full border border-edge bg-surface px-4 text-sm font-medium text-secondary transition-colors peer-[:not(:checked)]:hover:text-primary peer-checked:border-btn-primary peer-checked:bg-btn-primary peer-checked:text-white peer-focus-visible:ring-2 peer-focus-visible:ring-accent peer-focus-visible:ring-offset-2">
                {candidate.label}
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <StepCard number={1} title={route.addTitle} headingLevel={headingLevel} testId="home-step-1">
        <p className="text-sm text-secondary">{route.text}</p>
        {route.setupCommand ? (
          <SetupCommand onCopied={() => onInstall(route, 'copy_command')} />
        ) : (
          <div className="rounded-md border border-edge bg-surface">
            <InstallDetails route={route} onInstall={(action) => onInstall(route, action)} onChooseInstead={onChooseClient} />
          </div>
        )}
        {terminal && <TerminalHelp route={route} />}
        {!start && status}
      </StepCard>

      {start && (
        <StepCard number={2} title={start.title} headingLevel={headingLevel} testId="home-step-2">
          <p className="text-sm text-secondary">{start.text}</p>
          {start.command ? (
            <TerminalBlock
              text={start.line}
              name={`Copy the ${route.label} start command`}
              testId="home-start-line"
              onCopied={() => onInstall(route, 'copy_command')}
            />
          ) : (
            <ChatBlock
              text={start.line}
              name={`Copy what to send ${route.label}`}
              testId="home-start-line"
              onCopied={() => onInstall(route, 'copy_command')}
            />
          )}
          {outcome}
          {status}
        </StepCard>
      )}
    </div>
  );
}
