// spec-585 t-4 (ac-11, ac-15): the element is loaded once per page; the theme is
// read from what Memex ships.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tagAc } from '@memex-ai-ac/vitest';

const SPEC = 'mindset-prod/memex-building-itself/specs/spec-585';
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;
const ON = { status: 'on' as const, host: 'eu.mindset.ai', engines: {} as never };

beforeEach(() => {
  vi.resetModules();
  document.head.querySelectorAll('script[data-mindset-sdk]').forEach((s) => s.remove());
});

describe('loadMindsetElement', () => {
  it('a failed load rejects (so the host shows unavailable) and does not stick', async () => {
    tagAc(AC(11));
    tagAc(AC(16));
    const { loadMindsetElement } = await import('./element');
    // Runs before the success test defines the tag (the registry is per-document).
    expect(customElements.get('mindset-agent')).toBeUndefined();
    const first = loadMindsetElement(ON);
    document.head.querySelector('script[data-mindset-sdk]')!.dispatchEvent(new Event('error'));
    await expect(first).rejects.toThrow(/could not be loaded/);
    expect(document.head.querySelectorAll('script[data-mindset-sdk]')).toHaveLength(0);
  });

  it('is refused, not guessed, when Mindset is off', async () => {
    tagAc(AC(16));
    const { loadMindsetElement } = await import('./element');
    expect(customElements.get('mindset-agent')).toBeUndefined();
    await expect(loadMindsetElement({ status: 'off', engines: {} as never })).rejects.toThrow(/not configured/);
  });

  it('injects exactly one SDK script from the configured host, however many surfaces mount', async () => {
    tagAc(AC(11));
    const { loadMindsetElement } = await import('./element');
    const loads = [loadMindsetElement(ON), loadMindsetElement(ON), loadMindsetElement(ON)];
    const scripts = document.head.querySelectorAll('script[data-mindset-sdk]');
    expect(scripts).toHaveLength(1);
    expect((scripts[0] as HTMLScriptElement).src).toBe('https://eu.mindset.ai/sdk/mindset-agent.js');
    // The bundle registers the tag on load.
    customElements.define('mindset-agent', class extends HTMLElement {});
    scripts[0].dispatchEvent(new Event('load'));
    await Promise.all(loads);
  });
});

describe('theme.css — every channel read from what Memex ships (std-49)', () => {
  const theme = readFileSync(join(__dirname, 'theme.css'), 'utf8');
  const memexCss = readFileSync(join(__dirname, '..', 'index.css'), 'utf8');
  const memexChannels = new Set([...memexCss.matchAll(/(--ch-[a-z0-9-]+)\s*:/g)].map((m) => m[1]));

  it('inherits each channel it sets, and only channels Memex itself defines', () => {
    tagAc(AC(15));
    const set = [...theme.matchAll(/(--ch-[a-z0-9-]+)\s*:\s*([^;]+);/g)];
    expect(set.length).toBeGreaterThan(40);
    for (const [, channel, value] of set) {
      expect(value.trim(), channel).toBe('inherit');
      expect(memexChannels.has(channel), `${channel} is not defined by Memex`).toBe(true);
    }
  });

  it('carries no hard-coded colour', () => {
    tagAc(AC(15));
    expect(theme).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i);
  });
});
