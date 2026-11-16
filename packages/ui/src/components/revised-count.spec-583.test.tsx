// spec-583 t-4 (ac-16, ac-6) — every coverage surface renders the "· N revised" count
// beside its figure, and says nothing when nothing is revised.
//
// One rendering decision (`coverageAnnotationLabels`, @memex/shared), now with a
// REQUIRED `revised` field, so no surface can compile without saying where its number
// comes from. These mounts prove each surface actually feeds and renders it [std-45]:
//   • row-based (count from AcWithVerification.revision + derived verdict):
//     AcPanel, AcAboutDialog, DoneSummary, DecisionAcStrip;
//   • aggregate-based (AcHealth.revised): SpecHealthChip, AcCells, SpecRefCard;
//   • the Insights strip (summary.acs.revised).
// Re-proof clearing the count is asserted on the rows (a re-proven revised criterion
// reads verified and stops counting).

import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';

import { AcPanel } from './AcPanel';
import { AcAboutDialog } from './AcAboutDialog';
import { SpecHealthChip } from './SpecHealthIndicator';
import { DoneSummary } from './DoneSummary';
import { DecisionAcStrip } from './DecisionAcStrip';
import { AcCells } from './pulse/AcCells';
import { SpecRefCard } from './specRef/SpecRefCard';
import { SpecSummaryStrip } from './insights/SpecSummaryStrip';

