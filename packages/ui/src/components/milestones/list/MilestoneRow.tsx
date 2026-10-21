// spec-590 t-15 — one row of the Milestones list (Design & UX § Milestones page):
// drag handle · rank · name with ms-N and the people · stage · Specs · target · status ·
// the ⋯ re-order menu.
//
// Every value is the server's: the rank is the reply's 1-based position, the target
// label ("Due 30 Oct" / "No date") and the status ("9 days to target", "Due today",
// "Overdue by N days", "Ready to start", "No Specs yet", "Needs a target date") are
// shown exactly as sent — never worked out here, so the page, the milestone page and
// MCP read the same words whatever the browser's time zone (ac-19).

import type { DragEvent, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { MilestoneListItem, MilestoneStage } from '../../../api/milestones';
import { tenantPath } from '../../../utils/tenantUrl';
import { MilestonePeople } from './MilestonePeople';
import { SpecsBar } from './SpecsBar';

const STAGE_LABEL: Record<MilestoneStage, string> = { plan: 'Plan', in_progress: 'In progress' };

// The columns from md up, shared by the header and every row so they line up. Below md a
// row is two lines: handle · rank · name · ⋯, then stage, Specs, target and status
// wrapping under the name (the details wrapper is `md:contents`, so from md its cells
// are the grid's own). No horizontal scroll box, which would clip the in-place ⋯ menu.
const WIDE_COLUMNS = 'md:grid-cols-[1rem_1.5rem_minmax(0,1fr)_5.5rem_9rem_5.5rem_9rem_1.75rem]';
const ROW_GRID = `grid grid-cols-[1rem_1.5rem_minmax(0,1fr)_1.75rem] ${WIDE_COLUMNS} items-center gap-x-3 gap-y-1`;
export const HEADER_GRID = `hidden md:grid ${WIDE_COLUMNS} items-center gap-x-3`;

export interface MilestoneRowDrag {
  dragging: boolean;
  /** The insertion line: above this row, below it, or none. */
  dropEdge: 'top' | 'bottom' | null;
  onDragStart: (e: DragEvent<HTMLElement>) => void;
  onDragEnd: () => void;
  onDragOver: (e: DragEvent<HTMLElement>) => void;
  onDrop: (e: DragEvent<HTMLElement>) => void;
}

export function MilestoneRow({
  item,
  drag,
  menu,
}: {
  item: MilestoneListItem;
  /** Null for a read-only visitor: no handle, no drag. */
  drag: MilestoneRowDrag | null;
  /** The ⋯ re-order menu, or null. */
  menu: ReactNode;
}) {
  return (
    <li
      data-testid="milestone-row"
      data-handle={item.handle}
      draggable={drag ? true : undefined}
      onDragStart={drag?.onDragStart}
      onDragEnd={drag?.onDragEnd}
      onDragOver={drag?.onDragOver}
      onDrop={drag?.onDrop}
      className={`relative ${ROW_GRID} px-3 py-2.5 border-b border-edge-subtle last:border-b-0 bg-panel hover:bg-card-hover transition-colors ${
        drag?.dragging ? 'opacity-40' : ''
      }`}
    >
      {drag?.dropEdge && (
        <span
          data-testid="milestone-drop-indicator"
          aria-hidden="true"
          className={`pointer-events-none absolute left-0 right-0 h-0.5 rounded-full bg-accent ${
            drag.dropEdge === 'top' ? 'top-0 -translate-y-1/2' : 'bottom-0 translate-y-1/2'
          }`}
        />
      )}
      <span className="flex justify-center text-muted cursor-grab">
        {drag && (
          // Pointer-only, so hidden from assistive technology: the ⋯ menu is the keyboard path.
          <span aria-hidden="true" title="Drag to re-rank" data-testid="milestone-drag-handle">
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
      <span className="text-sm font-medium text-muted tabular-nums text-right" data-testid="milestone-row-rank">
        {item.position}
      </span>
      <span className="flex items-center gap-2 min-w-0">
        <Link
          to={tenantPath(`/milestones/${item.handle}`)}
          draggable={false}
          className="min-w-0 truncate text-sm font-medium text-heading hover:underline"
        >
          <span data-testid="milestone-row-title">{item.title}</span>
        </Link>
        <span className="flex-none text-xs text-muted">{item.handle}</span>
        <MilestonePeople owner={item.owner} assignees={item.assignees} />
      </span>
      <span className="col-start-3 row-start-2 flex flex-wrap items-center gap-x-3 gap-y-1 md:contents">
        <span className="text-xs text-secondary" data-testid="milestone-row-stage">
          {STAGE_LABEL[item.stage] ?? item.stage}
        </span>
        <SpecsBar counts={item.specCounts} done={item.specsDone} />
        <span className="text-xs text-secondary whitespace-nowrap" data-testid="milestone-row-target">
          {item.targetLabel}
        </span>
        <span className="text-xs text-secondary md:truncate" data-testid="milestone-row-status">
          {item.statusText}
        </span>
      </span>
      <span className="col-start-4 row-start-1 md:col-start-auto md:row-start-auto flex justify-end">{menu}</span>
    </li>
  );
}
