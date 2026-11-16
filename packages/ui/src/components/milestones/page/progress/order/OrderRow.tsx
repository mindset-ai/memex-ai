// spec-590 t-17 — one row of Order of work: drag handle · the Spec · ⋯.
// No order number (Design & UX § Copy and vocabulary: none on Spec cards, in any view).
//
// t-31 item 28: the row is t-30's SpecRow (phase glyph, handle above title, phase pill),
// with the grip in its `leading` slot and the ⋯ menu in `actions`. The whole row is the
// drag source (SpecRow's `drag`), as on the Specs board and the Milestones list; the grip
// is only its visual cue. The list hears dragover and drop for every row (OrderOfWork).
// The drop line sits in the leading slot, placed against the <li>, which is `relative`
// for it, in the gap above or below the card.
//
// spec-591 t-22: a paused Spec carries the shared Paused pill (SpecRow's `pause`).

import type { ReactNode } from 'react';
import type { MilestoneSpecView } from '../../../../../api/milestones';
import { tenantPath } from '../../../../../utils/tenantUrl';
import { SpecRow, type SpecRowDrag } from '../../SpecRow';

export interface OrderRowDrag extends SpecRowDrag {
  dragging: boolean;
  /** The insertion line: above this row, below it, or none. */
  dropEdge: 'top' | 'bottom' | null;
}

function DropLine({ edge }: { edge: 'top' | 'bottom' }) {
  return (
    <span
      aria-hidden="true"
      data-testid="milestone-order-drop-line"
      className={`pointer-events-none absolute left-0 right-0 h-0.5 rounded-full bg-accent ${
        edge === 'top' ? '-top-[5px]' : '-bottom-[5px]'
      }`}
    />
  );
}

function DragGrip() {
  return (
    // A visual cue only (the row is the drag source), and pointer-only, so hidden from
    // assistive technology: the ⋯ menu is the keyboard path.
    <span
      aria-hidden="true"
      title="Drag to reorder"
      data-testid="milestone-order-drag-handle"
      className="flex w-4 flex-none cursor-grab justify-center text-muted hover:text-secondary"
    >
      <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <circle cx="9" cy="6" r="1.5" />
        <circle cx="15" cy="6" r="1.5" />
        <circle cx="9" cy="12" r="1.5" />
        <circle cx="15" cy="12" r="1.5" />
        <circle cx="9" cy="18" r="1.5" />
        <circle cx="15" cy="18" r="1.5" />
      </svg>
    </span>
  );
}

export function OrderRow({
  spec,
  drag,
  menu,
}: {
  spec: MilestoneSpecView;
  /** Null for a read-only visitor: no handle, no drag. */
  drag: OrderRowDrag | null;
  /** The ⋯ menu, or null. */
  menu: ReactNode;
}) {
  const leading = drag ? (
    <>
      {drag.dropEdge && <DropLine edge={drag.dropEdge} />}
      <DragGrip />
    </>
  ) : undefined;
  return (
    <SpecRow
      testId="milestone-order-row"
      handle={spec.handle}
      title={spec.title}
      phase={spec.phase}
      linkTo={tenantPath(`/specs/${spec.handle}`)}
      pause={spec.pause}
      leading={leading}
      drag={drag ? { onDragStart: drag.onDragStart, onDragEnd: drag.onDragEnd } : undefined}
      actions={menu ? <span className="flex w-7 flex-none justify-end">{menu}</span> : undefined}
      className={`relative transition-opacity ${drag?.dragging ? 'opacity-40' : ''}`}
    />
  );
}
