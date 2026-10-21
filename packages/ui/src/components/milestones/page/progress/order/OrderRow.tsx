// spec-590 t-17 — one row of Order of work: drag handle · handle and title · phase · ⋯.
// No order number (Design & UX § Copy and vocabulary: none on Spec cards, in any view).

import type { DragEvent, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { MilestoneSpecView } from '../../../../../api/milestones';
import { phaseDisplayName } from '../../../../../utils/phaseDisplay';
import { tenantPath } from '../../../../../utils/tenantUrl';

export interface OrderRowDrag {
  dragging: boolean;
  /** The insertion line: above this row, below it, or none. */
  dropEdge: 'top' | 'bottom' | null;
  onDragStart: (e: DragEvent<HTMLElement>) => void;
  onDragEnd: () => void;
  onDragOver: (e: DragEvent<HTMLElement>) => void;
  onDrop: (e: DragEvent<HTMLElement>) => void;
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
  return (
    <li
      data-testid="milestone-order-row"
      data-handle={spec.handle}
      draggable={drag ? true : undefined}
      onDragStart={drag?.onDragStart}
      onDragEnd={drag?.onDragEnd}
      onDragOver={drag?.onDragOver}
      onDrop={drag?.onDrop}
      className={`relative flex items-center gap-3 px-3 py-2 border-b border-edge-subtle last:border-b-0 bg-panel hover:bg-card-hover transition-colors ${
        drag?.dragging ? 'opacity-40' : ''
      }`}
    >
      {drag?.dropEdge && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute left-0 right-0 h-0.5 rounded-full bg-accent ${
            drag.dropEdge === 'top' ? 'top-0 -translate-y-1/2' : 'bottom-0 translate-y-1/2'
          }`}
        />
      )}
      <span className="flex w-4 flex-none justify-center text-muted cursor-grab">
        {drag && (
          // Pointer-only, so hidden from assistive technology: the ⋯ menu is the keyboard path.
          <span aria-hidden="true" title="Drag to reorder" data-testid="milestone-order-drag-handle">
            <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <circle cx="9" cy="6" r="1.5" />
              <circle cx="15" cy="6" r="1.5" />
              <circle cx="9" cy="12" r="1.5" />
              <circle cx="15" cy="12" r="1.5" />
              <circle cx="9" cy="18" r="1.5" />
              <circle cx="15" cy="18" r="1.5" />
            </svg>
          </span>
        )}
      </span>
      <Link
        to={tenantPath(`/specs/${spec.handle}`)}
        draggable={false}
        className="min-w-0 flex-1 truncate text-sm text-primary hover:text-accent"
      >
        <span className="mr-2 font-mono text-xs text-muted">{spec.handle}</span>
        {spec.title}
      </Link>
      <span className="flex-none text-xs text-secondary">{phaseDisplayName(spec.phase)}</span>
      <span className="flex w-7 flex-none justify-end">{menu}</span>
    </li>
  );
}
