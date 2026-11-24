// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, sep } from 'node:path';

// spec-642: every agent's install steps come from one source, agentInstallRoutes
// (utils/mcpUrl.ts, over @memex/shared's mcp-install helpers), rendered by one component
// (components/AgentInstallPicker.tsx). This guard reads the UI source and fails when any
// other file builds an install command or MCP config of its own, or brings back the retired
// npx installer / plugin / genesis-prompt flow.
const AC2 = 'mindset-prod/memex-building-itself/specs/spec-642/acs/ac-2';
const AC3 = 'mindset-prod/memex-building-itself/specs/spec-642/acs/ac-3';

const SRC = dirname(fileURLToPath(import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    if (!/\.(ts|tsx)$/.test(name)) return [];
    if (/\.test\.(ts|tsx)$/.test(name) || name.endsWith('.d.ts')) return [];
    return [path];
  });
}

const FILES = sourceFiles(SRC).map((path) => ({
  path: relative(SRC, path).split(sep).join('/'),
  text: readFileSync(path, 'utf8'),
}));

/** The one source of install steps, and the one component that renders them. */
const SOURCE = new Set(['utils/mcpUrl.ts', 'components/AgentInstallPicker.tsx']);
/** The one place the CLI may be named: Settings' CI / no-browser line. */
const HEADLESS_LINE = 'components/AgentSetupSection.tsx';

function offenders(pattern: RegExp, allowed: Set<string>): string[] {
  return FILES.filter((file) => !allowed.has(file.path) && pattern.test(file.text)).map((file) => file.path);
}

describe('spec-642: install steps have one source', () => {
  it('only mcpUrl.ts / AgentInstallPicker.tsx build agent install commands or MCP configs', () => {
    tagAc(AC2);
    expect(FILES.length).toBeGreaterThan(100); // the walk really read the tree
    expect(offenders(/claude mcp add/, SOURCE)).toEqual([]);
    expect(offenders(/codex mcp add/, SOURCE)).toEqual([]);
    expect(offenders(/mcpServers|mcp_servers/, SOURCE)).toEqual([]);
    expect(offenders(/mcp-remote"|'mcp-remote'|YOUR_TOKEN_HERE/, SOURCE)).toEqual([]);
    expect(
      offenders(
        /\b(claudeCodeAddCommand|codexAddCommand|codexConfigToml|cursorInstallLink|cursorMcpJson|vscodeInstallLink|vscodeMcpJson)\b/,
        new Set(['utils/mcpUrl.ts']),
      ),
    ).toEqual([]);
  });

  it('the npx installer appears only in the Settings headless line; no plugin or genesis prompt', () => {
    tagAc(AC3);
    expect(offenders(/memex-ai install/, new Set([HEADLESS_LINE]))).toEqual([]);
    const settings = FILES.find((file) => file.path === HEADLESS_LINE)!.text;
    expect(settings.match(/npx -y memex-ai install/g)).toHaveLength(1);
    expect(offenders(/claude plugin (install|marketplace)/, new Set())).toEqual([]);
    expect(offenders(/genesisPrompt|PLUGIN_AUTO_UPDATE_STEPS|buildClaudeCodePrompt/, new Set())).toEqual([]);
    expect(FILES.some((file) => file.path === 'utils/genesisPrompt.ts')).toBe(false);
  });
});
