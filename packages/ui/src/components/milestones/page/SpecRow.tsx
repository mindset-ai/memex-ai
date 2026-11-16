// spec-590 t-30 item 23 — one Spec as a row on the milestone page, in the new Spec UI's
// visual language: a two-line card with the phase glyph at the front, the handle (mono,
// muted) above the title, and the phase as a pill on the right.
//
// The glyph is the spec map's own MapGlyph (its square, kind 'spec'), so its colour comes
// only from the global .map-fill-* tokens, with no dependency on the New design switch
// (spec-578). The state is the phase's: not started yet (draft, specify) pending ○,
// being built (build, verify) active ●, done settled ✓. The pill is the product's phase
// colours (phaseColors).
//
// spec-591 t-22: a paused Spec carries spec-589's shared Paused pill (components/PausedPill)
// before the phase pill, with the board's tooltip, in every stage. The row draws it from
// `pause`, so no list keeps a copy of its own.
//
// One row for every Spec list on the page: the search results (Add / Move here), the
// milestone's Specs by phase, and t-31's Order of work (a drag handle in `leading`, the
// ⋯ menu in `actions`). It renders an <li>; the caller owns the list.
//
// t-31: `drag` makes the whole row the drag source, as the Specs board and the Milestones
// list drag theirs: `draggable` on the <li> and `draggable={false}` on the title link,
// so a press on the title still drags the row, not the link's URL. Only the start and
// end of a drag pass through; the caller's list hears dragover and drop.

import type { DragEvent, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { SpecPhase } from '@memex/shared';
import { MapGlyph } from '../../../spec-map/MapGlyph';
import type { ItemState } from '../../../spec-map/buildMapLayout';
import { phaseDisplayName } from '../../../utils/phaseDisplay';
import { phaseColors } from '../../phaseColors';
import { PausedPill } from '../../PausedPill';
import type { MilestoneSpecPause } from '../../../api/milestones';

const PHASE_STATE: Record<SpecPhase, ItemState> = {
  draft: 'pending',
  specify: 'pending',
  build: 'active',
  verify: 'active',
  done: 'settled',
};

export interface SpecRowDrag {
  onDragStart: (e: DragEvent<HTMLLIElement>) => void;
  onDragEnd: () => void;
}

export interface SpecRowProps {
  handle: string;
  title: string;
  phase: SpecPhase;
  /** Links the title to the Spec. Without it the title is plain text. */
  linkTo?: string;
  /** A muted note after the handle: "in ms-2 …", "Already in this milestone", the Done-before
   *  note. It wraps rather than truncating, so ac-14's note is never cut off. */
  detail?: ReactNode;
  /** Before the glyph, e.g. a drag handle. */
  leading?: ReactNode;
  /** After the phase pill, e.g. Add, Move here or a ⋯ menu. */
  actions?: ReactNode;
  /** Makes the whole row draggable (Order of work). */
  drag?: SpecRowDrag;
  /** The Spec's own pause while it is paused: draws the Paused pill. */
  pause?: MilestoneSpecPause | null;
  testId?: string;
  className?: string;
}

export function SpecRow({
  handle,
  title,
  phase,
  linkTo,
  detail,
  leading,
  actions,
  drag,
  pause,
  testId,
  className = '',
}: SpecRowProps) {
  const pill = phaseColors(phase)?.pill ?? '';
  return (
    <li
      data-testid={testId}
      data-handle={handle}
      draggable={drag ? true : undefined}
      onDragStart={drag?.onDragStart}
      onDragEnd={drag?.onDragEnd}
      className={`flex items-center gap-3 rounded-lg border border-edge-subtle bg-page px-3 py-2.5 ${className}`}
    >
      {leading}
      <MapGlyph kind="spec" state={PHASE_STATE[phase]} size={18} />
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted wrap-break-word">
          <span data-testid="spec-row-handle" className="font-mono">
            {handle}
          </span>
          {detail && <span>{' · '}{detail}</span>}
        </p>
        <p data-testid="spec-row-title" className="truncate text-sm text-primary">
          {linkTo ? (
            <Link to={linkTo} draggable={drag ? false : undefined} className="hover:text-accent">
              {title}
            </Link>
          ) : (
            title
          )}
        </p>
      </div>
      {pause && (
        <PausedPill pause={{ pausedByName: pause.byName, pausedLatestAt: pause.at, pauseReason: pause.reason }} />
      )}
      <span
        data-testid="spec-row-phase"
        className={`flex-none rounded-full border px-2 py-0.5 text-[11px] font-medium ${pill}`}
      >
        {phaseDisplayName(phase)}
      </span>
      {actions}
    </li>
  );
}
