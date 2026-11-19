// spec-631: how each coding agent installs Memex, derived from an environment's MCP URL.
// These links carry only the server URL, never a token or anything about the user.

export const MEMEX_PROD_BASE_URL = 'https://memex.ai';
export const CLAUDE_DIRECTORY_URL = 'https://claude.ai/directory/memex';
export const CLAUDE_CUSTOM_CONNECTOR_URL =
  'https://claude.ai/customize/connectors?modal=add-custom-connector';

export function claudeCodeAddCommand(mcpUrl: string): string {
  return `claude mcp add --transport http memex ${mcpUrl}`;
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
