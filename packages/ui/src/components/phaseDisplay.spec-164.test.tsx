import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { phaseDisplayName } from '../utils/phaseDisplay';

// spec-181 — the phase rename collapsed the spec-164 display-name shim. The
// second phase value is now `specify` end-to-end (enum value, API payloads,
// data-tab attributes), so "Specify" falls straight out of capitalising the
// enum value. The spec-164 ACs still hold — the UI prints "Specify" everywhere
// a phase name is rendered — but the value carried underneath is now `specify`,
// not `plan`. These tests assert that NEW reality (see also the spec-181 ac-4
// test below, which pins that the shim no longer carries a plan→"Specify" entry).

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-164/acs/ac-${n}`;

describe('phaseDisplayName — a plain capitaliser (spec-181)', () => {
  it('renders "Specify" from the `specify` enum value and capitalises every phase', () => {
    tagAc(AC(11));
    tagAc('mindset-prod/memex-building-itself/specs/spec-164/acs/ac-1');
    // The former plan→"Specify" map entry is gone — "Specify" is just the
    // capitalised enum value now.
    expect(phaseDisplayName('specify')).toBe('Specify');
    expect(phaseDisplayName('draft')).toBe('Draft');
    expect(phaseDisplayName('build')).toBe('Build');
    expect(phaseDisplayName('verify')).toBe('Verify');
    expect(phaseDisplayName('done')).toBe('Done');
    // The collapsed shim no longer special-cases `plan`; a stale `plan` value
    // would now capitalise to "Plan", proving there is no plan→"Specify" entry.
    expect(phaseDisplayName('plan')).toBe('Plan');
  });
});
