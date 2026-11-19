// spec-585: the element refuses an over-cap situational-awareness map entirely, so the
// host trims it first, dropping the largest droppable values and never the core ones.
import { describe, it, expect, vi } from 'vitest';
import { fitSituationalAwareness, SITUATIONAL_AWARENESS_LIMIT } from './situationalAwareness';

describe('fitSituationalAwareness', () => {
  it('passes a map under the cap through untouched', () => {
    const m = { memex: 'a/b', phase: 'build' };
    expect(fitSituationalAwareness(m)).toBe(m);
  });

  it('drops the largest droppable values until the map fits, keeping the core ones', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const m = {
      memex: 'a/b',
      specRef: 'a/b/specs/spec-1',
      orgGuidance: 'g'.repeat(7000),
      facetVocabulary: 'f'.repeat(5000),
      slack: 'connected',
    };
    const out = fitSituationalAwareness(m);
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(SITUATIONAL_AWARENESS_LIMIT);
    expect(out).toMatchObject({ memex: 'a/b', specRef: 'a/b/specs/spec-1', facetVocabulary: m.facetVocabulary, slack: 'connected' });
    expect(out.orgGuidance).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('dropped orgGuidance'));
    warn.mockRestore();
  });

  it('never drops memex, even when nothing else is left to drop', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const out = fitSituationalAwareness({ memex: 'a/b', focus: 'x'.repeat(20_000) });
    expect(out.memex).toBe('a/b');
    warn.mockRestore();
  });
});
