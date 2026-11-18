// spec-201: single source for the Memex MCP endpoint URL shown in connect
// instructions. Mirrors the derivation that originated in CliInstallSection
// (spec-141): the MCP server is hosted on the same Cloud Run service as the API,
// so strip a trailing `/api` from VITE_API_URL to get the host, then append
// `/mcp`. In local dev (VITE_API_URL not an http URL) point at the server the dev UI
// proxies to, whose port is derived per workspace.
//
// Kept as a pure function so the derivation is unit-testable per environment
// (int vs prod) without booting the app — see mcpUrl.test.ts (ac-18).

import {
  CLAUDE_CUSTOM_CONNECTOR_URL,
  CLAUDE_DIRECTORY_URL,
  MEMEX_PROD_BASE_URL,
  claudeCodeAddCommand,
  cursorInstallLink,
  vscodeInstallLink,
} from '@memex/shared';

const LOCAL_BASE = 'http://localhost:8080';

export function deriveInstallBase(apiUrl: string | undefined, localProxy?: string): string {
  const url = apiUrl ?? '';
  if (url.startsWith('http')) return url.replace(/\/api\/?$/, '');
  return localProxy?.startsWith('http') ? localProxy.replace(/\/$/, '') : LOCAL_BASE;
}

export function deriveMcpUrl(apiUrl: string | undefined, localProxy?: string): string {
  return `${deriveInstallBase(apiUrl, localProxy)}/mcp`;
}

// Resolved-once values for the current environment.
export const installBase = deriveInstallBase(import.meta.env.VITE_API_URL, import.meta.env.VITE_API_PROXY);
export const mcpUrl = deriveMcpUrl(import.meta.env.VITE_API_URL, import.meta.env.VITE_API_PROXY);

// spec-631: how each coding agent installs Memex on Home, for one environment. The Claude
// directory lists production only, so other environments add a custom connector instead.
export type AgentClientId = 'claude-code' | 'claude-app' | 'cursor' | 'vscode' | 'other';

export type AgentInstallAction =
  | { kind: 'copy'; label: string; text: string }
  | { kind: 'link'; label: string; href: string };

export interface AgentInstallRoute {
  id: AgentClientId;
  label: string;
  /** What the block shows. */
  block: string;
  /** True when `block` is something to copy or read exactly. */
  literal: boolean;
  action: AgentInstallAction;
  instruction: string;
}

export function agentInstallRoutes(url: string, base: string): AgentInstallRoute[] {
  const command = claudeCodeAddCommand(url);
  const inDirectory = base === MEMEX_PROD_BASE_URL;
  return [
    {
      id: 'claude-code',
      label: 'Claude Code',
      block: command,
      literal: true,
      action: { kind: 'copy', label: 'Copy', text: command },
      instruction: 'Run this in your terminal, then run /mcp in Claude Code to sign in.',
    },
    {
      id: 'claude-app',
      label: 'Claude app',
      block: inDirectory ? 'Add Memex from the Claude directory' : url,
      literal: !inDirectory,
      action: {
        kind: 'link',
        label: 'Add to Claude',
        href: inDirectory ? CLAUDE_DIRECTORY_URL : CLAUDE_CUSTOM_CONNECTOR_URL,
      },
      instruction: inDirectory
        ? 'Click Connect and sign in.'
        : 'Add a custom connector named Memex with this URL, then sign in.',
    },
    {
      id: 'cursor',
      label: 'Cursor',
      block: 'Add Memex to Cursor',
      literal: false,
      action: { kind: 'link', label: 'Add to Cursor', href: cursorInstallLink(url) },
      instruction: 'Click Install, then sign in.',
    },
    {
      id: 'vscode',
      label: 'VS Code',
      block: 'Add Memex to VS Code',
      literal: false,
      action: { kind: 'link', label: 'Add to VS Code', href: vscodeInstallLink(url) },
      instruction: 'Click Install, then sign in.',
    },
    {
      id: 'other',
      label: 'Other',
      block: url,
      literal: true,
      action: { kind: 'copy', label: 'Copy', text: url },
      instruction: "Add this server URL in your agent's MCP settings.",
    },
  ];
}
