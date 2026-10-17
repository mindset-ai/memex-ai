// spec-583 t-4 (ac-16, ac-6, dec-5 point 7) — the "· N revised" qualifier.
//
// A criterion revised in place stays in the live set, so — unlike a superseded one —
// it is not removed from the maths. What a reader needs beside the coverage figure is
// how many criteria CHANGED meaning and have not been re-proven since: those are the
// ones whose old green no longer counts. Once a pass after the revision lands, the
// criterion drops out of the count; the revision itself stays on the record.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import {
  coverageAnnotationLabels,
  coverageAnnotationSuffix,
  countRevisedUnproven,
  revisedCountLabel,
} from './ac-coverage.js';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-583/acs/ac-${n}`;

const row = (state: string, revised: boolean, status = 'active') => ({
  ac: { status },
  verificationState: state,
  revision: revised ? { byDecisionId: 'd', at: '2026-10-16T00:00:00Z' } : null,
});

describe('spec-583 t-4 — the revised qualifier', () => {
  it('labels a positive count and renders nothing at zero', () => {
    tagAc(AC(16));
    expect(revisedCountLabel(1)).toBe('1 revised');
    expect(revisedCountLabel(3)).toBe('3 revised');
    expect(revisedCountLabel(0)).toBeNull();
  });

  it('sits right after superseded in the annotation order, and is silent at zero', () => {
    tagAc(AC(16));
    tagAc(AC(6));
    expect(coverageAnnotationLabels({ superseded: 1, revised: 2, overrides: 1, reopens: 0 })).toEqual([
      '1 superseded',
      '2 revised',
      '1 gate override',
    ]);
    expect(coverageAnnotationSuffix({ superseded: 0, revised: 1, overrides: 0, reopens: 0 })).toBe(' · 1 revised');
    // A Spec with no revision reads exactly as it did before (ac-15's other half).
    expect(coverageAnnotationLabels({ superseded: 0, revised: 0, overrides: 0, reopens: 0 })).toEqual([]);
  });

  it('counts revised criteria that are not yet re-proven, and drops them once re-proven', () => {
    tagAc(AC(16));
    const rows = [
      row('untested', true), // revised, no pass after → counts
      row('failing', true), // revised, red → counts (an earlier failure still counts)
      row('verified', true), // re-proven → drops out
      row('stale', true), // re-proven, just old → drops out
      row('accepted', true), // re-accepted by a human after the revision → drops out
      row('untested', false), // never revised → not this count
      row('untested', true, 'superseded'), // not live → not this count
    ];
    expect(countRevisedUnproven(rows)).toBe(2);
  });
});
