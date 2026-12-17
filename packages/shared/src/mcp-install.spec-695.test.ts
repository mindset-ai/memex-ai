// spec-695 (ac-11): Getting Started is two steps. Step 1 adds Memex to Claude Code for every
// project on the machine, already signed in; step 2 starts the agent on the setup line. Each
// is one line that every shell reads alike: nothing chained, no `$`, double quotes only.
// Clearing an older entry is help kept out of the main path (claudeCodeRemoveCommands, ui).
import { describe, expect, it } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import {
  claudeCodeAddCommand,
  claudeCodeSetupCommand,
  claudeCodeStartCommand,
  codexAddCommand,
  codexStartCommand,
} from './mcp-install.js';
import * as shared from './index.js';

const AC_11 = 'mindset-prod/memex-building-itself/specs/spec-695/acs/ac-11';
const URL = 'https://memex.ai/mcp';
const TOKEN = 'mxt_AbC-123_xyz';

const BAD_TOKENS = ['', 'abc', 'mxt_', 'mxt_a b', "mxt_a'b", 'mxt_a"b', 'mxt_$(id)', 'mxt_a`b`', 'mxt_a;b', 'mxk_abc'];
const BAD_URLS = ['ftp://memex.ai/mcp', 'memex.ai/mcp', 'https://memex.ai/mcp;rm -rf ~', "https://memex.ai/'mcp'", 'https://memex.ai/$(id)'];

// What one shell reads differently from another, or chains a second command.
const SHELL_SPECIFIC = /[;&|$`'\\!]/;

describe('spec-695 ac-11: step 1, adding Memex to Claude Code', () => {
  it('adds at user scope with the token, and does nothing else', () => {
    tagAc(AC_11);
    expect(claudeCodeSetupCommand(URL, TOKEN)).toBe(
      `claude mcp add --scope user --transport http memex ${URL} --header "Authorization: Bearer ${TOKEN}"`,
    );
  });

  it('is one line every shell reads alike: no chaining, no $, double quotes only', () => {
    tagAc(AC_11);
    const line = claudeCodeSetupCommand(URL, TOKEN);
    expect(line).not.toMatch(SHELL_SPECIFIC);
    expect(line).not.toMatch(/remove|plugin/);
    expect(line.match(/"/g)).toHaveLength(2);
  });

  it('the token-free form, used in emails and docs, is user scope too', () => {
    tagAc(AC_11);
    expect(claudeCodeAddCommand(URL)).toBe(`claude mcp add --scope user --transport http memex ${URL}`);
  });

  it('refuses a token or address that could break out of its quotes', () => {
    tagAc(AC_11);
    for (const bad of BAD_TOKENS) expect(() => claudeCodeSetupCommand(URL, bad), JSON.stringify(bad)).toThrow();
    for (const bad of BAD_URLS) expect(() => claudeCodeSetupCommand(bad, TOKEN), bad).toThrow();
  });
});

describe('spec-695 ac-11: step 2, starting the agent', () => {
  it('starts Claude Code and Codex on the setup line, the same in every shell', () => {
    tagAc(AC_11);
    expect(claudeCodeStartCommand()).toBe('claude "Set me up in Memex"');
    expect(codexStartCommand()).toBe('codex "Set me up in Memex"');
    for (const line of [claudeCodeStartCommand(), codexStartCommand()]) {
      expect(line).not.toMatch(SHELL_SPECIFIC);
      expect(line).not.toMatch(/mxt_|Bearer/);
    }
  });

  it('is exported from the package index', () => {
    expect(shared.claudeCodeStartCommand).toBe(claudeCodeStartCommand);
    expect(shared.codexStartCommand).toBe(codexStartCommand);
  });
});

describe('spec-695: the Codex line', () => {
  it('only adds Memex, with no token and nothing chained', () => {
    expect(codexAddCommand(URL)).toBe(`codex mcp add memex --url ${URL}`);
    expect(codexAddCommand(URL)).not.toMatch(/&&|mxt_|Bearer|Authorization/);
  });
});
