// spec-589 t-6 (dec-5, ac-18) — the pause as a FACT, assess_spec's nudges, and
// the list_docs pieces.
//
// Agent-facing pause prose has one home [per std-15]:
//   - `renderPauseFact`: who, when and the full reason, on one line. list_docs
//     (verbose) puts it under a paused row; assess_spec puts it in the fact sheet.
//     Unlike the 200-character header line, it keeps the whole reason (the
//     write-time cap of 280 already bounds it).
//   - `renderPausedAssessNudge`: the nudge on a move into build, verify or done,
//     naming the two calls the user chooses between and what proceed covers, in
//     step with the gate's stop text.
//   - `renderPausedProceedingAssessNudge`: the same nudge for a caller who already
//     chose to proceed past this pause (dec-1) — it says so and does not ask again.
//   - `PAUSED_LIST_PROSE`: the terse bracket segment (with the reason, ac-6), the
//     verbose marker, the header count and the omission note.
// All portable [per std-22]: Memex MCP calls only, no handles of ours.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import {
  PAUSED_LIST_PROSE,
  renderPauseFact,
  renderPausedAssessNudge,
  renderPausedProceedingAssessNudge,
} from './index.js';

const AC_18 = 'mindset-prod/memex-building-itself/specs/spec-589/acs/ac-18';
const AC_6 = 'mindset-prod/memex-building-itself/specs/spec-589/acs/ac-6';

const AT = new Date('2026-10-21T09:30:00Z');
const PORTABLE = /\b(spec|dec|ac|t)-\d+\b|\//;

describe('renderPauseFact', () => {
  it('states who, when and the full reason on one line', () => {
    tagAc(AC_18);
    expect(renderPauseFact({ by: 'Sam Placeholder', at: AT, reason: 'waiting on the pricing review' })).toBe(
      'Paused by Sam Placeholder on 21 Oct 2026: waiting on the pricing review.',
    );
  });

  it('keeps a long reason whole, up to the write-time cap, and keeps it on one line', () => {
    tagAc(AC_18);
    const reason = `${'a'.repeat(200)}\n${'b'.repeat(70)}`;
    const out = renderPauseFact({ by: 'Sam', at: AT, reason });
    expect(out).toContain('a'.repeat(200));
    expect(out).toContain('b'.repeat(70));
    expect(out).not.toContain('\n');
  });

  it('says no name was recorded rather than printing a blank one', () => {
    tagAc(AC_18);
    expect(renderPauseFact({ by: null, at: AT, reason: 'parked' })).toBe(
      'Paused on 21 Oct 2026 (no name recorded): parked.',
    );
  });
});

describe('renderPausedAssessNudge', () => {
  it.each(['build', 'verify', 'done'])('names the move into %s and both calls the user chooses between', (target) => {
    tagAc(AC_18);
    const out = renderPausedAssessNudge(target);
    expect(out).toContain(`into ${target}`);
    expect(out).toContain('spec({ verb: "unpause", ref, reason })');
    expect(out).toContain('spec({ verb: "proceed", ref, reason })');
    expect(out).not.toMatch(PORTABLE);
  });

  it('states what proceed covers, in step with the stop text: the caller, until the Spec is paused again', () => {
    tagAc(AC_18);
    expect(renderPausedAssessNudge('verify')).toMatch(/until it is paused again/);
  });
});

describe('renderPausedProceedingAssessNudge', () => {
  it.each(['build', 'verify', 'done'])('says the caller already chose to carry on, and does not ask again (%s)', (target) => {
    tagAc(AC_18);
    const out = renderPausedProceedingAssessNudge(target);
    expect(out).toContain('you chose to carry on with the pause in place');
    expect(out).toContain(target);
    expect(out).toMatch(/until it is paused again/);
    expect(out).not.toContain('spec({ verb: "proceed"');
    expect(out).not.toMatch(/\bask\b/i);
    expect(out).not.toMatch(PORTABLE);
  });
});

describe('PAUSED_LIST_PROSE — the list_docs pieces', () => {
  it('terse segment carries the reason, on one line', () => {
    tagAc(AC_18);
    tagAc(AC_6);
    expect(PAUSED_LIST_PROSE.terseSegment('waiting on the\npricing review.')).toBe(
      ' · paused: waiting on the pricing review',
    );
  });

  it('terse segment keeps the reason to 80 characters, cutting only between graphemes', () => {
    tagAc(AC_18);
    const family = '\u{1F468}‍\u{1F469}‍\u{1F467}';
    const reason = `${'r'.repeat(76)}${family}${'s'.repeat(40)}`;
    const shown = PAUSED_LIST_PROSE.terseSegment(reason).slice(' · paused: '.length);
    expect(shown.length).toBeLessThanOrEqual(80);
    expect(shown.endsWith('…')).toBe(true);
    // The ZWJ family is kept whole or dropped whole, never split.
    expect(shown.includes('‍') ? shown.includes(family) : true).toBe(true);
    expect(shown.startsWith('r'.repeat(76))).toBe(true);
  });

  it('terse segment says no reason was given rather than printing a blank one', () => {
    tagAc(AC_18);
    expect(PAUSED_LIST_PROSE.terseSegment('')).toBe(' · paused: (no reason given)');
  });

  it('verbose marker and header count', () => {
    tagAc(AC_18);
    expect(PAUSED_LIST_PROSE.verboseMarker).toBe(' · PAUSED');
    expect(PAUSED_LIST_PROSE.headerCount(2)).toBe('2 paused');
  });

  it('names the paused handles a cut-short list left out, ten at most', () => {
    tagAc(AC_18);
    expect(PAUSED_LIST_PROSE.omittedPaused(['spec-4', 'spec-9'])).toBe(
      ' Paused among those not shown: spec-4, spec-9.',
    );
    const many = Array.from({ length: 13 }, (_, i) => `spec-${i + 1}`);
    const out = PAUSED_LIST_PROSE.omittedPaused(many);
    expect(out).toContain('spec-10');
    expect(out).not.toContain('spec-11');
    expect(out).toContain('and 3 more');
    expect(PAUSED_LIST_PROSE.omittedPaused([])).toBe('');
  });
});
