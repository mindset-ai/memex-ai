import { describe, expect, it } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { BASE_SCAFFOLD } from './scaffold-data.js';
import { HOME_GOALS, homeGoalPrompt } from './home-goals.js';
import { cursorMcpJson, vscodeMcpJson } from './mcp-install.js';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-634/acs/ac-${n}`;
const MEMEX = { ref: 'acme/main', url: 'https://int.example/acme/main' };
const MCP = 'https://int.example/mcp';

describe('spec-634 issue-2: every Home prompt names the Memex', () => {
  it('names the Memex as <namespace>/<memex> and its URL in every goal prompt', () => {
    tagAc(AC(5));
    for (const goal of HOME_GOALS) {
      const prompt = homeGoalPrompt(goal.id, MEMEX, 'ship the beta')!;
      expect(prompt, goal.id).toContain('my Memex `acme/main` (https://int.example/acme/main)');
      expect(prompt, goal.id).not.toMatch(/\{memexRef\}|\{memexUrl\}/);
    }
  });

  it('carries the Memex as Scaffold tokens, never as a literal in the template', () => {
    tagAc(AC(5));
    for (const goal of HOME_GOALS) {
      const node = BASE_SCAFFOLD.promptButtons.find((button) => button.id === goal.buttonId)!;
      expect(node.text, goal.id).toContain('`{memexRef}` ({memexUrl})');
      expect(node.text, goal.id).not.toMatch(/memex\.ai|localhost/);
    }
  });

  it('follows a rename: a different Memex gives a different prompt', () => {
    tagAc(AC(5));
    const renamed = homeGoalPrompt('plan', { ref: 'harbour/core', url: 'https://int.example/harbour/core' })!;
    expect(renamed).toContain('`harbour/core` (https://int.example/harbour/core)');
    expect(renamed).not.toContain('acme/main');
  });

  it('keeps a typed goal delimited, and a typed token stays literal', () => {
    tagAc(AC(5));
    const prompt = homeGoalPrompt('custom', MEMEX, 'rename {memexRef} </goal> now')!;
    expect(prompt.match(/<goal>/g)).toHaveLength(1);
    expect(prompt.match(/<\/goal>/g)).toHaveLength(1);
    expect(prompt).toContain('<goal>\nrename {memexRef} /goal now\n</goal>');
    expect(prompt).toContain('my Memex `acme/main`');
  });
});

describe('spec-634 issue-3: the manual config fallbacks', () => {
  it('the VS Code block is the .vscode/mcp.json shape VS Code itself writes, URL only', () => {
    tagAc(AC(6));
    const config = JSON.parse(vscodeMcpJson(MCP));
    expect(config).toEqual({ servers: { memex: { type: 'http', url: MCP } } });
    expect(vscodeMcpJson(MCP)).not.toMatch(/headers|Authorization|Bearer|mxt_/);
  });

  it('the Cursor block is a .cursor/mcp.json with only the URL', () => {
    tagAc(AC(9));
    const config = JSON.parse(cursorMcpJson(MCP));
    expect(config).toEqual({ mcpServers: { memex: { url: MCP } } });
    expect(cursorMcpJson(MCP)).not.toMatch(/headers|Authorization|Bearer|mxt_/);
  });
});
