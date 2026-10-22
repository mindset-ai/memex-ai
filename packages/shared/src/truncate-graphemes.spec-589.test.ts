// spec-589 t-9 (ac-11) — the one grapheme-safe truncation, shared by the agent's
// paused header line (t-2) and the UI's pause summary (the card tooltip and the
// banner), so the two surfaces can never cut the same reason differently.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { truncateGraphemes } from './index.js';

const AC11 = 'mindset-prod/memex-building-itself/specs/spec-589/acs/ac-11';

describe('truncateGraphemes (spec-589 t-9)', () => {
  it('returns text that fits unchanged', () => {
    tagAc(AC11);
    expect(truncateGraphemes('short', 5)).toBe('short');
  });

  it('keeps the total, ellipsis included, within max', () => {
    tagAc(AC11);
    const out = truncateGraphemes('abcdefghij', 6);
    expect(out).toBe('abcde…');
    expect(out.length).toBeLessThanOrEqual(6);
  });

  it('trims trailing whitespace before the ellipsis', () => {
    tagAc(AC11);
    expect(truncateGraphemes('abc   defghij', 6)).toBe('abc…');
  });

  it('never splits a grapheme: a ZWJ emoji is kept or dropped whole', () => {
    tagAc(AC11);
    const family = '👨‍👩‍👧';
    const out = truncateGraphemes(`ab${family}cdef`, 6);
    expect(out).toBe('ab…');
    expect(truncateGraphemes(`ab${family}cdef`, 2 + family.length + 1)).toBe(`ab${family}…`);
  });

  it('a non-positive max yields nothing', () => {
    tagAc(AC11);
    expect(truncateGraphemes('abc', 0)).toBe('');
  });
});
