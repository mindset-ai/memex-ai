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
//   accept    Accept on an open AC (AcceptDialog), Withdraw acceptance on an accepted
//             one: In progress and Sign off (spec-608 t-1, issue-1; was Sign off only).
//   onEdit    spec-590's statement Edit.
//   removal   spec-608 t-7: Remove (RemoveAcDialog), in Plan ('optional' reason) and after
//             Start ('required'); `onRemoved` runs once the removal stands (with a note
//             when someone else made it first), `onRemoveStale` on any other stale refusal.
// Done is read-only: the caller passes none of them.
//
// spec-608 t-1 / t-7 (dec-1): the row's actions — Edit, Accept or Withdraw acceptance, and
// Remove after a separator — sit in its ⋯ menu (the shared in-place RowMenu, which the
// Milestones list's re-order menu uses too), not as inline buttons; no actions, no menu.
// Each item keeps its slot as its key (edit / acceptance / remove), so a live refetch that
// turns Accept into Withdraw acceptance under an open menu keeps the focused element. The
// evidence actions stay on the row.
//
// Focus: after an accept the dialog's way back is the menu trigger, but the statement is
// what changed, so focus moves there instead. A withdrawal runs straight from the menu
// item, which leaves focus on the trigger. A refused withdrawal's message lives on the
// row, because a stale refusal reloads it and the menu item may be gone when the message
// needs reading.

import { useEffect, useRef, useState } from 'react';
import { withdrawMilestoneAcAcceptance, type MilestoneAcView } from '../../../../../api/milestones';
import { MapGlyph } from '../../../../../spec-map/MapGlyph';
import { AcceptDialog } from '../../acceptance/AcceptDialog';
import { refusalOf } from '../../acceptance/acceptanceText';
import { AddEvidence } from '../../acceptance/AddEvidence';
import { CoversDialog, type CoverableSpec } from '../../acceptance/CoversDialog';
import { EvidenceLines } from '../../acceptance/EvidenceLines';
import { RowMenu, type RowMenuItem } from '../../../RowMenu';
import { RemoveAcDialog } from './RemoveAcDialog';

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
  /** spec-608: Remove, its reason optional (Plan) or required (after Start); omitted, no Remove. */
  removal?: 'optional' | 'required';
  /** The removal stands (the caller reloads and places focus: this row is leaving). */
  onRemoved?: (note?: string) => void;
  /** A stale refusal of the removal (the milestone went Done): the caller shows `message`. */
  onRemoveStale?: (message: string) => void;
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
  removal,
  onRemoved,
  onRemoveStale,
}: AcRowProps) {
  const open = ac.acceptedAt === null;
  const [dialog, setDialog] = useState<'accept' | 'covers' | 'remove' | null>(null);
  const [coversDiff, setCoversDiff] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [focusStatement, setFocusStatement] = useState(false);
  const statementRef = useRef<HTMLParagraphElement>(null);
  const withdrawing = useRef(false);
  const close = () => setDialog(null);

  // One write: the server copies what it clears into the history row first, so nothing
  // is lost. A refusal is the server's words; one that means the page is behind reloads it.
  const withdraw = async () => {
    if (withdrawing.current) return;
    withdrawing.current = true;
    setActionError(null);
    try {
      await withdrawMilestoneAcAcceptance(milestoneHandle, ac.handle);
      onChanged();
    } catch (err) {
      const refusal = refusalOf(err, 'Could not withdraw the acceptance.');
      setActionError(refusal.message);
      if (refusal.stale) onChanged();
    } finally {
      withdrawing.current = false;
    }
  };

  const items: RowMenuItem[] = [
    ...(onEdit ? [{ key: 'edit', text: 'Edit', pick: onEdit }] : []),
    ...(accept
      ? [
          open
            ? { key: 'acceptance', text: 'Accept', pick: () => setDialog('accept') }
            : { key: 'acceptance', text: 'Withdraw acceptance', pick: () => void withdraw() },
        ]
      : []),
    ...(removal ? [{ key: 'remove', text: 'Remove', danger: true, pick: () => setDialog('remove') }] : []),
  ];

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
        <RowMenu label={`Actions for ${ac.handle}`} items={items} widthClass="w-[200px]" />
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
      {dialog === 'remove' && removal && (
        <RemoveAcDialog
          milestoneHandle={milestoneHandle}
          acHandle={ac.handle}
          reasonRequired={removal === 'required'}
          onClose={close}
          onRemoved={(note) => {
            close();
            if (onRemoved) onRemoved(note);
            else onChanged();
          }}
          onStale={(message) => {
            close();
            if (onRemoveStale) onRemoveStale(message);
            else onChanged();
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
