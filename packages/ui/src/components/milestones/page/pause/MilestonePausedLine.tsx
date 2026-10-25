// spec-592 t-9 — what the milestone page's header shows while the milestone is paused
// (Design & UX § Pausing a milestone, "While paused"; ac-20, ac-21):
//   - PausedTitlePill, in the title row: the shared warn pill "Paused" (WarnPill, the one
//     the Milestones row wears), then the server's `paused.text` without its leading
//     "Paused " (the pill says it), muted, with the whole line as its title — as the row does;
//   - NotPausedLine, under the title row: "2 Specs aren't paused: spec-441, spec-442" with
//     Pause them for a writer (dec-6), which opens the pause dialog with exactly those ticked.
// Words are the server's or dec-6's; the pill is words, never colour alone.

import type { MilestonePause } from '../../../../api/milestones';
import { WarnPill } from '../../WarnPill';

/** dec-6: "2 Specs aren't paused: spec-441, spec-442" / "1 Spec isn't paused: spec-441". */
function notPausedText(handles: readonly string[]): string {
  const lead = handles.length === 1 ? "1 Spec isn't paused" : `${handles.length} Specs aren't paused`;
  return `${lead}: ${handles.join(', ')}`;
}

export function PausedTitlePill({ paused }: { paused: MilestonePause }) {
  const rest = paused.text.replace(/^Paused\s+/, '');
  return (
    <span data-testid="milestone-header-paused-group" className="inline-flex min-w-0 items-center gap-1.5 text-sm">
      <WarnPill testId="milestone-header-paused">Paused</WarnPill>
      {rest && ' '}
      {rest && (
        <span data-testid="milestone-header-paused-text" title={paused.text} className="min-w-0 max-w-[32rem] truncate text-muted">
          {rest}
        </span>
      )}
    </span>
  );
}

export interface NotPausedLineProps {
  handles: readonly string[];
  /** Opens the pause dialog with these ticked; null for a reader (no Pause them). */
  onPauseThem: (() => void) | null;
}

export function NotPausedLine({ handles, onPauseThem }: NotPausedLineProps) {
  if (handles.length === 0) return null;
  return (
    <p data-testid="milestone-header-unpaused" className="flex flex-wrap items-baseline gap-x-2 text-sm text-secondary">
      <span>{notPausedText(handles)}</span>
      {onPauseThem && (
        <button
          type="button"
          onClick={onPauseThem}
          data-testid="milestone-header-pause-them"
          className="text-xs font-medium text-accent hover:underline"
        >
          Pause them
        </button>
      )}
    </p>
  );
}
