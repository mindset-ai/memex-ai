// spec-590 t-15 — a row's Specs column: a phase-coloured bar and "n/N done".
//
// Both come straight from the list reply (specCounts by phase, specsDone), counted on
// the server in the one list query (ac-28); nothing here re-counts. The bar is one
// labelled image ("Specs by phase: 1 draft, 2 build, …"), its segments decorative.

import type { MilestonePhaseCounts, MilestoneSpecsDone } from '../../../api/milestones';

const PHASES = [
  { key: 'draft', className: 'bg-status-neutral-border' },
  { key: 'specify', className: 'bg-phase-specify-bg' },
  { key: 'build', className: 'bg-phase-build-bg' },
  { key: 'verify', className: 'bg-phase-verify-bg' },
  { key: 'done', className: 'bg-status-success-text' },
] as const;

function barLabel(counts: MilestonePhaseCounts): string {
  const parts = PHASES.filter((p) => counts[p.key] > 0).map((p) => `${counts[p.key]} ${p.key}`);
  return parts.length === 0 ? 'No Specs' : `Specs by phase: ${parts.join(', ')}`;
}

export function SpecsBar({ counts, done }: { counts: MilestonePhaseCounts; done: MilestoneSpecsDone }) {
  return (
    <span className="flex items-center gap-2 min-w-0" data-testid="milestone-row-specs">
      <span
        role="img"
        aria-label={barLabel(counts)}
        className="flex h-1.5 w-16 flex-none overflow-hidden rounded-full bg-overlay"
      >
        {counts.total > 0 &&
          PHASES.map((p) =>
            counts[p.key] > 0 ? (
              <span
                key={p.key}
                className={p.className}
                style={{ width: `${(counts[p.key] / counts.total) * 100}%` }}
              />
            ) : null,
          )}
      </span>
      <span className="text-xs text-secondary tabular-nums whitespace-nowrap">
        {done.done}/{done.total} done
      </span>
    </span>
  );
}
