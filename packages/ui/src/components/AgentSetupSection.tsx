// spec-642: Settings → Integrations, "Set up Memex". It shows exactly what Getting Started
// shows (dec-1): the shared "Your coding agent" picker, whose per-agent steps all come from
// agentInstallRoutes (utils/mcpUrl.ts), and nothing here builds a command or a config of its
// own. Claude Code's command signs the person in as it installs (spec-695 dec-3); every other
// agent signs in to Memex in the browser.
//
// One line keeps the memex-ai CLI for a machine with no browser, matching the website:
// it plants a long-lived MCP token, which is managed under MCP Tokens just below.
//
// `?client=` deep links (dec-3) choose the agent on load, so the desktop shell and docs can
// link to one agent. Ids from the old tabs map onto the picker's ids. Open core (no `.ee`).

import { useState } from 'react';
import { MEMEX_PROD_BASE_URL } from '@memex/shared';
import { AgentInstallPicker } from './AgentInstallPicker';
import { InlineCode } from './CodeBlock';
import { SpecOfferSwitch } from './SpecOfferSwitch';
import { useTelemetry } from '../hooks/useTelemetry';
import { installBase, type AgentClientId } from '../utils/mcpUrl';

const SURFACE = 'settings';
const DEFAULT_CLIENT: AgentClientId = 'claude-code';

const CLIENT_IDS = new Set<string>(['claude-code', 'claude-app', 'cursor', 'vscode', 'codex', 'other']);

// The ids the old per-client tabs used (spec-452), so links that still carry them land on
// the same agent.
const OLD_CLIENT_IDS: Record<string, AgentClientId> = {
  copilot: 'vscode',
  'claude-desktop': 'claude-app',
  'claude-web': 'claude-app',
};

function initialClient(): AgentClientId {
  if (typeof window === 'undefined') return DEFAULT_CLIENT;
  const param = new URLSearchParams(window.location.search).get('client');
  if (!param) return DEFAULT_CLIENT;
  if (CLIENT_IDS.has(param)) return param as AgentClientId;
  return OLD_CLIENT_IDS[param] ?? DEFAULT_CLIENT;
}

// The CLI talks to production unless it is told another host.
const HEADLESS_COMMAND = `npx -y memex-ai install${installBase === MEMEX_PROD_BASE_URL ? '' : ` --api-base ${installBase}`}`;

export function AgentSetupSection() {
  const { track } = useTelemetry(true);
  const [client, setClient] = useState<AgentClientId>(initialClient);

  const chooseClient = (id: AgentClientId) => {
    setClient(id);
    track('connect.client_selected', { client: id, surface: SURFACE });
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('client', id);
      window.history.replaceState(null, '', url);
    }
  };

  return (
    <section id="install-memex" aria-labelledby="install-memex-heading" className="scroll-mt-6">
      <h2 id="install-memex-heading" className="text-xl font-semibold mb-2 text-heading">
        Set up Memex
      </h2>
      <p className="text-sm text-secondary">
        Connect the coding agent you work in.
      </p>

      <AgentInstallPicker
        clientId={client}
        onChooseClient={chooseClient}
        onInstall={(route, action) => track('connect.install_action', { client: route.id, action, surface: SURFACE })}
        showStart={false}
        headingLevel="h3"
      />

      <SpecOfferSwitch />

      <p className="text-xs mt-4 text-muted" data-testid="install-headless">
        On a machine with no browser, run <InlineCode>{HEADLESS_COMMAND}</InlineCode> instead.
        It shows a link to approve on another device, then plants a long-lived token, which you manage under{' '}
        <a href="#mcp-tokens" className="underline hover:text-primary">
          MCP Tokens
        </a>{' '}
        below.
      </p>
    </section>
  );
}
