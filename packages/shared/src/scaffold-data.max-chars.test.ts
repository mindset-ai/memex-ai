// The GuidanceBlock size-cap guard (spec-589 dec-5, ac-16).
//
// `maxChars` is optional data on a GuidanceBlock: nothing truncates to it at
// projection time. This guard is what makes it a cap — it fails the build on
// any base block whose text is longer than its own `maxChars`, so the fix lands
// where it belongs, in the prose.
//
// A population guard over EVERY base block, deliberately general: dec-5 added
// the field so later blocks can use it too, and a cap checked only where it was
// introduced is a cap on one block.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { BASE_SCAFFOLD } from './scaffold-data.js';
import type { GuidanceBlock } from './scaffold-model.js';

const AC_16 = 'mindset-prod/memex-building-itself/specs/spec-589/acs/ac-16';

/** The guard's predicate: every block whose text is longer than its own cap. */
function overCap(blocks: readonly GuidanceBlock[]): string[] {
  return blocks
    .filter((b) => b.maxChars !== undefined && b.text.length > b.maxChars)
    .map((b) => `${b.id}: ${b.text.length} chars, cap ${b.maxChars}`);
}

describe('GuidanceBlock.maxChars guard', () => {
  it('no base block is longer than its own maxChars', () => {
    tagAc(AC_16);
    const offenders = overCap(BASE_SCAFFOLD.baseGuidance);
    expect(offenders, `Blocks over their cap:\n  ${offenders.join('\n  ')}`).toEqual([]);
  });

  it('the guard still flags a known-bad block (a guard that stopped looking would also be green)', () => {
    tagAc(AC_16);
    const bad: GuidanceBlock = {
      kind: 'guidance_block',
      id: 'too-long',
      source: 'base',
      target: {},
      text: 'x'.repeat(11),
      maxChars: 10,
      enabled: true,
      order: 0,
    };
    const atCap: GuidanceBlock = { ...bad, id: 'at-cap', text: 'x'.repeat(10) };
    const uncapped: GuidanceBlock = { ...bad, id: 'uncapped', maxChars: undefined };

    expect(overCap([bad, atCap, uncapped])).toEqual(['too-long: 11 chars, cap 10']);
  });

  it('at least one shipped block carries a cap, so the population guard is not vacuous', () => {
    tagAc(AC_16);
    expect(BASE_SCAFFOLD.baseGuidance.filter((b) => b.maxChars !== undefined).length).toBeGreaterThan(0);
  });
});
