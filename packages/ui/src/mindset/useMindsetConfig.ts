// spec-585 t-4/t-6: which engine each agent surface uses, read once per page per
// Memex from the server's `…/mindset/config`. The switch is server-owned (ac-17);
// the UI only follows it.
import { useEffect, useState } from 'react';
import type { GuidanceBlock } from '@memex/shared';
import { tenantBase } from '../api/http';
import { fetchMindsetConfig, type MindsetUiConfig } from './api';

const cache = new Map<string, Promise<MindsetUiConfig>>();

/** `undefined` while loading; a config with every engine 'legacy' if the read fails,
 *  so a broken config route never takes the agents down with it. */
export function useMindsetConfig(tenant?: string): MindsetUiConfig | undefined {
  const key = tenant ?? tenantBase() ?? '';
  const [config, setConfig] = useState<MindsetUiConfig | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    if (!cache.has(key)) {
      cache.set(
        key,
        fetchMindsetConfig(tenant).catch(() => {
          cache.delete(key);
          return { status: 'off', engines: {} } as unknown as MindsetUiConfig;
        }),
      );
    }
    void cache.get(key)!.then((c) => {
      if (!cancelled) setConfig(c);
    });
    return () => {
      cancelled = true;
    };
  }, [key, tenant]);
  return config;
}

/** spec-585 dec-7: Org-appended guidance reaches a Mindset agent per turn as the
 *  `orgGuidance` situational-awareness value — never baked into the synced
 *  definition, which every tenant on the Environment shares. Prompt-Button-targeted
 *  blocks belong to their buttons, not the agent. */
export function orgGuidanceText(blocks: readonly GuidanceBlock[]): string | undefined {
  const lines = blocks
    .filter((b) => b.source === 'org' && b.enabled && !(b.target as { button?: string }).button)
    .sort((a, b) => a.order - b.order)
    .map((b) => `${b.emphasis === 'dont' ? "Don't: " : b.emphasis === 'do' ? 'Do: ' : ''}${b.text.trim()}`);
  if (lines.length === 0) return undefined;
  const text = lines.join('\n');
  return text.length > 4000 ? `${text.slice(0, 3999)}…` : text;
}