import { fetchAcsForBrief, fetchAcAlignmentHistory } from '../api/client';
import type { AcWithVerification } from '../api/client';
import type { AcHealth, DocSummary, DocWithGraph } from '../api/types';
import type { SpecLifecycleSummary } from '../api/insights';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-583/acs/ac-${n}`;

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

function makeAc(
  seq: number,
  opts: { revised?: boolean; state?: AcWithVerification['verificationState']; decisionId?: string } = {},
): AcWithVerification {
  return {
    ac: {
      id: `ac-uuid-${seq}`, memexId: 'mx', briefId: 'doc-uuid', seq, kind: 'implementation',
      statement: `Criterion ${seq}`, status: 'active', statementChangedAt: opts.revised ? '2026-10-16T00:00:00Z' : null,
      createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z',
    },
    canonicalRef: AC(seq),
    tests: [{ testIdentifier: `suite.test.ts::c${seq}`, latestStatus: 'pass', runCount: 1, latestRunAt: '2026-10-15T00:00:00Z' }],
    verificationState: opts.state ?? 'verified',
    daysSinceLastRun: 1,
    parents: opts.decisionId ? [{ kind: 'decision', id: opts.decisionId }] : [],
    supersession: null,
    revision: opts.revised ? { byDecisionId: 'dec-x', at: '2026-10-16T00:00:00Z' } : null,
  } as unknown as AcWithVerification;
}

/** 4 verified + 1 revised whose only pass predates the change (reads untested). */
const withRevised = (decisionId?: string) => [
  ...Array.from({ length: 4 }, (_, i) => makeAc(i + 1, { decisionId })),
  makeAc(5, { revised: true, state: 'untested', decisionId }),
];
/** The same criterion, re-proven after the change — it must stop counting. */
const reproven = (decisionId?: string) => [
  ...Array.from({ length: 4 }, (_, i) => makeAc(i + 1, { decisionId })),
  makeAc(5, { revised: true, state: 'verified', decisionId }),
];

const HEALTH: AcHealth = {
  totalActive: 5, covered: 5, verified: 4, failing: 0, stale: 0, untested: 1, accepted: 0,
  superseded: 0, overrides: 0, reopens: 0, revised: 1,
};
const HEALTH_CLEAN: AcHealth = { ...HEALTH, verified: 5, untested: 0, revised: 0 };

describe('row-based surfaces', () => {
  it('AcPanel names the revised count, and drops it once re-proven', async () => {
    tagAc(AC(16));
    tagAc(AC(6));
    vi.mocked(fetchAcsForBrief).mockResolvedValueOnce(withRevised());
    const { unmount } = render(<AcPanel canWrite docId="doc-uuid" />);
    const header = await screen.findByTestId('ac-unified-header');
    expect(within(header).getByTestId('ac-superseded-count')).toHaveTextContent('1 revised');
    unmount();

    vi.mocked(fetchAcsForBrief).mockResolvedValueOnce(reproven());
    render(<AcPanel canWrite docId="doc-uuid" />);
    const clean = await screen.findByTestId('ac-unified-header');
    expect(clean).not.toHaveTextContent('revised');
  });

  it('AcAboutDialog names it', () => {
    tagAc(AC(16));
    render(<AcAboutDialog rows={withRevised()} onClose={() => {}} />);
    expect(screen.getByTestId('ac-about-superseded-count')).toHaveTextContent('1 revised');
  });

  it('DoneSummary names it', () => {
    tagAc(AC(16));
    const doc = {
      id: 'doc-uuid', handle: 'spec-583', title: 't', docType: 'spec', status: 'done',
      creator: { name: 'M', email: 'm@example.test' }, createdAt: '2026-09-01T12:00:00Z',
      statusChangedAt: '2026-10-15T12:00:00Z', sections: [], decisions: [], tasks: [],
    } as unknown as DocWithGraph;
    render(<DoneSummary doc={doc} decisions={[]} tasks={[]} acs={withRevised()} issues={[]} />);
    expect(screen.getByTestId('done-superseded-count')).toHaveTextContent('1 revised');
  });

  it('DecisionAcStrip names it on the decision that owns the criterion', () => {
    tagAc(AC(16));
    render(<DecisionAcStrip acs={withRevised('dec-1')} decisionId="dec-1" />);
    expect(screen.getByTestId('decision-ac-strip-caption')).toHaveTextContent('1 revised');
  });
});

describe('aggregate-based surfaces (AcHealth.revised)', () => {
  it('SpecHealthChip, AcCells and SpecRefCard name it, and say nothing at zero', () => {
    tagAc(AC(16));
    tagAc(AC(6));
    const doc = (acHealth: AcHealth) =>
      ({ id: 'id-1', handle: 'spec-583', title: 't', docType: 'spec', status: 'build', parentDocId: null,
         createdAt: '2026-09-01T10:00:00Z', statusChangedAt: '2026-09-10T10:00:00Z', sectionCount: 1, archivedAt: null,
         taskProgress: { total: 1, complete: 0, inProgress: 0, notStarted: 1 }, acHealth }) as unknown as DocSummary;

    const { unmount } = render(
      <>
        <SpecHealthChip health={HEALTH} />
        <AcCells health={HEALTH} />
        <SpecRefCard id="id-1" doc={doc(HEALTH)} />
      </>,
    );
    expect(screen.getByTestId('spec-health-chip')).toHaveTextContent('1 revised');
    expect(screen.getByTestId('ac-cells')).toHaveTextContent('1 revised');
    expect(screen.getByTestId('spec-ref-acs')).toHaveTextContent('1 revised');
    unmount();

    render(
      <>
        <SpecHealthChip health={HEALTH_CLEAN} />
        <AcCells health={HEALTH_CLEAN} />
        <SpecRefCard id="id-1" doc={doc(HEALTH_CLEAN)} />
      </>,
    );
    expect(screen.getByTestId('spec-health-chip')).not.toHaveTextContent('revised');
    expect(screen.getByTestId('ac-cells')).not.toHaveTextContent('revised');
    expect(screen.getByTestId('spec-ref-acs')).not.toHaveTextContent('revised');
  });
});

describe('the Insights strip', () => {
  const summary = (revised: number): SpecLifecycleSummary => ({
    createdAt: '2026-09-01T10:00:00Z', currentPhase: 'build', ageDays: 15, timeInCurrentPhaseDays: 5,
    tasks: { total: 8, complete: 4 },
    acs: { total: 5, verified: 4, failing: 0, covered: 4, superseded: 0, overrides: 0, reopens: 0, revised },
  });

  it('names the count in its sub-line, and says nothing at zero', () => {
    tagAc(AC(16));
    const { unmount } = render(<SpecSummaryStrip summary={summary(1)} />);
    expect(screen.getByTestId('spec-summary-strip')).toHaveTextContent('4/5 verified · 1 revised');
    unmount();
    render(<SpecSummaryStrip summary={summary(0)} />);
    expect(screen.getByTestId('spec-summary-strip')).not.toHaveTextContent('revised');
  });
});
