// spec-589 (CodeQL js/polynomial-redos on PR #886) — the pause prose strips a
// reason's closing punctuation. The reason is user text, so the strip must stay
// linear: an anchored `[.!?…]+$` regex backtracks quadratically on a long run of
// punctuation followed by another character (measured ~27s on 200k chars).
// Every renderer that splices a reason goes through the same helper, so one
// adversarial input through each public renderer pins it.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import {
  renderPausedHeaderLine,
  renderPausedProceedingHeaderLine,
  renderPauseFact,
  WORKABLE_STOP_PROSE,
} from './index.js';

const AC_HEADER = 'mindset-prod/memex-building-itself/specs/spec-589/acs/ac-15';

const HOSTILE = `${'!'.repeat(100_000)}x`;
const AT = new Date('2026-10-21T12:00:00Z');

function timed(fn: () => string): number {
  const start = performance.now();
  fn();
  return performance.now() - start;
}

describe('a reason of many "!" followed by a letter renders in linear time', () => {
  it('the header line, its proceeding variant, the fact line and the stop text each take well under a second', () => {
    tagAc(AC_HEADER);
    const pause = { by: 'Ada', at: AT, reason: HOSTILE };
    expect(timed(() => renderPausedHeaderLine(pause))).toBeLessThan(500);
    expect(timed(() => renderPausedProceedingHeaderLine(pause))).toBeLessThan(500);
    expect(timed(() => renderPauseFact(pause))).toBeLessThan(500);
    expect(timed(() => WORKABLE_STOP_PROSE.paused({ ...pause, ref: 'ns/mx/specs/spec-1' }))).toBeLessThan(500);
  });

  it('still drops only the closing run of punctuation', () => {
    tagAc(AC_HEADER);
    const line = renderPausedHeaderLine({ by: 'Ada', at: AT, reason: 'waiting on review?!…' });
    expect(line).toContain(': waiting on review. Ask before working');
    const kept = renderPausedHeaderLine({ by: 'Ada', at: AT, reason: 'v1.2 ships first' });
    expect(kept).toContain(': v1.2 ships first. Ask before working');
  });
});
