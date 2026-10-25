// spec-589 (dec-2) — the amber "Paused" marker: the one definition, drawn by the board card
// (KanbanColumn) and by every milestone Spec row (milestones/page/SpecRow, spec-591 t-22),
// so a paused Spec reads the same wherever it is listed. It sits beside PausedBanner, the
// Spec page's statement of the same pause.
//
// A plain span, never a control — on the board it sits inside the card's <Link>, where a
// button is invalid — and its only text is "Paused", so a screen reader focusing the row
// hears the state, not a 280-character reason (spec-589 c-13). The who/when/why is a desktop
// hover tooltip only, the same line the banner shows (utils/pause-summary), with the reason
// cut at about 100 characters (spec-589 Design & UX "Board card"); the full reason is one tap
// away on the Spec page (c-14). React renders the reason as text, never HTML.

import { pauseSummary, type PauseSummaryFields } from '../utils/pause-summary';

/** spec-589: the tooltip carries "about 100" characters of the reason. */
const PAUSE_TOOLTIP_REASON_CHARS = 100;

export interface PausedPillProps {
  /** The pause the tooltip describes: who, when (the latest pause), why. */
  pause: PauseSummaryFields;
  /** The surface's own test id (the board card's is `spec-card-paused`). */
  testId?: string;
}

export function PausedPill({ pause, testId = 'spec-row-paused' }: PausedPillProps) {
  return (
    <span
      data-testid={testId}
      title={pauseSummary(pause, { maxReasonChars: PAUSE_TOOLTIP_REASON_CHARS })}
      className="inline-flex flex-none items-center rounded-full border border-status-warning-border bg-status-warning-bg px-2 py-0.5 text-[11px] font-medium leading-none text-status-warning-text"
    >
      Paused
    </span>
  );
}
