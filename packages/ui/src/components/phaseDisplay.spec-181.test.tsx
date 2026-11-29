import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { phaseDisplayName } from '../utils/phaseDisplay';

// spec-181 ac-4 — the second pipeline phase renames `plan` → `specify` at every
// UI surface. The spec-164 display-name shim that mapped `plan` → "Specify"
// collapses: with the enum value now `specify`, "Specify" is pure
// capitalisation, so the shim is a plain capitaliser with NO phase-specific
// entries. The UI must still render "Specify" everywhere it did before — now
// driven by the `specify` enum value itself.

const AC_4 = 'mindset-prod/memex-building-itself/specs/spec-181/acs/ac-4';

describe('spec-181 ac-4 — the plan→specify phase rename collapses the display shim', () => {
  it('phaseDisplayName carries NO plan→"Specify" mapping — it is a plain capitaliser', () => {
    tagAc(AC_4);
    // "Specify" comes straight from capitalising the `specify` enum value.
    expect(phaseDisplayName('specify')).toBe('Specify');
    // The old shim special-cased `plan` → "Specify". That entry is gone: a stale
    // `plan` value now capitalises to "Plan", proving no plan→"Specify" mapping
    // survives.
    expect(phaseDisplayName('plan')).toBe('Plan');
    expect(phaseDisplayName('plan')).not.toBe('Specify');
  });
});
