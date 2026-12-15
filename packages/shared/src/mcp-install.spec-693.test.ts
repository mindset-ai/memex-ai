// spec-693 dec-1 / dec-2 (ac-10): the Claude Code one-paste command carries the MCP URL, a
// setup token in an Authorization header, and the Scaffold's setup line. Every other install
// route (commands, links, configs) stays token-free. spec-695 changed the command's exact
// shape, which the spec-695 install test pins.
import { describe, expect, it } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import {
  claudeCodeAddCommand,
  claudeCodeSetupCommand,
  codexAddCommand,
  codexConfigToml,
  codexSetupCommand,
  cursorInstallLink,
  cursorMcpJson,
  vscodeInstallLink,
  vscodeMcpJson,
} from './mcp-install.js';
import { setupLine } from './onboarding.js';
import { BASE_SCAFFOLD } from './scaffold-data.js';

const AC_10 = 'mindset-prod/memex-building-itself/specs/spec-693/acs/ac-10';

const MCP_URL = 'https://memex.ai/mcp';
const TOKEN = 'mxt_AbC-123_xyz';

describe('spec-693: the Claude Code one-paste command (ac-10)', () => {
  it('adds the server with the token header, then starts the agent with the setup line', () => {
    tagAc(AC_10);
    expect(claudeCodeSetupCommand(MCP_URL, TOKEN)).toContain(
      `memex ${MCP_URL} --header "Authorization: Bearer ${TOKEN}" && claude "Set me up in Memex"`,
    );
  });

  it('takes its starting line from the Scaffold, not from inline text', () => {
    tagAc(AC_10);
    const node = BASE_SCAFFOLD.promptButtons.find((b) => b.id === 'getting-started-setup-line');
    expect(node?.text).toBe('Set me up in Memex');
    expect(setupLine()).toBe(node?.text);
    expect(claudeCodeSetupCommand(MCP_URL, TOKEN).endsWith(`claude "${setupLine()}"`)).toBe(true);
  });

  it('works for a local server address with a port', () => {
    tagAc(AC_10);
    expect(claudeCodeSetupCommand('http://localhost:5173/mcp', TOKEN)).toContain(
      'memex http://localhost:5173/mcp --header',
    );
  });

  it('refuses a token that is not an mxt_ token of url-safe characters', () => {
    tagAc(AC_10);
    for (const bad of ['', 'abc', 'mxt_', 'mxt_a b', 'mxt_a"b', 'mxt_$(id)', 'mxt_a`b`', 'mxt_a;b', 'mxk_abc', 'mxt_a\nb']) {
      expect(() => claudeCodeSetupCommand(MCP_URL, bad), JSON.stringify(bad)).toThrow();
    }
  });

  it('refuses a server address that could break out of the shell word', () => {
    tagAc(AC_10);
    for (const bad of [
      'ftp://memex.ai/mcp',
      'memex.ai/mcp',
      'https://memex.ai/mcp;rm -rf ~',
      'https://memex.ai/mcp && echo',
      'https://memex.ai/$(id)',
      'https://memex.ai/mcp?a=1&b=2',
      'https://memex.ai/"mcp"',
    ]) {
      expect(() => claudeCodeSetupCommand(bad, TOKEN), bad).toThrow();
    }
  });
});

describe('spec-693 dec-2: every other install route carries no token (ac-10)', () => {
  const others: Array<[string, (url: string) => string]> = [
    ['claudeCodeAddCommand', claudeCodeAddCommand],
    ['cursorInstallLink', cursorInstallLink],
    ['cursorMcpJson', cursorMcpJson],
    ['vscodeInstallLink', vscodeInstallLink],
    ['vscodeMcpJson', vscodeMcpJson],
    ['codexAddCommand', codexAddCommand],
    ['codexSetupCommand', codexSetupCommand],
    ['codexConfigToml', codexConfigToml],
  ];

  // Decode the encoded forms too, so a token hidden in base64 or percent-encoding is still seen.
  function everyReading(out: string): string[] {
    const readings = [out];
    try {
      readings.push(decodeURIComponent(out));
      readings.push(decodeURIComponent(decodeURIComponent(out)));
    } catch {
      // not percent-encoded
    }
    for (const m of out.matchAll(/config=([^&]+)/g)) readings.push(atob(decodeURIComponent(m[1])));
    return readings;
  }

  it.each(others)('%s names the server and carries no token or Authorization header', (_name, build) => {
    tagAc(AC_10);
    const out = build(MCP_URL);
    for (const reading of everyReading(out)) {
      expect(reading).not.toMatch(/mxt_/);
      expect(reading).not.toMatch(/Authorization|Bearer/i);
    }
    // Whole-token match (split on whitespace and quotes), so another host around it cannot pass.
    expect(everyReading(out).some((r) => r.split(/[\s"'`]+/).some((token) => token === MCP_URL))).toBe(true);
  });

  it('the scan sees a token when one is there (a scan that stopped looking would also be green)', () => {
    tagAc(AC_10);
    const leaky = (url: string) => cursorInstallLink(`${url}?t=${TOKEN}`);
    expect(everyReading(leaky(MCP_URL)).some((r) => /mxt_/.test(r))).toBe(true);
  });
});
