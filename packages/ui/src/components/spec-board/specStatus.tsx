// spec-647 dec-1 — the ONE status a Spec shows, on a list row and on a board card alike.
//
// Precedence (first rung that applies wins):
//   1. failing tests     — "1 failing"
//   2. open decisions    — "2 decisions"
//   3. Paused
//   4. verified count    — "5/5 verified"
// A Spec with none of these shows no status at all: absence is the calm default.
//
// The failing and verified rungs are drawn by SpecHealthChip, so the coverage figure
// keeps its superseded / override annotations (spec-566 ac-11) without a second copy
// of that rule here. Those counts qualify the AC figure; they are not a status. When
// the decisions or Paused rung wins, they trail the status in muted text, and a Spec
// whose criteria were all retired still shows its count (the chip's own fallback):
// spec-566 dec-7 needs an override to stay visible on the Specs page.

import { coverageAnnotationLabels } from '@memex/shared';
import { type DocSummary } from '../../api/types';
import { PausedPill } from '../PausedPill';
import { deriveCardHealthState, SpecHealthChip } from '../SpecHealthIndicator';

export type SpecStatusKind = 'failing' | 'decisions' | 'paused' | 'verified';

type StatusFields = Pick<
  DocSummary,
  'acHealth' | 'openDecisions' | 'pausedAt' | 'pausedByName' | 'pauseReason' | 'pausedLatestAt'
>;

/** Which single status a Spec shows, or null for none. */
export function specStatus(doc: StatusFields): SpecStatusKind | null {
  // The AC rungs read the board's one health rule (b-66): failing wins, and a Spec
  // with no live criteria has no verified count to show.
  const health = deriveCardHealthState(doc.acHealth);
  if (health === 'failing') return 'failing';
  if ((doc.openDecisions ?? 0) > 0) return 'decisions';
  if (doc.pausedAt) return 'paused';
  if (health !== 'no-commitments') return 'verified';
  return null;
}

/** "1 decision" / "2 decisions". */
export function decisionsLabel(n: number): string {
  return `${n} decision${n === 1 ? '' : 's'}`;
}

/** The status, drawn. With no status, only the spec-566 retirement counts (if any). */
export function SpecStatus({ doc }: { doc: StatusFields }) {
  const kind = specStatus(doc);
  if (!kind) return <SpecHealthChip health={doc.acHealth} />;
  const h = doc.acHealth;
  const annotations =
    kind === 'decisions' || kind === 'paused'
      ? coverageAnnotationLabels({
          superseded: h?.superseded ?? 0,
          revised: h?.revised ?? 0,
          overrides: h?.overrides ?? 0,
          reopens: h?.reopens ?? 0,
        })
      : [];
  return (
    <span data-testid="spec-status" data-status-kind={kind} className="inline-flex items-center">
      {kind === 'decisions' ? (
        <span className="inline-flex items-center rounded-xs px-1.5 py-0.5 text-[10px] font-mono tabular-nums bg-status-warning-bg text-status-warning-text">
          {decisionsLabel(doc.openDecisions ?? 0)}
        </span>
      ) : kind === 'paused' ? (
        <PausedPill pause={doc} testId="spec-card-paused" />
      ) : (
        <SpecHealthChip health={doc.acHealth} />
      )}
      {annotations.length > 0 && (
        <span data-testid="spec-status-annotations" className="ml-1 text-[10px] font-mono text-muted">
          · {annotations.join(' · ')}
        </span>
      )}
    </span>
  );
}
