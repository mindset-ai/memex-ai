// spec-642: the one "Your coding agent" install picker. Getting Started (spec-631 / spec-634),
// Settings → Integrations and the onboarding wizard's connect step all render this component,
// and it reads every agent's steps from one source, agentInstallRoutes (utils/mcpUrl.ts), which
// is built on the shared helpers in @memex/shared's mcp-install.ts. To change how an agent
// installs Memex, change agentInstallRoutes; nothing here builds a command or a config.
//
// The picker is controlled: the surface owns which agent is chosen (so it can name it, link to
// it or remember it) and records its own telemetry with its own surface name.

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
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

/**
 * spec-642: the agent picker and the chosen agent's install steps. The agent is chosen first,
 * because every instruction below depends on it.
 */
export function AgentInstallPicker({
  clientId,
  onChooseClient,
  onInstall,
}: {
  clientId: AgentClientId;
  onChooseClient: (id: AgentClientId) => void;
  onInstall: (route: AgentInstallRoute, action: InstallActionKind) => void;
}) {
  const selectId = useId();
  const routes = installRoutes();
  const route = routes.find((candidate) => candidate.id === clientId) ?? routes[0]!;
  return (
    <div data-testid="agent-install-picker">
      <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-secondary">
        <label htmlFor={selectId}>Your coding agent</label>
        <select
          id={selectId}
          value={route.id}
          onChange={(event) => onChooseClient(event.target.value as AgentClientId)}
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
        <ol className="mt-2 list-decimal space-y-0.5 pl-5 text-sm text-secondary" data-testid="home-install-steps">
          {route.steps.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ol>
      ) : (
        <p className="mt-2 text-sm text-secondary">{route.steps[0]}</p>
      )}
      {route.note && <p className="mt-1 text-sm text-secondary">{route.note}</p>}
      <div className="mt-3">
        {route.setupCommand ? (
          <SetupCommand onCopied={() => onInstall(route, 'copy_command')} />
        ) : (
          <div className="rounded-md border border-edge bg-surface">
            <InstallDetails route={route} onInstall={(action) => onInstall(route, action)} onChooseInstead={onChooseClient} />
          </div>
        )}
      </div>
      {route.thenSay && (
        <p className="mt-3 text-sm text-secondary" data-testid="home-then-say">
          Then say to your agent: <span className="font-mono text-primary">{route.thenSay}</span>
        </p>
      )}
    </div>
  );
}
