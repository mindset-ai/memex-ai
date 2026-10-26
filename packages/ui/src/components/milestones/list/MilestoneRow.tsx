// spec-590 t-15, t-28 — one row of the Milestones list (Design & UX § Milestones page):
// drag handle · rank · name (its own line, then ms-N and the people) · stage with its
// pips · Specs · target · status · the ⋯ re-order menu. Each row is its own card (t-28).
//
// Every value is the server's: the rank is the reply's 1-based position, the target
// label ("Due 30 Oct" / "No date") and the status ("9 days to target", "Due today",
// "Overdue by N days", "Ready to start", "No Specs yet", "Needs a target date") are
// shown exactly as sent — never worked out here, so the page, the milestone page and
// MCP read the same words whatever the browser's time zone (ac-19).
//
// spec-592 / spec-593 (the joint build's t-1, c-14): the meta line under the name reads
// ms-N · people · [Paused] 14 Oct by <name>: <reason> · [N changes need a reason], the
// reason pill LAST. Both pills are the one WarnPill (words, never colour alone, not links);
// the pause line is the server's `paused.text` without its leading "Paused " (the pill says
// it), muted and truncated, with the whole line as its title. A paused row keeps its rank,
// stage pips, Specs, target and status unchanged.

import type { DragEvent, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { MILESTONE_STAGES, type MilestoneListItem, type MilestoneStage } from '../../../api/milestones';
import { tenantPath } from '../../../utils/tenantUrl';
import { WarnPill } from '../WarnPill';
import { MilestonePeople } from './MilestonePeople';
import { SpecsBar } from './SpecsBar';

// The columns from md up, shared by the header and every row so they line up. Below md a
// row is two lines: handle · rank · name · ⋯, then stage, Specs, target and status
// wrapping under the name (the details wrapper is `md:contents`, so from md its cells
// are the grid's own). No horizontal scroll box, which would clip the in-place ⋯ menu.
const WIDE_COLUMNS = 'md:grid-cols-[1rem_2rem_minmax(0,1fr)_5.5rem_9rem_5.5rem_9rem_1.75rem]';
const ROW_GRID = `grid grid-cols-[1rem_2rem_minmax(0,1fr)_1.75rem] ${WIDE_COLUMNS} items-center gap-x-3 gap-y-1`;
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

/**
 * One pip per stage in MILESTONE_STAGES (the stage bar's list), filled up to the current
 * stage (t-28 item 5). Decorative: the stage label beside it says the same in words.
 */
function StagePips({ stage }: { stage: MilestoneStage }) {
  const current = MILESTONE_STAGES.findIndex((s) => s.key === stage);
  return (
    <span aria-hidden="true" className="inline-flex gap-[3px]" data-testid="milestone-stage-pips">
      {MILESTONE_STAGES.map((s, i) => (
        <span
          key={s.key}
          data-testid="milestone-stage-pip"
          data-filled={i <= current ? 'true' : 'false'}
          className={`h-1 w-3.5 rounded-sm ${i <= current ? 'bg-accent' : 'bg-edge-strong'}`}
        />
      ))}
    </span>
  );
}

const stageLabel = (stage: MilestoneStage) => MILESTONE_STAGES.find((s) => s.key === stage)?.label ?? stage;

// spec-593 dec-6: the count asks only while the milestone is In progress or at Sign off.
const ASKS_FOR_REASONS: readonly MilestoneStage[] = ['in_progress', 'sign_off'];

const MetaDot = () => <span aria-hidden="true">·</span>;

/** spec-592 dec-3: the Paused pill and, beside it, who, when and why (server words). */
function PausedMeta({ paused }: { paused: NonNullable<MilestoneListItem['paused']> }) {
  // The server's line always starts "Paused "; the pill says that word, so the rest follows it.
  const rest = paused.text.replace(/^Paused\s+/, '');
  return (
    <span data-testid="milestone-row-paused-group" data-meta-part="paused" className="inline-flex min-w-0 items-center gap-1">
      <WarnPill testId="milestone-row-paused">Paused</WarnPill>
      {/* Read as one line, "Paused 14 Oct by …"; the flex gap does the visual spacing. */}
      {rest && ' '}
      {rest && (
        <span data-testid="milestone-row-paused-text" title={paused.text} className="min-w-0 max-w-[18rem] truncate text-muted">
          {rest}
        </span>
      )}
    </span>
  );
}

/** spec-593 dec-4: "1 change needs a reason" / "N changes need a reason". */
function reasonsText(count: number): string {
  return count === 1 ? '1 change needs a reason' : `${count} changes need a reason`;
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
      className={`relative ${ROW_GRID} px-3 py-2.5 rounded-lg border border-edge-subtle bg-panel hover:bg-card-hover transition-colors ${
        drag?.dragging ? 'opacity-40' : ''
      }`}
    >
      {drag?.dropEdge && (
        // In the gap between cards: lifted above the card's top edge, or below its bottom.
        <span
          data-testid="milestone-drop-indicator"
          aria-hidden="true"
          className={`pointer-events-none absolute left-0 right-0 h-0.5 rounded-full bg-accent ${
            drag.dropEdge === 'top' ? '-top-1' : '-bottom-1'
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
      <span className="text-lg font-semibold leading-none text-heading tabular-nums text-right" data-testid="milestone-row-rank">
        {item.position}
      </span>
      <span className="flex flex-col gap-0.5 min-w-0">
        <Link
          to={tenantPath(`/milestones/${item.handle}`)}
          draggable={false}
          className="block min-w-0 truncate text-sm font-semibold text-heading hover:underline"
        >
          <span data-testid="milestone-row-title">{item.title}</span>
        </Link>
        <span className="flex flex-wrap items-center gap-1 text-[11px] text-muted" data-testid="milestone-row-meta">
          <span className="font-mono" data-meta-part="handle">
            {item.handle}
          </span>
          <MetaDot />
          <span className="contents" data-meta-part="people">
            <MilestonePeople owner={item.owner} assignees={item.assignees} />
          </span>
          {item.paused && (
            <>
              <MetaDot />
              <PausedMeta paused={item.paused} />
            </>
          )}
          {item.pendingReasonCount > 0 && ASKS_FOR_REASONS.includes(item.stage) && (
            <>
              <MetaDot />
              <WarnPill testId="milestone-row-reasons" part="reasons">
                {reasonsText(item.pendingReasonCount)}
              </WarnPill>
            </>
          )}
        </span>
      </span>
      <span className="col-start-3 row-start-2 flex flex-wrap items-center gap-x-3 gap-y-1 md:contents">
        <span className="flex flex-col gap-1">
          <StagePips stage={item.stage} />
          <span className="text-xs text-secondary" data-testid="milestone-row-stage">
            {stageLabel(item.stage)}
          </span>
        </span>
        <SpecsBar stage={item.stage} counts={item.specCounts} done={item.specsDone} />
        <span className="text-xs text-secondary whitespace-nowrap" data-testid="milestone-row-target">
          {item.targetLabel}
        </span>
        <span className="text-xs font-semibold text-secondary md:truncate" data-testid="milestone-row-status">
          {item.statusText}
        </span>
      </span>
      <span className="col-start-4 row-start-1 md:col-start-auto md:row-start-auto flex justify-end">{menu}</span>
    </li>
  );
}
