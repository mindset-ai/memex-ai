// spec-673 ac-12: a UI built with VITE_SELF_HOSTED=1 never auto-logs in as the dev user,
// and derives its MCP / install URLs from the page's own origin.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { isDevAuthBypass } from './components/AuthContext';
import { deriveInstallBase, deriveMcpUrl, selfHostedOrigin } from './utils/mcpUrl';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-673/acs/ac-${n}`;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('dev auto-login on a self-hosted build', () => {
  it('is off on a self-hosted build without a Google client', () => {
    tagAc(AC(12));
    tagAc(AC(2));
    vi.stubEnv('VITE_GOOGLE_CLIENT_ID', '');
    vi.stubEnv('VITE_SELF_HOSTED', '1');
    expect(isDevAuthBypass()).toBe(false);
  });

  it('stays on for local dev without a Google client (unchanged)', () => {
    tagAc(AC(12));
    tagAc(AC(6));
    vi.stubEnv('VITE_GOOGLE_CLIENT_ID', '');
    vi.stubEnv('VITE_SELF_HOSTED', '');
    expect(isDevAuthBypass()).toBe(true);
  });

  it('is off whenever a Google client is configured (unchanged)', () => {
    tagAc(AC(12));
    tagAc(AC(6));
    vi.stubEnv('VITE_GOOGLE_CLIENT_ID', 'client-id');
    vi.stubEnv('VITE_SELF_HOSTED', '');
    expect(isDevAuthBypass()).toBe(false);
  });
});

describe('MCP and install URLs on a self-hosted build', () => {
  it('come from the page origin when VITE_SELF_HOSTED=1', () => {
    tagAc(AC(12));
    expect(selfHostedOrigin('1')).toBe(window.location.origin);
    expect(deriveInstallBase(undefined, undefined, 'https://memex.example.com/')).toBe(
      'https://memex.example.com',
    );
    expect(deriveMcpUrl(undefined, undefined, 'https://memex.example.com')).toBe(
      'https://memex.example.com/mcp',
    );
  });

  it('are unchanged without the flag', () => {
    tagAc(AC(12));
    tagAc(AC(6));
    expect(selfHostedOrigin(undefined)).toBeUndefined();
    expect(selfHostedOrigin('')).toBeUndefined();
    expect(deriveMcpUrl('https://memex.ai/api')).toBe('https://memex.ai/mcp');
  });
});
