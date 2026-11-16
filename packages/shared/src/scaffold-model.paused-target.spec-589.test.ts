// spec-589 t-2 (dec-5, ac-16) — `paused` as a GuidanceTarget dimension,
// exercised against SYNTHETIC datasets.
//
// The same split the grounding dimension drew (spec-542): this file tests the
// MECHANISM (does the projection discriminate on paused?), while
// scaffold-data.paused.spec-589.test.ts tests the shipped data (the
// `spec-paused` block, the size-cap guard, the header line, the stop text).
//
// The mechanism is one clause in `matchesNudgeTarget`, written in the same shape
// as the grounding and channel clauses, which yields every required behaviour at
// once:
//   - target.paused undefined            → matches paused and unpaused alike
//                                          (every block shipped before this Spec)
//   - target.paused set, context unknown → does NOT match: a caller that cannot
//                                          say whether the Spec is paused asserts
//                                          nothing, rather than teaching a pause
//                                          that may not exist.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import {
  toNudge,
  toNudgeBlocks,
  type GuidanceBlock,
  type ScaffoldDataset,
} from './scaffold-model.js';

const AC_16 = 'mindset-prod/memex-building-itself/specs/spec-589/acs/ac-16';

function block(id: string, target: GuidanceBlock['target'], order = 0): GuidanceBlock {
  return { kind: 'guidance_block', id, source: 'base', target, text: id.toUpperCase(), enabled: true, order };
}

/** A dataset carrying only `baseGuidance` — toNudge reads nothing else. */
function datasetOf(...blocks: GuidanceBlock[]): ScaffoldDataset {
  return {
    phases: [],
    promptBlocks: [],
    tools: [],
    transitions: [],
    baseGuidance: blocks,
    promptButtons: [],
  };
}

describe('spec-589 — paused as a nudge-target dimension (ac-16)', () => {
  it('a paused-targeted block fires only when the Spec is known to be paused', () => {
    tagAc(AC_16);
    const dataset = datasetOf(block('paused-teaching', { paused: true }));

    expect(toNudge({ dataset, phase: 'build', paused: true })).toBe('PAUSED-TEACHING');
    expect(toNudge({ dataset, phase: 'build', paused: false })).toBe('');
    // Unknown is not "unpaused" and not "paused": it asserts nothing.
    expect(toNudge({ dataset, phase: 'build' })).toBe('');
  });

  it('an untargeted block still reaches paused and unpaused Specs alike (back-compat)', () => {
    tagAc(AC_16);
    const dataset = datasetOf(block('global', {}), block('build-only', { phase: 'build' }, 1));

    for (const paused of [true, false, undefined]) {
      expect(toNudge({ dataset, phase: 'build', paused })).toBe('GLOBAL\n\nBUILD-ONLY');
    }
  });

  it('a paused match never overrides a mismatch on another dimension', () => {
    tagAc(AC_16);
    // Must stay an early `return false` in the matcher: as a positive match, a
    // paused hit would send build prose to a verify read.
    const dataset = datasetOf(block('paused-in-build', { paused: true, phase: 'build' }));

    expect(toNudge({ dataset, phase: 'verify', paused: true })).toBe('');
    expect(toNudge({ dataset, phase: 'build', paused: true })).toBe('PAUSED-IN-BUILD');
  });

  it('toNudgeBlocks returns the paused block still addressable, so the seat can cadence it', () => {
    tagAc(AC_16);
    const dataset = datasetOf(block('global', {}), block('paused-teaching', { paused: true }, 1));

    const ids = toNudgeBlocks({ dataset, phase: 'specify', paused: true }).map((b) => b.id);
    expect(ids).toEqual(['global', 'paused-teaching']);
    expect(toNudgeBlocks({ dataset, phase: 'specify', paused: false }).map((b) => b.id)).toEqual(['global']);
  });
});
