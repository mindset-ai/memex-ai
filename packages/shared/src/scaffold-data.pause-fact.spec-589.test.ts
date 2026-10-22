// spec-589 t-6 (dec-5, ac-18) — the pause as a FACT, and assess_spec's nudge.
//
// Two more pieces of agent-facing pause prose, here because that prose has one
// home [per std-15]:
//   - `renderPauseFact`: who, when and the full reason, on one line. list_docs
//     (verbose) puts it under a paused row; assess_spec puts it in the fact sheet.
//     Unlike the 200-character header line, it keeps the whole reason (the
//     write-time cap of 280 already bounds it).
//   - `renderPausedAssessNudge`: the nudge on a move into build, verify or done,
//     naming the two calls the user chooses between, in the same call style as
//     the `spec-paused` block and the gate's stop text.
// Both are portable [per std-22]: Memex MCP calls only, no handles of ours.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { renderPauseFact, renderPausedAssessNudge } from './index.js';

const AC_18 = 'mindset-prod/memex-building-itself/specs/spec-589/acs/ac-18';

const AT = new Date('2026-10-21T09:30:00Z');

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
    // Portable [std-22]: no handle of ours, no path.
    expect(out).not.toMatch(/\b(spec|dec|ac|t)-\d+\b|\//);
  });
});
