import { describe, expect, it } from 'vitest';
import { agentInstallRoutes } from './mcpUrl';

// spec-634: Codex is offered on Getting Started with its documented remote MCP setup.
describe('Codex install route', () => {
  const url = 'https://memex.ai/mcp';
  const codex = agentInstallRoutes(url, 'https://memex.ai').find((route) => route.id === 'codex')!;

  it('offers a copyable codex mcp add command for this environment that starts Codex on the setup line, with no token', () => {
    // spec-695: the command also starts Codex with "Set me up in Memex".
    const command = 'codex mcp add memex --url https://memex.ai/mcp && codex "Set me up in Memex"';
    expect(codex.label).toBe('Codex');
    expect(codex.primary).toEqual({
      block: command,
      literal: true,
      action: { kind: 'copy', label: 'Copy', text: command },
    });
    expect(JSON.stringify(codex)).not.toMatch(/mxt_|bearer|token/i);
  });

  it('tells people to sign in with codex mcp login, and gives a config.toml fallback', () => {
    expect(codex.steps.join(' ')).toContain('codex mcp login memex');
    expect(codex.fallback?.text).toBe('[mcp_servers.memex]\nurl = "https://memex.ai/mcp"');
  });

  it('comes straight after Claude Code in the agent list (spec-695)', () => {
    const ids = agentInstallRoutes(url, 'https://memex.ai').map((route) => route.id);
    expect(ids.indexOf('codex')).toBe(1);
  });
});
