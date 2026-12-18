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
  claudeCodeStartCommand,
  codexAddCommand,
  codexConfigToml,
  codexStartCommand,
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
// spec-634: each agent gets one primary action and, where the action can fail to open the
// agent, a configuration to copy instead. The Claude directory lists production only, so other
// HTTPS environments add a custom connector, and Claude cannot reach a local or plain-HTTP
// server at all.
// spec-695: every agent is two steps, each with one thing to copy or click: add Memex to the
// agent, then start the agent on the setup line. Getting Started, Settings and the onboarding
// wizard all render them through AgentInstallPicker.
export type AgentClientId = 'claude-code' | 'codex' | 'vscode' | 'cursor' | 'claude-app' | 'other';

export type AgentInstallAction =
  | { kind: 'copy'; label: string; text: string }
  | { kind: 'link'; label: string; href: string };

/** spec-695: step 2, the line that starts the agent once Memex is added. */
export interface AgentStart {
  /** Step 2's heading. */
  title: string;
  /** Where to put the line. */
  text: string;
  /** The line to copy: a terminal command, or words to send in the agent's chat. */
  line: string;
  /** True when `line` is run in a terminal; false when it is sent in the agent's chat. */
  command: boolean;
}

export interface AgentInstallRoute {
  id: AgentClientId;
  label: string;
  /** Step 1's heading. */
  addTitle: string;
  /** Step 1's instruction, one or two sentences. */
  text: string;
  /**
   * spec-695: this agent's step 1 is the Claude Code add command (SetupCommand), whose token is
   * minted when Copy is clicked, so there is no finished text to put in `primary`.
   */
  setupCommand?: true;
  /** The block and its one action. Absent when this agent cannot connect to this environment. */
  primary?: { block: string; literal: boolean; action: AgentInstallAction };
  /** Values to copy into a form the agent shows, in order. */
  fields?: { label: string; name: string; value: string }[];
  /** A configuration to copy when the primary action does not open the agent. */
  fallback?: { instruction: string; text: string };
  /** The agent to use instead, when this one cannot connect here. */
  instead?: AgentClientId;
  /** Step 2. Absent when this agent cannot connect to this environment. */
  start?: AgentStart;
}

/** The token-free Claude Code install command, for a quiet "connect your agent" link. */
export function claudeCodeInstallCommand(url: string = mcpUrl): string {
  return claudeCodeAddCommand(url);
}

/**
 * spec-695: clears an older Claude Code entry, for someone who added Memex before. `claude mcp
 * add` refuses a name that exists, and a folder's own (local) entry beats a user-scope one, so
 * both scopes are removed. Kept out of step 1: a new person has neither.
 */
export function claudeCodeRemoveCommands(): string[] {
  return ['claude mcp remove --scope local memex', 'claude mcp remove --scope user memex'];
}

/** Shown in place of the setup token until Copy mints a real one. */
export const TOKEN_MASK = 'mxt_••••••••';
const MASK_PLACEHOLDER = 'mxt_MASKED';

/** Claude Code's step 1 as shown before Copy: the real shape, with the token masked. */
export function maskedSetupCommand(url: string): string {
  return claudeCodeSetupCommand(url, MASK_PLACEHOLDER).replace(MASK_PLACEHOLDER, TOKEN_MASK);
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

const SEND_IT = "Paste this into your agent's chat and send it.";

/** Step 2 for an agent that is started from its chat, not a terminal. */
function sayInChat(label: string, where: string): AgentStart {
  return { title: `Start ${label} with Memex`, text: `${where} ${SEND_IT}`.trim(), line: setupLine(), command: false };
}

function claudeAppRoute(url: string, base: string): AgentInstallRoute {
  const route = { id: 'claude-app', label: 'Claude app', addTitle: 'Add Memex to the Claude app' } as const;
  const start = sayInChat('the Claude app', 'Start a new chat.');
  if (base === MEMEX_PROD_BASE_URL) {
    return {
      ...route,
      text: 'Click Add to Claude, then Connect, then sign in to Memex.',
      start,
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
      text: "Claude app can't connect to a Memex running on this computer, because Claude needs a public HTTPS address. Use Claude Code or another agent on this computer instead.",
      instead: 'claude-code',
    };
  }
  return {
    ...route,
    text: "Open Claude's connector settings and add a custom connector with this name and URL. Click Connect, then sign in to Memex.",
    start,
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
  const codex = codexAddCommand(url);
  return [
    {
      id: 'claude-code',
      label: 'Claude Code',
      addTitle: 'Add Memex to Claude Code',
      text: 'Paste this into a terminal. It adds Memex for every project on this computer, already signed in. Your personal token goes in when you copy.',
      setupCommand: true,
      start: {
        title: 'Start Claude Code with Memex',
        text: "In the folder of the project you're working on, run this. Claude Code opens and starts on it straight away.",
        line: claudeCodeStartCommand(),
        command: true,
      },
    },
    {
      id: 'codex',
      label: 'Codex',
      addTitle: 'Add Memex to Codex',
      text: 'Paste this into a terminal, then sign in to Memex when your browser opens. If it does not open, run codex mcp login memex.',
      primary: { block: codex, literal: true, action: { kind: 'copy', label: 'Copy', text: codex } },
      fallback: {
        instruction:
          "Using the Codex IDE extension? Add a Streamable HTTP server named memex with this URL in its MCP settings, then select Authenticate. If the codex command isn't available, add this to ~/.codex/config.toml, then run codex mcp login memex.",
        text: codexConfigToml(url),
      },
      start: {
        title: 'Start Codex with Memex',
        text: "In the folder of the project you're working on, run this. Codex opens and starts on it straight away.",
        line: codexStartCommand(),
        command: true,
      },
    },
    {
      id: 'vscode',
      label: 'GitHub Copilot (VS Code)',
      addTitle: 'Add Memex to VS Code',
      text: 'Click Add to VS Code. When VS Code asks, click Install, then sign in to Memex in your browser.',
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
      start: sayInChat('Copilot', 'Open Copilot Chat in Agent mode.'),
    },
    {
      id: 'cursor',
      label: 'Cursor',
      addTitle: 'Add Memex to Cursor',
      text: 'Click Add to Cursor. When Cursor asks, click Install, then sign in to Memex in your browser.',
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
      start: sayInChat('Cursor', 'Open the Agent chat.'),
    },
    claudeAppRoute(url, base),
    {
      id: 'other',
      label: 'Other',
      addTitle: 'Add Memex to your agent',
      text: "Add this server URL in your agent's MCP settings, then sign in to Memex.",
      primary: { block: url, literal: true, action: { kind: 'copy', label: 'Copy', text: url } },
      start: sayInChat('your agent', ''),
    },
  ];
}
