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
  claudeCodeSetupCommand,
  claudeCodeSetupCommandWindows,
  codexAddCommand,
  codexConfigToml,
  cursorInstallLink,
  cursorMcpJson,
  setupLine,
  vscodeInstallLink,
  vscodeMcpJson,
} from '@memex/shared';

const LOCAL_BASE = 'http://localhost:8080';

export function deriveInstallBase(
  apiUrl: string | undefined,
  localProxy?: string,
  selfHostedOrigin?: string,
): string {
  // spec-673 (dec-3): a self-hosted build serves the UI and the API on one origin, which
  // is only known at runtime, so the MCP / install URLs come from the page's own origin.
  if (selfHostedOrigin) return selfHostedOrigin.replace(/\/$/, '');
  const url = apiUrl ?? '';
  if (url.startsWith('http')) return url.replace(/\/api\/?$/, '');
  return localProxy?.startsWith('http') ? localProxy.replace(/\/$/, '') : LOCAL_BASE;
}

export function deriveMcpUrl(
  apiUrl: string | undefined,
  localProxy?: string,
  selfHostedOrigin?: string,
): string {
  return `${deriveInstallBase(apiUrl, localProxy, selfHostedOrigin)}/mcp`;
}

// The page origin on a self-hosted build (VITE_SELF_HOSTED=1), else undefined.
export function selfHostedOrigin(
  selfHosted: string | undefined = import.meta.env.VITE_SELF_HOSTED,
): string | undefined {
  if (selfHosted !== '1' || typeof window === 'undefined') return undefined;
  return window.location.origin;
}

// Resolved-once values for the current environment.
export const installBase = deriveInstallBase(
  import.meta.env.VITE_API_URL,
  import.meta.env.VITE_API_PROXY,
  selfHostedOrigin(),
);
export const mcpUrl = deriveMcpUrl(
  import.meta.env.VITE_API_URL,
  import.meta.env.VITE_API_PROXY,
  selfHostedOrigin(),
);

// spec-631: how each coding agent installs Memex on Home, for one environment.
// spec-634: each agent gets ordered steps, one primary action and, where the action can fail
// to open the agent, a configuration to copy instead. The Claude directory lists production
// only, so other HTTPS environments add a custom connector, and Claude cannot reach a local
// or plain-HTTP server at all.
export type AgentClientId = 'claude-code' | 'codex' | 'vscode' | 'cursor' | 'claude-app' | 'other';

export type AgentInstallAction =
  | { kind: 'copy'; label: string; text: string }
  | { kind: 'link'; label: string; href: string };

export interface AgentInstallRoute {
  id: AgentClientId;
  label: string;
  /** What to do, in order. A single step reads as one instruction. */
  steps: string[];
  /** Where Memex is used once it is installed, when that is not obvious. */
  note?: string;
  /**
   * spec-695: this agent's step is the Claude Code setup command (SetupCommand), whose token is
   * minted when Copy is clicked, so there is no finished text to put in `primary`.
   */
  setupCommand?: true;
  /** The line to say once Memex is installed. Absent when the install starts the agent with it. */
  thenSay?: string;
  /** The block and its one action. Absent when this agent cannot connect to this environment. */
  primary?: { block: string; literal: boolean; action: AgentInstallAction };
  /** Values to copy into a form the agent shows, in order. */
  fields?: { label: string; name: string; value: string }[];
  /** A configuration to copy when the primary action does not open the agent. */
  fallback?: { instruction: string; text: string };
  /** The agent to use instead, when this one cannot connect here. */
  instead?: AgentClientId;
}

/** The token-free Claude Code install command, for a quiet "connect your agent" link. */
export function claudeCodeInstallCommand(url: string = mcpUrl): string {
  return claudeCodeAddCommand(url);
}

export type SetupShell = 'unix' | 'windows';

/** Shown in place of the setup token until Copy mints a real one. */
export const TOKEN_MASK = 'mxt_••••••••';
const MASK_PLACEHOLDER = 'mxt_MASKED';

/** The Claude Code setup command as shown before Copy: the real shape, with the token masked. */
export function maskedSetupCommand(url: string, shell: SetupShell): string {
  const build = shell === 'windows' ? claudeCodeSetupCommandWindows : claudeCodeSetupCommand;
  return build(url, MASK_PLACEHOLDER).replace(MASK_PLACEHOLDER, TOKEN_MASK);
}

