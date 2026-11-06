// @vitest-environment node
// spec-590 t-34 (issue-5, ac-53) — the one check both target-date dialogs run before a
// date leaves the page. Its words never name a format: a person sees the date in their
// locale, so "YYYY-MM-DD" means nothing to them.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { MILESTONE_TARGET_YEAR_MAX, MILESTONE_TARGET_YEAR_MIN } from '@memex/shared';
import { TARGET_DATE_BOUNDS, targetDateError } from './targetDateInput';

const AC_53 = 'mindset-prod/memex-building-itself/specs/spec-590/acs/ac-53';
const FULL = 'Enter a full date.';
const RANGE = `Choose a date between ${MILESTONE_TARGET_YEAR_MIN} and ${MILESTONE_TARGET_YEAR_MAX}.`;

describe('spec-590 t-34: targetDateError', () => {
  it('accepts a calendar date in range', () => {
    tagAc(AC_53);
    expect(targetDateError('2026-11-30', { required: true, incomplete: false })).toBeUndefined();
    expect(targetDateError(TARGET_DATE_BOUNDS.min, { required: true, incomplete: false })).toBeUndefined();
    expect(targetDateError(TARGET_DATE_BOUNDS.max, { required: true, incomplete: false })).toBeUndefined();
  });

  it('empty is fine when the date is optional, and asks for one to be chosen when it is required', () => {
    tagAc(AC_53);
    expect(targetDateError('', { required: false, incomplete: false })).toBeUndefined();
    expect(targetDateError('', { required: true, incomplete: false })).toBe('Choose a date.');
  });

  it('an incomplete entry asks for a full date, required or not', () => {
    tagAc(AC_53);
    expect(targetDateError('', { required: false, incomplete: true })).toBe(FULL);
    expect(targetDateError('2026-02-31', { required: false, incomplete: false })).toBe(FULL);
    expect(targetDateError('30/11/2026', { required: false, incomplete: false })).toBe(FULL);
  });

  it('a year outside the server bounds, however many digits, is out of range', () => {
    tagAc(AC_53);
    for (const raw of ['202020-01-01', '10000-01-01', '1969-12-31', '0001-01-01']) {
      expect(targetDateError(raw, { required: true, incomplete: false })).toBe(RANGE);
    }
  });

  it('min and max come from the shared year bounds', () => {
    tagAc(AC_53);
    expect(TARGET_DATE_BOUNDS).toEqual({
      min: `${MILESTONE_TARGET_YEAR_MIN}-01-01`,
      max: `${MILESTONE_TARGET_YEAR_MAX}-12-31`,
    });
  });

  it('no message names a date format', () => {
    tagAc(AC_53);
    const inputs = ['', '2026-02-31', '30/11/2026', '202020-01-01', '1969-12-31'];
    for (const raw of inputs) {
      for (const incomplete of [false, true]) {
        const message = targetDateError(raw, { required: true, incomplete }) ?? '';
        expect(message).not.toMatch(/YYYY|DD|MM/);
      }
    }
  });
});
