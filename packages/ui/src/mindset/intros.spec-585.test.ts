// spec-585 QA 2026-11-18: every Mindset agent showed the element's generic "Start a
// conversation with … to see how it responds." where the legacy shell showed a per-agent
// intro card. The host now hands the element its intro as `empty-state` text.
import { describe, it, expect } from 'vitest';
import { MINDSET_AGENTS } from '@memex/shared';
import { introText } from './intros';

describe('introText', () => {
  it('gives every Mindset agent a lead line and one line per bullet', () => {
    for (const { mode } of MINDSET_AGENTS) {
      const lines = introText(mode).split('\n');
      expect(lines.length, mode).toBeGreaterThanOrEqual(2);
      expect(lines[0], mode).not.toMatch(/^•/);
      for (const l of lines.slice(1)) expect(l, mode).toMatch(/^• \S/);
      expect(introText(mode).length, mode).toBeLessThanOrEqual(1000);
    }
  });
});
