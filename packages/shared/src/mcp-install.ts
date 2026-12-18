// spec-631: how each coding agent installs Memex, derived from an environment's MCP URL.
// These links carry only the server URL, never a token or anything about the user.
//
// spec-693 dec-1: the one exception is `claudeCodeSetupCommand`, Claude Code's add command on
// Getting Started and in Settings. It carries a personal `mxt_` setup token so the agent is
// connected with no second sign-in inside it (the step most new people never got past). The token is minted only when the person clicks Copy, is labelled and
// revocable in Settings, and stops working if it is not used within 24 hours. Every other
// builder here stays token-free (dec-2), and no other command, link or config may carry one.

import { setupLine } from './onboarding.js';

export const MEMEX_PROD_BASE_URL = 'https://memex.ai';
export const CLAUDE_DIRECTORY_URL = 'https://claude.ai/directory/memex';
export const CLAUDE_CUSTOM_CONNECTOR_URL =
  'https://claude.ai/customize/connectors?modal=add-custom-connector';

/** Adds Memex for every project on the machine (user scope), signing in from the agent. */
export function claudeCodeAddCommand(mcpUrl: string): string {
  return `claude mcp add --scope user --transport http memex ${mcpUrl}`;
}

// The setup command is pasted into a shell, so every part placed in it is checked, not trusted.
const SETUP_TOKEN_RE = /^mxt_[A-Za-z0-9_-]+$/;
const SHELL_SAFE_URL_RE = /^https?:\/\/[A-Za-z0-9.:/_-]+$/;
const QUOTE_UNSAFE_RE = /["'\\$`!\n\r]/;

function checkedSetupLine(mcpUrl: string, token: string): void {
  if (!SETUP_TOKEN_RE.test(token)) {
    throw new Error('claudeCodeSetupCommand: the token must be mxt_ followed by url-safe characters');
  }
  if (!SHELL_SAFE_URL_RE.test(mcpUrl)) {
    throw new Error(`claudeCodeSetupCommand: "${mcpUrl}" is not a plain http(s) server address`);
  }
}

function checkedStartLine(): string {
  const line = setupLine();
  if (QUOTE_UNSAFE_RE.test(line)) {
    throw new Error('claudeCodeStartCommand: the setup line holds a character unsafe inside quotes');
  }
  return line;
}

/**
 * spec-693 dec-1 / spec-695: Getting Started's step 1 for Claude Code. It adds Memex for every
 * project with the setup token in an Authorization header, so no sign-in is needed inside the
 * agent. It is only the add: starting the agent is step 2 (claudeCodeStartCommand). Double
 * quotes and no `$`, `;` or `&&`, so the same line runs in macOS and Linux shells, Windows
 * PowerShell and cmd. Throws on a token or URL that could break out of its shell word.
 */
export function claudeCodeSetupCommand(mcpUrl: string, token: string): string {
  checkedSetupLine(mcpUrl, token);
  return `${claudeCodeAddCommand(mcpUrl)} --header "Authorization: Bearer ${token}"`;
}

/** spec-695: Getting Started's step 2 for Claude Code: start it on the setup line. */
export function claudeCodeStartCommand(): string {
  return `claude "${checkedStartLine()}"`;
}

/** spec-695: Getting Started's step 2 for Codex: start it on the setup line. */
export function codexStartCommand(): string {
  return `codex "${checkedStartLine()}"`;
}

export function cursorInstallLink(mcpUrl: string): string {
  const config = btoa(JSON.stringify({ url: mcpUrl }));
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=memex&config=${encodeURIComponent(config)}`;
}

/** Served through VS Code's https redirect so a browser will follow it. */
export function vscodeInstallLink(mcpUrl: string): string {
  const config = JSON.stringify({ name: 'memex', type: 'http', url: mcpUrl });
  const link = `vscode:mcp/install?${encodeURIComponent(config)}`;
  return `https://vscode.dev/redirect?url=${encodeURIComponent(link)}`;
}

/** spec-634: the MCP config VS Code writes for this server (`code --add-mcp`), URL only. */
export function vscodeMcpJson(mcpUrl: string): string {
  return JSON.stringify({ servers: { memex: { type: 'http', url: mcpUrl } } }, null, 2);
}

/** spec-634: adds Memex to Codex as a Streamable HTTP server. Sign-in is `codex mcp login memex`. */
export function codexAddCommand(mcpUrl: string): string {
  return `codex mcp add memex --url ${mcpUrl}`;
}

/** spec-634: the Codex config.toml entry for this server, URL only. Codex signs in with OAuth. */
export function codexConfigToml(mcpUrl: string): string {
  return `[mcp_servers.memex]\nurl = "${mcpUrl}"`;
}

/** spec-634: the MCP config Cursor reads for this server, URL only. Cursor signs in through the browser. */
export function cursorMcpJson(mcpUrl: string): string {
  return JSON.stringify({ mcpServers: { memex: { url: mcpUrl } } }, null, 2);
}
