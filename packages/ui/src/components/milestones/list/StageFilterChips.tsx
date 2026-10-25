// spec-592 t-8 — the Priorities tab's stage filter (Design & UX § Stage filters; ac-2, ac-24).
//
// A chip row above the list: All, then every stage of MILESTONE_STAGES except Done (Done
// has its own tab, spec-591 dec-10), each with its count. The labels come from the one
// stage list, never typed again (spec-591 c-1). Pausing is not a stage, so there is no
// Paused chip: a paused milestone stays under its stage with its Paused pill (dec-5 point 4).
//
// Filtering is over the list the page already loaded: no request of its own (std-39).
// Rows keep their priority numbers from the whole list, since a row's number is the
// server's `position`. The list is handed only the visible rows, so a drag or a ⋯ menu
// move while filtered ranks against the neighbour the person sees (rankMoves names it by
// handle), and the page's optimistic order is still placed over the whole list.
//
// The chosen chip lives in the URL (`?stage=in_progress`, beside `?tab=`, replacing the
// history entry as the tabs do), so a reload, a link or a return to the page keeps it.
// All removes the parameter; an unknown value, or `done`, reads as All.
//
// The chip style is the app's filter chip (pulse/ClientChip): the same selected and
// unselected tokens, with aria-pressed.

import { useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { MILESTONE_STAGES, type MilestoneListItem, type MilestoneStage } from '../../../api/milestones';

type FilterStage = Exclude<MilestoneStage, 'done'>;

const STAGE_PARAM = 'stage';
const FILTER_STAGES = MILESTONE_STAGES.filter(
  (s): s is Extract<(typeof MILESTONE_STAGES)[number], { key: FilterStage }> => s.key !== 'done',
);

function asFilterStage(value: string | null): FilterStage | null {
  return FILTER_STAGES.find((s) => s.key === value)?.key ?? null;
}

export interface StageFilter {
  /** The chosen stage; null is All. */
  stage: FilterStage | null;
  select: (stage: FilterStage | null) => void;
  /** The rows to show, in priority order, numbers untouched. */
  visible: readonly MilestoneListItem[];
  /** "No milestones in Sign off." when the chosen stage has none; null otherwise. */
  emptyText: string | null;
}

/** The stage in the URL, and the loaded rows it leaves showing. */
export function useStageFilter(items: readonly MilestoneListItem[]): StageFilter {
  const [params, setParams] = useSearchParams();
  const stage = asFilterStage(params.get(STAGE_PARAM));
  const visible = useMemo(() => (stage ? items.filter((m) => m.stage === stage) : items), [items, stage]);
  const select = (next: FilterStage | null) =>
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        if (next) out.set(STAGE_PARAM, next);
        else out.delete(STAGE_PARAM);
        return out;
      },
      { replace: true },
    );
  const label = FILTER_STAGES.find((s) => s.key === stage)?.label;
  const emptyText = label && items.length > 0 && visible.length === 0 ? `No milestones in ${label}.` : null;
  return { stage, select, visible, emptyText };
}

function Chip({ label, count, pressed, onClick, testId }: {
  label: string;
  count: number;
  pressed: boolean;
  onClick: () => void;
  testId: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      data-testid={testId}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors focus:outline-hidden focus-visible:ring-1 focus-visible:ring-edge-strong ${
        pressed
          ? 'border-edge-strong bg-selected text-primary'
          : 'border-edge bg-input text-secondary hover:text-primary hover:bg-overlay'
      }`}
    >
      {label} <span className="tabular-nums text-muted">{count}</span>
    </button>
  );
}

export interface StageFilterChipsProps {
  /** The whole Priorities list, for the counts. */
  items: readonly MilestoneListItem[];
  stage: FilterStage | null;
  onSelect: (stage: FilterStage | null) => void;
}

export function StageFilterChips({ items, stage, onSelect }: StageFilterChipsProps) {
  const countOf = (key: FilterStage) => items.filter((m) => m.stage === key).length;
  return (
    <div role="group" aria-label="Filter by stage" data-testid="milestones-stage-chips" className="flex flex-wrap gap-1.5">
      <Chip label="All" count={items.length} pressed={stage === null} onClick={() => onSelect(null)} testId="milestones-stage-chip-all" />
      {FILTER_STAGES.map((s) => (
        <Chip
          key={s.key}
          label={s.label}
          count={countOf(s.key)}
          pressed={stage === s.key}
          onClick={() => onSelect(s.key)}
          testId={`milestones-stage-chip-${s.key}`}
        />
      ))}
    </div>
  );
}
