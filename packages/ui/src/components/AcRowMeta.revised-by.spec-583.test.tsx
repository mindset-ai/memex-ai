// spec-583 t-13 (ac-29, dec-6 point 3) — a criterion revised under another Spec's
// decision says so on its row: "revised by spec-X/dec-N".
//
// Mounted through AcRowMeta, the criterion's meta line in the Spec page's detail drawer
// [std-45] (spec-645 deleted the tabbed AC panel that also used it). The criterion's parents
// also hold the OTHER Spec's decision after the accept (spec-566 keeps that link), so
// the decision strip of this Spec's own decision must not pick it up as one of its own,
// and nothing may crash on the foreign parent (PR #865 review).

import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';

import { AcRowMeta } from './AcRowMeta';
import { DecisionAcStrip } from './DecisionAcStrip';
import { fetchAcAlignmentHistory } from '../api/client';
import type { AcWithVerification } from '../api/client';

const AC_29 = 'mindset-prod/memex-building-itself/specs/spec-583/acs/ac-29';

vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client');
  return {
    ...actual,
    fetchAcsForBrief: vi.fn(),
    fetchAcAlignmentHistory: vi.fn(),
    fetchAcTestMatrix: vi.fn().mockResolvedValue([]),
    acceptAc: vi.fn().mockResolvedValue(undefined),
    unacceptAc: vi.fn().mockResolvedValue(undefined),
  };
});
vi.mock('./ChatContext', () => ({ useChat: () => ({ addContextChip: vi.fn() }) }));

beforeEach(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  vi.mocked(fetchAcAlignmentHistory).mockResolvedValue([]);
});

function row(seq: number, cause: { specHandle: string; decisionHandle: string } | null, parents: string[]): AcWithVerification {
  return {
    ac: {
      id: `ac-uuid-${seq}`, memexId: 'mx', briefId: 'doc-uuid', seq, kind: 'implementation',
      statement: `Criterion ${seq}`, status: 'active', statementChangedAt: '2026-10-19T00:00:00Z',
      createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z',
    },
    canonicalRef: `ref-${seq}`,
    tests: [],
    verificationState: 'untested',
    daysSinceLastRun: null,
    parents: parents.map((id) => ({ kind: 'decision', id })),
    supersession: null,
    revision: { byDecisionId: parents[parents.length - 1]!, at: '2026-10-19T00:00:00Z', crossSpecCause: cause },
    servedByTaskIds: [],
    servedByTaskSeqs: [],
  } as unknown as AcWithVerification;
}

describe('spec-583 t-13 — "revised by" on the criterion row (ac-29)', () => {
  it('names the other Spec and decision on a cross-Spec revision, and nothing on a same-Spec one', async () => {
    tagAc(AC_29);
    render(
      <>
        <AcRowMeta row={row(1, { specHandle: 'spec-7', decisionHandle: 'dec-2' }, ['own-dec', 'x-dec'])} onInvestigate={() => undefined} />
        <AcRowMeta row={row(2, null, ['own-dec'])} onInvestigate={() => undefined} />
      </>,
    );

    const lines = await screen.findAllByTestId('ac-revised-by');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toHaveTextContent('revised by spec-7/dec-2');
  });

  it("does not count the foreign decision's criterion under this Spec's other decisions", () => {
    tagAc(AC_29);
    const rows = [row(1, { specHandle: 'spec-7', decisionHandle: 'dec-2' }, ['x-dec'])];
    // Positive first: the strip of the decision that DOES parent it counts it.
    const parented = render(<DecisionAcStrip acs={rows} decisionId="x-dec" />);
    expect(parented.getByTestId('decision-ac-strip-caption')).toHaveTextContent('1');
    parented.unmount();
    const { container } = render(<DecisionAcStrip acs={rows} decisionId="own-dec" />);
    // The strip of a decision that does not parent the criterion lists nothing of it.
    expect(within(container).queryByText(/Criterion 1/)).toBeNull();
  });
});
