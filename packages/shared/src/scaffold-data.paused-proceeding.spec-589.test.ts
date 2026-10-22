// spec-589 t-5 review (dec-1, dec-5, ac-15) — the header line a caller sees once
// THEY have proceeded past a pause.
//
// dec-1: `proceed` lets that person's agent calls through until the Spec is paused
// again, and the header line keeps the pause in front of the agent on every
// response. For that caller the line must still state the pause (who, when, why)
// but must not keep asking a question the person has already answered: it says
// they chose to carry on instead. Same cap, same truncation and the same name,
// date and reason handling as the asking line, because both lines lead the same
// responses.
//
// Portable [per std-22]: no handle, no path.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { renderPausedHeaderLine, renderPausedProceedingHeaderLine } from './scaffold-data.js';

const AC_15 = 'mindset-prod/memex-building-itself/specs/spec-589/acs/ac-15';

const PAUSED_AT = new Date('2026-10-21T09:30:00Z');
const PROCEEDING = '. You chose to carry on with the pause in place.';

describe('spec-589 — the paused header line for a caller who proceeded (ac-15)', () => {
  it('states who, when and why, then that the caller chose to carry on — never the ask', () => {
    tagAc(AC_15);
    const line = renderPausedProceedingHeaderLine({
      by: 'Sam Placeholder',
      at: PAUSED_AT,
      reason: 'waiting on the pricing review',
    });
    expect(line).toBe(
      `⏸ PAUSED by Sam Placeholder on 21 Oct 2026: waiting on the pricing review${PROCEEDING}`,
    );
    expect(line).not.toContain('Ask before working');
  });

  it('opens exactly as the asking line does, so the pause reads the same to everyone', () => {
    tagAc(AC_15);
    const facts = { by: 'Sam Placeholder', at: PAUSED_AT, reason: 'parked for now' };
    const ask = renderPausedHeaderLine(facts);
    const proceeding = renderPausedProceedingHeaderLine(facts);
    const stem = '⏸ PAUSED by Sam Placeholder on 21 Oct 2026: parked for now';
    expect(ask.startsWith(stem)).toBe(true);
    expect(proceeding.startsWith(stem)).toBe(true);
  });

  it('truncates a long reason with an ellipsis and holds 200 characters, keeping its closing sentence', () => {
    tagAc(AC_15);
    const line = renderPausedProceedingHeaderLine({ by: 'Sam Placeholder', at: PAUSED_AT, reason: 'r'.repeat(280) });
    expect(line.length).toBe(200);
    expect(line.endsWith(`…${PROCEEDING}`)).toBe(true);
  });

  it('holds the cap even when the name alone would break it', () => {
    tagAc(AC_15);
    const line = renderPausedProceedingHeaderLine({ by: 'N'.repeat(400), at: PAUSED_AT, reason: 'r'.repeat(280) });
    expect(line.length).toBeLessThanOrEqual(200);
    expect(line.endsWith(PROCEEDING)).toBe(true);
  });

  it('collapses a multi-line reason, and stands in for a blank one', () => {
    tagAc(AC_15);
    expect(
      renderPausedProceedingHeaderLine({ by: 'Sam Placeholder', at: PAUSED_AT, reason: ' first\n\nsecond ' }),
    ).toContain(`: first second${PROCEEDING}`);
    expect(renderPausedProceedingHeaderLine({ by: 'Sam Placeholder', at: PAUSED_AT, reason: '   ' })).toBe(
      `⏸ PAUSED by Sam Placeholder on 21 Oct 2026: (no reason given)${PROCEEDING}`,
    );
  });

  it('says so when no name is recorded, and omits an invalid date', () => {
    tagAc(AC_15);
    expect(renderPausedProceedingHeaderLine({ by: null, at: PAUSED_AT, reason: 'parked' })).toBe(
      `⏸ PAUSED on 21 Oct 2026 (no name recorded): parked${PROCEEDING}`,
    );
    expect(renderPausedProceedingHeaderLine({ by: 'Sam Placeholder', at: new Date('x'), reason: 'parked' })).toBe(
      `⏸ PAUSED by Sam Placeholder: parked${PROCEEDING}`,
    );
  });

  it('truncates by grapheme: a ZWJ emoji is kept whole or dropped whole', () => {
    tagAc(AC_15);
    const unit = '👩‍👩‍👧';
    const line = renderPausedProceedingHeaderLine({ by: 'Sam Placeholder', at: PAUSED_AT, reason: unit.repeat(200) });
    expect(line.length).toBeLessThanOrEqual(200);
    const kept = line.slice(line.indexOf(': ') + 2, line.indexOf('…'));
    expect(kept).toBe(unit.repeat(kept.length / unit.length));
  });
});
