// spec-590 t-15, t-28 — a row's Specs column: a phase-coloured bar above its label.
//
// Both come straight from the list reply (specCounts by phase, specsDone), counted on
// the server in the one list query (ac-28); nothing here re-counts. The bar is one
// labelled image ("Specs by phase: 1 draft, 2 build, …"), its segments decorative, in
// the product's own phase colours.
//
// t-28 (Will's visual review, 2026-10-22):
//   - item 6: on hover and on keyboard focus the bar shows a tooltip reading out the
//     count per phase by display name ("Specify 2 · Build 1 · Done 3"), so people learn
//     what the colours mean. Escape hides it. A milestone with no Specs has nothing to
//     read out, so its bar is not a tab stop.
//   - item 7: the label is "No Specs yet" with none, "N Specs, none started" in Plan
//     while every Spec is still before Build, and "n/N done" otherwise. A Plan milestone
//     can already hold Specs in Build, Verify or Done (dec-2), and those have started.
//   - the hover area is the whole cell, label included; keyboard focus stays on the bar.

import { useId, useState } from 'react';
import type { MilestonePhaseCounts, MilestoneSpecsDone, MilestoneStage } from '../../../api/milestones';
import { phaseDisplayName } from '../../../utils/phaseDisplay';

const PHASES = [
  { key: 'draft', className: 'bg-status-neutral-border' },
  { key: 'specify', className: 'bg-phase-specify-bg' },
  { key: 'build', className: 'bg-phase-build-bg' },
  { key: 'verify', className: 'bg-phase-verify-bg' },
  { key: 'done', className: 'bg-status-success-text' },
] as const;

const present = (counts: MilestonePhaseCounts) => PHASES.filter((p) => counts[p.key] > 0);

function barLabel(counts: MilestonePhaseCounts): string {
  const parts = present(counts).map((p) => `${counts[p.key]} ${p.key}`);
  return parts.length === 0 ? 'No Specs' : `Specs by phase: ${parts.join(', ')}`;
}

function tooltipText(counts: MilestonePhaseCounts): string {
  return present(counts)
    .map((p) => `${phaseDisplayName(p.key)} ${counts[p.key]}`)
    .join(' · ');
}

function specsLabel(stage: MilestoneStage, counts: MilestonePhaseCounts, done: MilestoneSpecsDone): string {
  if (counts.total === 0) return 'No Specs yet';
  const started = counts.build + counts.verify + counts.done;
  if (stage === 'plan' && started === 0 && done.total > 0) {
    return `${done.total} ${done.total === 1 ? 'Spec' : 'Specs'}, none started`;
  }
  return `${done.done}/${done.total} done`;
}

export function SpecsBar({
  stage,
  counts,
  done,
}: {
  stage: MilestoneStage;
  counts: MilestonePhaseCounts;
  done: MilestoneSpecsDone;
}) {
  const [tipOpen, setTipOpen] = useState(false);
  const tipId = useId();
  const readable = counts.total > 0;
  const show = () => readable && setTipOpen(true);
  const hide = () => setTipOpen(false);
  return (
    <span
      className="flex flex-col gap-1 min-w-0"
      data-testid="milestone-row-specs"
      onMouseEnter={show}
      onMouseLeave={hide}
    >
      <span className="relative flex">
        <span
          role="img"
          aria-label={barLabel(counts)}
          aria-describedby={tipOpen ? tipId : undefined}
          tabIndex={readable ? 0 : undefined}
          onFocus={show}
          onBlur={hide}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && tipOpen) {
              e.stopPropagation();
              hide();
            }
          }}
          className="flex h-1.5 w-full max-w-[9rem] flex-none overflow-hidden rounded-full bg-overlay focus:outline-2 focus:outline-offset-2 focus:outline-accent"
        >
          {readable &&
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
        {tipOpen && (
          <span
            id={tipId}
            role="tooltip"
            className="pointer-events-none absolute bottom-full left-0 z-20 mb-1.5 whitespace-nowrap rounded-md border border-edge-subtle bg-surface px-2 py-1 text-[11px] text-secondary shadow-lg"
          >
            {tooltipText(counts)}
          </span>
        )}
      </span>
      <span className="text-xs text-secondary tabular-nums whitespace-nowrap">{specsLabel(stage, counts, done)}</span>
    </span>
  );
}
