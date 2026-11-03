// @vitest-environment node
// spec-589 t-9 (ac-11) — the one "Paused by {name} on {date}: {reason}" line, shared by
// the Spec page banner (full reason) and the board card's tooltip (t-8, truncated), so
// the two never disagree. Wording matches the agent header line (dec-5) for the
// no-name case; the date is the LATEST pause's ("Which date shows").

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { pauseSummary } from './pause-summary';
import { formatWhen } from './format';

const AC11 = 'mindset-prod/memex-building-itself/specs/spec-589/acs/ac-11';

const base = {
  pausedByName: 'Robin',
  pausedAt: '2026-10-20T09:00:00Z',
  pausedLatestAt: '2026-10-21T10:00:00Z',
  pauseReason: 'Waiting on the platform team',
};

describe('pauseSummary (spec-589 t-9)', () => {
  it('names who, the LATEST pause date and the reason', () => {
    tagAc(AC11);
    expect(pauseSummary(base)).toBe('Paused by Robin on 21 Oct 2026: Waiting on the platform team');
  });

  it('falls back to the start of the open pause when no latest date is known', () => {
    tagAc(AC11);
    expect(pauseSummary({ ...base, pausedLatestAt: null })).toBe(
      'Paused by Robin on 20 Oct 2026: Waiting on the platform team',
    );
  });

  it('a null or blank name reads as the agent header does: "(no name recorded)" after the date', () => {
    tagAc(AC11);
    expect(pauseSummary({ ...base, pausedByName: null })).toBe(
      'Paused on 21 Oct 2026 (no name recorded): Waiting on the platform team',
    );
    expect(pauseSummary({ ...base, pausedByName: '   ' })).toBe(
      'Paused on 21 Oct 2026 (no name recorded): Waiting on the platform team',
    );
  });

  it('a blank reason says so', () => {
    tagAc(AC11);
    expect(pauseSummary({ ...base, pauseReason: '  ' })).toBe('Paused by Robin on 21 Oct 2026: (no reason given)');
    expect(pauseSummary({ ...base, pauseReason: null })).toBe('Paused by Robin on 21 Oct 2026: (no reason given)');
  });

  it('collapses the reason to one line', () => {
    tagAc(AC11);
    expect(pauseSummary({ ...base, pauseReason: 'line one\n\n  line two\t end' })).toBe(
      'Paused by Robin on 21 Oct 2026: line one line two end',
    );
  });

  it('without maxReasonChars the reason is never truncated', () => {
    tagAc(AC11);
    const long = 'x'.repeat(280);
    expect(pauseSummary({ ...base, pauseReason: long })).toContain(long);
  });

  it('with maxReasonChars the reason is cut grapheme-safe with an ellipsis, within the cap', () => {
    tagAc(AC11);
    const family = '👨‍👩‍👧';
    const out = pauseSummary({ ...base, pauseReason: `abcdefgh${family}tail` }, { maxReasonChars: 10 });
    expect(out).toBe('Paused by Robin on 21 Oct 2026: abcdefgh…');
    const reason = out.slice('Paused by Robin on 21 Oct 2026: '.length);
    expect(reason.length).toBeLessThanOrEqual(10);
  });

  it('with no date at all it still reads cleanly', () => {
    tagAc(AC11);
    expect(pauseSummary({ ...base, pausedAt: null, pausedLatestAt: null })).toBe(
      'Paused by Robin: Waiting on the platform team',
    );
  });
});

describe('formatWhen (the one date helper both banners use)', () => {
  it('formats en-GB "21 Oct 2026" and refuses missing or invalid input', () => {
    tagAc(AC11);
    expect(formatWhen('2026-10-21T10:00:00Z')).toBe('21 Oct 2026');
    expect(formatWhen(null)).toBeNull();
    expect(formatWhen(undefined)).toBeNull();
    expect(formatWhen('not a date')).toBeNull();
  });
});
