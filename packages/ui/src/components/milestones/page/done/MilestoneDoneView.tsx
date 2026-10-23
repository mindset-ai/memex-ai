// spec-591 t-13 — the milestone page's Done view: the record page (dec-9, dec-10; Design &
// UX § Done; ac-6, ac-23, ac-29). It replaces t-10's placeholder in this one file, so the
// shell (MilestoneShell.tsx) never changes for it, and keeps the placeholder's props.
//
// Every line is the server's (services/milestones/text.ts, read as `milestone.done`): the
// headline, the sub-line, each record row's lines, "What happens now" and the Since Done
// line are shown exactly as sent, never re-worded and with no date maths here, so this
// page and MCP `get ms-N` read the same words. Only the row labels are named here, and
// they come from the one shared list, DONE_RECORD_ROW_LABELS (std-50), which MCP reads
// too. The section headings ("Record", "What happens now") are s-2's.
//
// The order is s-2's: the headline and sub-line (with Reopen milestone beside them), the
// Record rows, "What happens now", then the Since Done callout whenever anything changed
// after done_at (dec-9). The callout only informs: it has no action and blocks nothing; a
// person decides whether to reopen. Then the milestone's ACs, read-only through spec-590's
// MilestoneAcs (canWrite false): ACs and their acceptance are frozen while Done, and the
// server refuses any edit with "Reopen the milestone to change this".
//
// Reopen milestone (Done → Sign off) is t-10's StageReasonButton: a required reason and a
// line saying what happens. Shown only to a visitor who may write (std-4); the milestone
// reloads after the move, so the shell renders the Sign off view.

import { DONE_RECORD_ROW_LABELS } from '@memex/shared';
import type { MilestoneDetail, MilestoneDoneView as DoneData } from '../../../../api/milestones';
import { MilestoneAcs } from '../plan/acs/MilestoneAcs';
import { SectionHeading } from '../SectionHeading';
import { StageReasonButton } from '../stage/StageReasonDialog';

export interface MilestoneDoneViewProps {
  milestone: MilestoneDetail;
  /** `milestone.done`, never null here: the shell renders this view only when the read carries it. */
  done: DoneData;
  /** The visitor may write to this Memex (std-4); false → no Reopen milestone. */
  canWrite: boolean;
  /** Reload the milestone after a write (after Reopen). */
  onChanged: () => void;
}

/** One record row: its shared label, then the server's lines. */
function RecordRow({ rowKey, label, lines }: { rowKey: string; label: string; lines: readonly string[] }) {
  return (
    <div
      data-testid="milestone-done-row"
      data-row={rowKey}
      className="grid grid-cols-1 gap-x-4 gap-y-0.5 py-1.5 sm:grid-cols-[8rem_minmax(0,1fr)]"
    >
      <dt data-testid="milestone-done-row-label" className="text-sm font-medium text-muted">
        {label}
      </dt>
      <dd className="min-w-0 space-y-0.5 text-sm text-primary">
        {lines.map((line, i) => (
          // Lines can repeat (two equal reopen reasons), so the index keeps the keys unique.
          <p key={`${i}-${line}`} data-testid="milestone-done-row-line">
            {line}
          </p>
        ))}
      </dd>
    </div>
  );
}

export function MilestoneDoneView({ milestone, done, canWrite, onChanged }: MilestoneDoneViewProps) {
  return (
    <div data-testid="milestone-done-view" className="max-w-3xl space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 space-y-1">
          <h2 className="text-lg font-semibold leading-snug text-heading">{done.headline}</h2>
          <p data-testid="milestone-done-subline" className="text-sm text-secondary">
            {done.subline}
          </p>
        </div>
        {canWrite && (
          <StageReasonButton
            move="reopen"
            milestone={{ handle: milestone.handle, title: milestone.title }}
            onChanged={onChanged}
          />
        )}
      </div>

      <section aria-labelledby="milestone-done-record-heading" className="space-y-2">
        <SectionHeading id="milestone-done-record-heading">Record</SectionHeading>
        <dl data-testid="milestone-done-record" className="divide-y divide-edge-subtle">
          {DONE_RECORD_ROW_LABELS.map(({ key, label }) => (
            <RecordRow key={key} rowKey={key} label={label} lines={done.rows[key]} />
          ))}
        </dl>
      </section>

      <section aria-labelledby="milestone-done-now-heading" className="space-y-2">
        <SectionHeading id="milestone-done-now-heading">What happens now</SectionHeading>
        <p data-testid="milestone-done-what-happens-now" className="text-sm text-secondary">
          {done.whatHappensNow}
        </p>
      </section>

      {done.sinceDone.total > 0 && done.sinceDone.text && (
        <p
          data-testid="milestone-since-done"
          className="rounded-md border border-status-warning-border bg-status-warning-bg px-3 py-2 text-sm text-status-warning-text"
        >
          {done.sinceDone.text}
        </p>
      )}

      <MilestoneAcs handle={milestone.handle} acs={milestone.acs} canWrite={false} onChanged={onChanged} />
    </div>
  );
}
