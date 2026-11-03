// @vitest-environment node
// spec-583 t-8 (ac-23) — a criterion revised IN PLACE draws no supersession edge on the
// Spec map: no self-loop, no edge to another criterion.
//
// Since spec-583 dec-5, accepting a supersession with a replacement rewrites the
// criterion under the same handle, so there is no successor to point at. The read
// carries the change as `revision` (decision + when) and leaves `supersession` null —
// the map must not turn the revision into an edge, and a real (legacy or retire-only)
// supersession must still draw one. The positive control is what keeps the absence
// assertion from passing on a map that draws no supersession edges at all.

import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import type { AcWithVerification } from '../api/acs';
import type { DocWithGraph } from '../api/types';
import { buildSpecViewModel } from './specViewModel';

const AC_23 = 'mindset-prod/memex-building-itself/specs/spec-583/acs/ac-23';

const ac = (id: string, seq: number, extra: Partial<AcWithVerification> = {}): AcWithVerification =>
  ({ ac: { id, seq, status: 'active', kind: 'implementation', statement: id }, canonicalRef: id,
     tests: [], verificationState: 'untested', daysSinceLastRun: null,
     parents: [{ kind: 'decision', id: 'd1' }], supersession: null, revision: null, ...extra } as AcWithVerification);

const doc = {
  id: 'doc', handle: 'spec-1', status: 'build', sections: [],
  decisions: [{ id: 'd1', seq: 1, docId: 'doc', title: 'd1', status: 'resolved' }],
  tasks: [],
} as unknown as DocWithGraph;

const supersessionEdges = (acs: AcWithVerification[]) =>
  buildSpecViewModel({ doc, acs, issues: [], comments: { sections: [], decisions: [], tasks: [] } })
    .links.filter((l) => l.kind === 'ac-supersession');

describe('spec-583 t-8 — the map and a revised criterion (ac-23)', () => {
  it('draws no supersession edge for a criterion revised in place', () => {
    tagAc(AC_23);
    const revised = ac('a1', 1, { revision: { byDecisionId: 'd1', at: '2026-10-16T12:00:00Z' } });
    expect(supersessionEdges([revised, ac('a2', 2)])).toEqual([]);
  });

  it('still draws the edge for a real supersession (positive control)', () => {
    tagAc(AC_23);
    const retired = ac('a1', 1, {
      ac: { id: 'a1', seq: 1, status: 'superseded', kind: 'implementation', statement: 'a1' } as AcWithVerification['ac'],
      supersession: { byDecisionId: 'd1', successorAcId: 'a2' },
    });
    expect(supersessionEdges([retired, ac('a2', 2)])).toEqual([{ kind: 'ac-supersession', from: 'a1', to: 'a2' }]);
  });
});

describe('spec-583 t-13 — a criterion revised from another Spec (PR #865 review)', () => {
  it("keeps the criterion on Y's map and draws no edge to the other Spec's decision", () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-583/acs/ac-29');
    // After a cross-Spec accept the criterion's parents include X's decision, which
    // this map does not hold.
    const revised = ac('a1', 1, {
      parents: [{ kind: 'decision', id: 'd1' }, { kind: 'decision', id: 'x-dec' }],
      revision: { byDecisionId: 'x-dec', at: '2026-10-19T12:00:00Z', crossSpecCause: { specHandle: 'spec-7', decisionHandle: 'dec-2' } },
    });
    const model = buildSpecViewModel({ doc, acs: [revised], issues: [], comments: { sections: [], decisions: [], tasks: [] } });

    // Positive first: the own-decision edge is there.
    expect(model.links).toContainEqual({ kind: 'decision-ac', from: 'd1', to: 'a1' });
    expect(model.links.some((l) => l.from === 'x-dec' || l.to === 'x-dec')).toBe(false);
  });
});
