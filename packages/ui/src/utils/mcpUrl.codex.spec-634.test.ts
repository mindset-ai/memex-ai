import { describe, expect, it } from 'vitest';
import { agentInstallRoutes } from './mcpUrl';

// spec-634: Codex is offered on Getting Started with its documented remote MCP setup.
// spec-695: two steps. Step 1 (`primary`) only adds Memex; step 2 (`start`) starts Codex on the
// setup line.
describe('Codex install route', () => {
  const url = 'https://memex.ai/mcp';
  const codex = agentInstallRoutes(url, 'https://memex.ai').find((route) => route.id === 'codex')!;

  it('offers a copyable codex mcp add command for this environment, then a start line on the setup words, with no token', () => {
    const command = 'codex mcp add memex --url https://memex.ai/mcp';
    expect(codex.label).toBe('Codex');
    expect(codex.primary).toEqual({
      block: command,
      literal: true,
      action: { kind: 'copy', label: 'Copy', text: command },
    });
    // The add command does not start Codex; step 2 does, in a terminal.
    expect(command).not.toContain('&&');
    expect(codex.addTitle).toBe('Add Memex to Codex');
    expect(codex.start).toEqual({
      title: 'Start Codex with Memex',
      text: expect.stringContaining('run this'),
      line: 'codex "Set me up in Memex"',
      command: true,
    });
    expect(JSON.stringify(codex)).not.toMatch(/mxt_|bearer|token/i);
  });

  it('tells people to sign in with codex mcp login, and gives a config.toml fallback', () => {
    expect(codex.text).toContain('codex mcp login memex');
    expect(codex.fallback?.instruction).toContain('~/.codex/config.toml');
    expect(codex.fallback?.instruction).toContain('codex mcp login memex');
    expect(codex.fallback?.text).toBe('[mcp_servers.memex]\nurl = "https://memex.ai/mcp"');
  });

  it('comes straight after Claude Code in the agent list (spec-695)', () => {
    const ids = agentInstallRoutes(url, 'https://memex.ai').map((route) => route.id);
    expect(ids.indexOf('codex')).toBe(1);
  });
});
