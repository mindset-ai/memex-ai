// spec-590 t-17 — the In progress view's four fact tiles (Design & UX § In progress,
// S12, ac-6): Specs done with its phase bar and breakdown, ACs accepted, Scope against
// the original plan, and Target as days to target or Overdue.
//
// Every word is the server's (t-7, services/milestones/reads.ts computeFacts): n/N, the
// "x in Verify · y in Build · z not started · k done earlier, not counted" breakdown
// (ac-14), "Same as the original plan" / "+a / −d against the original plan", and
// "N days to target" / "Due today" / "Overdue by N days". Nothing is counted or dated
// here, so the page, the Milestones list and MCP read the same words whatever the
// browser's time zone (ac-19). The only client words are the tiles' labels and the
// "Spec"/"Specs" unit beside the server's scope count.
//
// spec-599 t-4 (dec-4): an archived milestone's Target tile shows its target label with the
// burn-up's "Archived n days before target" under it (server words, derived on read), and is
// never Overdue: an archive stops the clock. Before the burn-up is read, or with no target,
// the label stands alone; if the read failed, the tile says so with Try again.

import type { ReactNode } from 'react';
import { isTargetOverdue, type MilestoneProgressFacts } from '../../../../../api/milestones';
import { SpecsDoneBar } from './SpecsDoneBar';

function Tile({
  testId,
  label,
  value,
  detail,
  extra,
  overdue = false,
}: {
  testId: string;
  label: string;
  value: string;
  detail?: string | null;
  extra?: ReactNode;
  overdue?: boolean;
}) {
  return (
    <div
      role="listitem"
      data-testid={testId}
      data-overdue={overdue ? 'true' : undefined}
      className="rounded-lg border border-edge-subtle bg-panel px-4 py-3 space-y-1.5"
    >
      <p className="text-xs font-medium uppercase tracking-wide text-muted">{label}</p>
      <p
        data-testid="milestone-fact-value"
        className={`text-lg font-semibold tabular-nums ${overdue ? 'text-status-danger-text' : 'text-heading'}`}
      >
        {value}
      </p>
      {extra}
      {detail && (
        <p data-testid="milestone-fact-detail" className="text-xs text-secondary">
          {detail}
        </p>
      )}
    </div>
  );
}

export interface FactTilesProps {
  facts: MilestoneProgressFacts;
  /**
   * spec-599: the milestone is archived; `targetText` is the burn-up's words, null until read;
   * `onRetry` is set when that read failed.
   */
  archived?: { targetText: string | null; onRetry?: (() => void) | null } | null;
}

/** The archived Target tile's line when its burn-up read failed: say so, offer it again. */
function ArchivedTargetRetry({ onRetry }: { onRetry: () => void }) {
  return (
    <p data-testid="milestone-fact-target-retry" className="text-xs text-secondary">
      Couldn&apos;t read how it stood against the target.{' '}
      <button type="button" onClick={onRetry} className="font-medium text-accent hover:underline">
        Try again
      </button>
    </p>
  );
}

export function FactTiles({ facts, archived = null }: FactTilesProps) {
  const { specsDone, acsAccepted, scope, target } = facts;
  const overdue = !archived && isTargetOverdue(target);
  return (
    <div
      role="list"
      aria-label="Progress"
      data-testid="milestone-facts"
      className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
    >
      <Tile
        testId="milestone-fact-specs"
        label="Specs done"
        value={specsDone.text}
        detail={specsDone.breakdown || null}
        extra={<SpecsDoneBar specsDone={specsDone} />}
      />
      <Tile testId="milestone-fact-acs" label="ACs accepted" value={acsAccepted.text} />
      {scope && (
        <Tile
          testId="milestone-fact-scope"
          label="Scope"
          value={`${scope.specCount} ${scope.specCount === 1 ? 'Spec' : 'Specs'}`}
          detail={scope.text}
        />
      )}
      {archived ? (
        <Tile
          testId="milestone-fact-target"
          label="Target"
          value={target.label}
          detail={archived.targetText}
          extra={archived.onRetry ? <ArchivedTargetRetry onRetry={archived.onRetry} /> : undefined}
        />
      ) : (
        <Tile
          testId="milestone-fact-target"
          label="Target"
          value={target.daysText ?? target.label}
          detail={target.daysText ? target.label : null}
          overdue={overdue}
        />
      )}
    </div>
  );
}
