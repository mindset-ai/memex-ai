// spec-589 t-2 (dec-5) — the scaffold-change validator treats `paused` as a
// narrowing dimension, the way spec-542 taught it to treat `grounding`.
//
// Two private helpers read target dimensions by hand and would otherwise go
// stale silently:
//   - `isUntargeted`: a paused-only target fires on paused Specs only, so it is
//     NOT an org-global that rides every response;
//   - `sameTarget`: a target that differs from a base block ONLY by `paused` is
//     a different circumstance, so the same text there is not a duplicate.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { BASE_SCAFFOLD } from './scaffold-data.js';
import { validateScaffoldChange } from './scaffold-grounding.js';

const AC_16 = 'mindset-prod/memex-building-itself/specs/spec-589/acs/ac-16';

describe('validateScaffoldChange — paused narrows a target (spec-589)', () => {
  it('a paused-only target is not pushed back as an untargeted org-global', () => {
    tagAc(AC_16);
    const v = validateScaffoldChange(BASE_SCAFFOLD, { paused: true }, 'Say what this pause is waiting on.');
    if (v.outcome === 'incoherent') expect(v.reason).not.toMatch(/untargeted|dilut|every nudge/i);
  });

  it('a target differing from a base block only by paused is not a duplicate of it', () => {
    tagAc(AC_16);
    const base = BASE_SCAFFOLD.baseGuidance.find((b) => b.id === 'phase-intent-build');
    expect(base, 'fixture: phase-intent-build').toBeDefined();
    expect(base!.target).toEqual({ phase: 'build' });

    const v = validateScaffoldChange(BASE_SCAFFOLD, { phase: 'build', paused: true }, base!.text);
    if (v.outcome === 'incoherent') expect(v.reason).not.toMatch(/already|duplicat|repeat/i);

    // ...and the same text at the SAME target is still caught.
    const same = validateScaffoldChange(BASE_SCAFFOLD, { phase: 'build' }, base!.text);
    expect(same.outcome).toBe('incoherent');
  });
});
