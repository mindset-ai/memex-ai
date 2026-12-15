// spec-695 dec-3 (ac-11): one Claude Code line that connects Memex for every project on the
// machine, safe to paste again, with a form for Windows shells. Codex gets the same
// add-then-start shape without a token.
import { describe, expect, it } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import {
  claudeCodeAddCommand,
  claudeCodeSetupCommand,
  claudeCodeSetupCommandWindows,
  codexAddCommand,
} from './mcp-install.js';
import * as shared from './index.js';

const AC_11 = 'mindset-prod/memex-building-itself/specs/spec-695/acs/ac-11';
const URL = 'https://memex.ai/mcp';
const TOKEN = 'mxt_AbC-123_xyz';

const BAD_TOKENS = ['', 'abc', 'mxt_', 'mxt_a b', "mxt_a'b", 'mxt_a"b', 'mxt_$(id)', 'mxt_a`b`', 'mxt_a;b', 'mxk_abc'];
const BAD_URLS = ['ftp://memex.ai/mcp', 'memex.ai/mcp', 'https://memex.ai/mcp;rm -rf ~', "https://memex.ai/'mcp'", 'https://memex.ai/$(id)'];

describe('spec-695 ac-11: the Claude Code setup line', () => {
  it('removes local and user entries, adds at user scope with the token, and starts Claude only if the add worked', () => {
    tagAc(AC_11);
    expect(claudeCodeSetupCommand(URL, TOKEN)).toBe(
      'claude mcp remove --scope local memex; claude mcp remove --scope user memex; ' +
        `claude mcp add --scope user --transport http memex ${URL} --header "Authorization: Bearer ${TOKEN}" && claude "Set me up in Memex"`,
    );
  });

  it('the token-free form, used in emails and docs, is user scope too', () => {
    tagAc(AC_11);
    expect(claudeCodeAddCommand(URL)).toBe(`claude mcp add --scope user --transport http memex ${URL}`);
  });

  it('contains no plugin command, in either form', () => {
    tagAc(AC_11);
    for (const line of [claudeCodeSetupCommand(URL, TOKEN), claudeCodeSetupCommandWindows(URL, TOKEN)]) {
      expect(line).not.toMatch(/plugin/i);
    }
  });

  it('has a Windows form one PowerShell call holds, with no $ for an outer PowerShell to expand and no &&', () => {
    tagAc(AC_11);
    const line = claudeCodeSetupCommandWindows(URL, TOKEN);
    expect(line).toBe(
      'powershell -NoProfile -ExecutionPolicy Bypass -Command "claude mcp remove --scope local memex; claude mcp remove --scope user memex; ' +
        `claude mcp add --scope user --transport http memex ${URL} --header 'Authorization: Bearer ${TOKEN}'; ` +
        "if ((Get-Variable LASTEXITCODE -ValueOnly) -eq 0) { claude 'Set me up in Memex' }\"",
    );
    expect(line.startsWith('powershell -NoProfile -ExecutionPolicy Bypass -Command "')).toBe(true);
    expect(line).not.toContain('$');
    expect(line).not.toContain('&&');
    // Exactly one pair of double quotes: the -Command argument; everything inside is single-quoted.
    expect(line.match(/"/g)).toHaveLength(2);
    expect(line.endsWith('"')).toBe(true);
  });

  it.each([
    ['unix', claudeCodeSetupCommand],
    ['windows', claudeCodeSetupCommandWindows],
  ] as const)('the %s form refuses a token or address that could break out of its quotes', (_name, build) => {
    tagAc(AC_11);
    for (const bad of BAD_TOKENS) expect(() => build(URL, bad), JSON.stringify(bad)).toThrow();
    for (const bad of BAD_URLS) expect(() => build(bad, TOKEN), bad).toThrow();
  });

  it('both forms are exported from the package index', () => {
    expect(shared.claudeCodeSetupCommandWindows).toBe(claudeCodeSetupCommandWindows);
  });
});

describe('spec-695: the Codex line', () => {
  // No `a && b`: Windows PowerShell 5.1 cannot parse it, so Codex is added, then started by hand.
  it('only adds Memex, with no token and nothing chained', () => {
    expect(codexAddCommand(URL)).toBe(`codex mcp add memex --url ${URL}`);
    expect(codexAddCommand(URL)).not.toMatch(/&&|mxt_|Bearer|Authorization/);
  });
});