/** Claude's servers must reach the MCP URL, so it has to be public HTTPS. */
export function isClaudeReachable(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'https:' && !/^(localhost|127\.|\[::1\]|0\.0\.0\.0)/.test(hostname);
  } catch {
    return false;
  }
}

function claudeAppRoute(url: string, base: string): AgentInstallRoute {
  const route = { id: 'claude-app', label: 'Claude app' } as const;
  if (base === MEMEX_PROD_BASE_URL) {
    return {
      ...route,
      steps: ['Click Connect, then sign in to Memex.'],
      thenSay: setupLine(),
      primary: {
        block: 'Add Memex from the Claude directory',
        literal: false,
        action: { kind: 'link', label: 'Add to Claude', href: CLAUDE_DIRECTORY_URL },
      },
    };
  }
  if (!isClaudeReachable(url)) {
    return {
      ...route,
      steps: [
        "Claude app can't connect to a Memex running on this computer, because Claude needs a public HTTPS address. Use Claude Code or another agent on this computer instead.",
      ],
      instead: 'claude-code',
    };
  }
  return {
    ...route,
    steps: [
      "Open Claude's connector settings.",
      'Add a custom connector with the name and URL below.',
      'Click Connect, then sign in to Memex.',
    ],
    thenSay: setupLine(),
    primary: {
      block: "Claude's connector settings",
      literal: false,
      action: { kind: 'link', label: 'Open connector settings', href: CLAUDE_CUSTOM_CONNECTOR_URL },
    },
    fields: [
      { label: 'Name', name: 'Copy the connector name', value: 'Memex' },
      { label: 'URL', name: 'Copy the connector URL', value: url },
    ],
  };
}

/**
 * spec-695: the order the agents are offered in, most used first. Claude Code is first and is
 * what every surface shows before anyone chooses.
 */
export function agentInstallRoutes(url: string, base: string): AgentInstallRoute[] {
  // Codex is added without starting it: Windows PowerShell 5.1 cannot run `a && b`.
  const codex = codexAddCommand(url);
  return [
    {
      id: 'claude-code',
      label: 'Claude Code',
      steps: ["Open a terminal in the project you're working on and paste this."],
      note: 'It connects Memex for every project on this computer, then starts Claude Code.',
      setupCommand: true,
    },
    {
      id: 'codex',
      label: 'Codex',
      steps: [
        "Open a terminal in the project you're working on and paste this.",
        'Sign in to Memex when your browser opens. If it does not open, run codex mcp login memex.',
        'Start Codex in that project.',
      ],
      thenSay: setupLine(),
      note: 'In the Codex IDE extension, add a Streamable HTTP server named memex with this URL in MCP settings, then select Authenticate.',
      primary: { block: codex, literal: true, action: { kind: 'copy', label: 'Copy', text: codex } },
      fallback: {
        instruction:
          "If the command isn't available, add this to ~/.codex/config.toml, then run codex mcp login memex.",
        text: codexConfigToml(url),
      },
    },
    {
      id: 'vscode',
      label: 'GitHub Copilot (VS Code)',
      steps: [
        'Click Add to VS Code. When VS Code asks, click Install, then sign in to Memex in your browser.',
      ],
      note: 'You use Memex from Copilot Chat in Agent mode.',
      thenSay: setupLine(),
      primary: {
        block: url,
        literal: true,
        action: { kind: 'link', label: 'Add to VS Code', href: vscodeInstallLink(url) },
      },
      fallback: {
        instruction:
          "If VS Code doesn't open, add this to .vscode/mcp.json in your project, click Start above the memex entry, then sign in to Memex.",
        text: vscodeMcpJson(url),
      },
    },
    {
      id: 'cursor',
      label: 'Cursor',
      steps: ['Click Add to Cursor. When Cursor asks, click Install, then sign in to Memex in your browser.'],
      thenSay: setupLine(),
      primary: {
        block: url,
        literal: true,
        action: { kind: 'link', label: 'Add to Cursor', href: cursorInstallLink(url) },
      },
      fallback: {
        instruction:
          "If Cursor doesn't open, add this to .cursor/mcp.json in your project, then sign in to Memex from Cursor's MCP settings.",
        text: cursorMcpJson(url),
      },
    },
    claudeAppRoute(url, base),
    {
      id: 'other',
      label: 'Other',
      steps: ["Add this server URL in your agent's MCP settings, then sign in to Memex."],
      thenSay: setupLine(),
      primary: { block: url, literal: true, action: { kind: 'copy', label: 'Copy', text: url } },
    },
  ];
}
