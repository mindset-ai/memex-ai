// spec-590 t-30 item 20 / spec-591 t-12 — one milestone AC row (Design & UX § Milestone
// acceptance; dec-2, dec-7; ac-4, ac-10, ac-30, ac-34).
//
// The circle glyph (MapGlyph kind 'ac': pending ○ until accepted, settled ✓ after) is
// aria-hidden: the status is the text pill on the right — "Open" (spec-590's
// `milestone-ac-open`) or the server's "Accepted" / "Accepted with exception"
// (`milestone-ac-accepted`) — so it is never carried by shape alone. Under the statement:
// the "ac-N" sub-line, the exception line, and the server's evidence lines (EvidenceLines).
//
// What the row shows and offers is decided by its caller (MilestoneAcs) from the stage and
// write access:
//   showEvidence  the evidence lines; off for spec-590's stage-less Plan rows.
//   evidence  "Covered by · Edit" (CoversDialog) and "+ Add evidence", plus Remove on the
//             signed-in person's own notes: every stage before Done.
//   accept    "Review and accept" on an open AC (AcceptDialog), a quiet Withdraw on an
//             accepted one: Sign off only.
//   onEdit    spec-590's statement Edit.
// Done is read-only: the caller passes none of them.
//
// Focus: after an accept the row's "Review and accept" gives way to Withdraw, so the
// dialog's trigger is gone; focus moves to the statement instead of dropping to the page.
// A refused Withdraw's message lives here, not in WithdrawButton, because a stale refusal
// reloads the row and Withdraw may be gone when the message needs reading.

import { useEffect, useRef, useState } from 'react';
import type { MilestoneAcView } from '../../../../../api/milestones';
import { MapGlyph } from '../../../../../spec-map/MapGlyph';
import { Button } from '../../../../ui/Button';
import { AcceptDialog } from '../../acceptance/AcceptDialog';
import { AddEvidence } from '../../acceptance/AddEvidence';
import { CoversDialog, type CoverableSpec } from '../../acceptance/CoversDialog';
import { EvidenceLines } from '../../acceptance/EvidenceLines';
import { WithdrawButton } from '../../acceptance/WithdrawButton';

export interface AcRowEvidence {
  /** The milestone's Specs, for the covering-Spec picker. */
  specs: readonly CoverableSpec[];
  /** The signed-in person's user id (Remove on their own notes); null when unknown. */
  currentUserId: string | null;
}

export interface AcRowProps {
  milestoneHandle: string;
  ac: MilestoneAcView;
  onChanged: () => void;
  onEdit?: () => void;
  /** Show the server's evidence lines (spec-591); off for spec-590's stage-less rows. */
  showEvidence?: boolean;
  evidence?: AcRowEvidence;
  accept?: boolean;
}

const PILL = 'rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap';
const QUIET = 'text-xs text-muted hover:text-primary focus-visible:text-primary';

export function AcRow({
  milestoneHandle,
  ac,
  onChanged,
  onEdit,
  showEvidence = false,
  evidence,
  accept = false,
}: AcRowProps) {
  const open = ac.acceptedAt === null;
  const [dialog, setDialog] = useState<'accept' | 'covers' | null>(null);
  const [coversDiff, setCoversDiff] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [focusStatement, setFocusStatement] = useState(false);
  const statementRef = useRef<HTMLParagraphElement>(null);
  const close = () => setDialog(null);

  // Runs after the dialog has unmounted (and restored focus to its trigger), so it wins.
  useEffect(() => {
    if (!focusStatement) return;
    statementRef.current?.focus();
    setFocusStatement(false);
  }, [focusStatement]);

  return (
    <li
      data-testid="milestone-ac"
      data-acceptance={open ? 'open' : ac.acceptance}
      className="grid grid-cols-[22px_minmax(0,1fr)_auto] items-start gap-2.5 border-b border-edge-subtle py-2.5 text-sm"
    >
      <span className="pt-0.5" aria-hidden="true">
        <MapGlyph kind="ac" state={open ? 'pending' : 'settled'} size={18} />
      </span>
      <div className="min-w-0">
        <p
          ref={statementRef}
          tabIndex={-1}
          data-testid="milestone-ac-statement"
          className="whitespace-pre-wrap text-primary focus:outline-hidden"
        >
          {ac.statement}
        </p>
        <p data-testid="milestone-ac-sub" className="mt-0.5 text-xs text-muted">
          <span className="font-mono">{ac.handle}</span>
          {/* The evidence lines say who accepts ("No evidence yet. The owner accepts it."). */}
          {open && !showEvidence && ' · The owner accepts it at sign-off'}
        </p>
        {ac.exceptionText && (
          <p data-testid="milestone-ac-exception" className="mt-0.5 whitespace-pre-wrap text-xs text-secondary">
            {ac.exceptionText}
          </p>
        )}
        {showEvidence && (
          <EvidenceLines
            milestoneHandle={milestoneHandle}
            ac={ac}
            removerUserId={evidence?.currentUserId ?? null}
            onChanged={onChanged}
          />
        )}
        {evidence && (
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
            <button
              type="button"
              className={QUIET}
              onClick={() => setDialog('covers')}
              aria-haspopup="dialog"
              aria-label={`Covered by · Edit (${ac.handle})`}
            >
              Covered by · Edit
            </button>
            <AddEvidence milestoneHandle={milestoneHandle} acHandle={ac.handle} onChanged={onChanged} />
          </div>
        )}
        {actionError && (
          <p role="alert" className="mt-0.5 text-xs text-status-danger-text">
            {actionError}
          </p>
        )}
        {coversDiff && (
          <p role="status" data-testid="milestone-ac-covers-diff" className="mt-0.5 text-xs text-secondary">
            {coversDiff}
          </p>
        )}
      </div>
      <div className="flex flex-none flex-wrap items-center justify-end gap-2">
        <StatusPill ac={ac} open={open} />
        {accept && open && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => setDialog('accept')}
            aria-label={`Review and accept ${ac.handle}`}
            aria-haspopup="dialog"
          >
            Review and accept
          </Button>
        )}
        {accept && !open && (
          <WithdrawButton
            milestoneHandle={milestoneHandle}
            acHandle={ac.handle}
            onChanged={onChanged}
            onResult={setActionError}
          />
        )}
        {onEdit && (
          <button type="button" onClick={onEdit} aria-label={`Edit ${ac.handle}`} className={QUIET}>
            Edit
          </button>
        )}
      </div>
      {dialog === 'accept' && (
        <AcceptDialog
          milestoneHandle={milestoneHandle}
          ac={ac}
          onClose={close}
          onChanged={onChanged}
          onAccepted={() => {
            close();
            setActionError(null);
            setFocusStatement(true);
            onChanged();
          }}
        />
      )}
      {dialog === 'covers' && evidence && (
        <CoversDialog
          milestoneHandle={milestoneHandle}
          ac={ac}
          specs={evidence.specs}
          onClose={close}
          onStale={onChanged}
          onSaved={(diff) => {
            close();
            setCoversDiff(diff);
            onChanged();
          }}
        />
      )}
    </li>
  );
}

function StatusPill({ ac, open }: { ac: MilestoneAcView; open: boolean }) {
  if (open) {
    return (
      <span
        data-testid="milestone-ac-open"
        className={`${PILL} border-status-neutral-border bg-status-neutral-bg text-status-neutral-text`}
      >
        Open
      </span>
    );
  }
  return (
    <span
      data-testid="milestone-ac-accepted"
      className={`${PILL} border-status-success-border bg-status-success-bg text-status-success-text`}
    >
      {ac.acceptanceLabel}
    </span>
  );
}
