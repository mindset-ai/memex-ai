// spec-578 dec-18 (ac-54) — "Change spec state": how the new Spec page moves a Spec's
// phase. The levels only change the view (ac-23); this select, on the byline beside the
// posture switch, is the one control that writes the phase. Choosing a state opens a
// confirmation that shows what still blocks a forward move, in the tabbed page's own
// words (TransitionSentence's blockerFragments), and never refuses: as on the tabbed
// page, an editor may move a blocked Spec deliberately (spec-258 dec-5).
//
// Draft is never a target (no surface moves a Spec back to draft), and a done Spec gets
// no select at all: it is reopened from its record, which asks for the reason the server
// requires (spec-566 dec-9).
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { updateDocStatus } from '../api/client';
import { SPEC_STATUSES, type SpecStatus } from '../api/types';
import { blockerFragments, renderBlockers } from '../components/TransitionSentence';
import { phaseDisplayName } from '../utils/phaseDisplay';

/** The counts the tabbed page's rubric reads, for the move out of the current phase. */
export interface PhaseMoveFacts {
  totalDecisionCount: number;
  openDecisionCount: number;
  hasAcceptanceCriteria: boolean;
  totalTaskCount: number;
  openTaskCount: number;
  unverifiedAcCount: number;
  narrativeStale: boolean;
  staleCriterionCount: number;
}

const TARGETS = SPEC_STATUSES.filter((s) => s !== 'draft');
const MENU_WIDTH = 220;

const TRIGGER_CLASS =
  'inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md bg-transparent border border-edge hover:bg-overlay text-sm text-primary transition-colors';

export function PhaseSelect({
  docId,
  phase,
  facts,
  onMoved,
}: {
  docId: string;
  phase: SpecStatus;
  facts: PhaseMoveFacts;
  onMoved: (to: SpecStatus) => void;
}) {
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<SpecStatus | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !buttonRef.current) return;
    const rect = buttonRef.current.getBoundingClientRect();
    setMenuPos({ top: rect.bottom + 4, left: Math.max(8, rect.right - MENU_WIDTH) });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      const t = e.target as Node;
      if (menuRef.current?.contains(t) || buttonRef.current?.contains(t)) return;
      setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={TRIGGER_CLASS}
      >
        Change spec state
        <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      {open &&
        menuPos &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label="Change spec state"
            style={{ top: menuPos.top, left: menuPos.left, width: MENU_WIDTH }}
            className="fixed z-50 rounded-lg border border-edge bg-panel shadow-xl py-1"
          >
            {TARGETS.map((s) => {
              const current = s === phase;
              return (
                <button
                  key={s}
                  type="button"
                  role="menuitemradio"
                  aria-checked={current}
                  disabled={current}
                  onClick={() => {
                    setOpen(false);
                    setTarget(s);
                  }}
                  className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left text-sm text-primary hover:bg-overlay disabled:cursor-default disabled:hover:bg-transparent"
                >
                  <span className="font-medium">{phaseDisplayName(s)}</span>
                  {current && <span className="text-xs text-muted">current</span>}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
      {target && (
        <ConfirmPhaseMove
          docId={docId}
          from={phase}
          to={target}
          facts={facts}
          onClose={() => setTarget(null)}
          onMoved={(to) => {
            setTarget(null);
            onMoved(to);
          }}
        />
      )}
    </>
  );
}

function ConfirmPhaseMove({
  docId,
  from,
  to,
  facts,
  onClose,
  onMoved,
}: {
  docId: string;
  from: SpecStatus;
  to: SpecStatus;
  facts: PhaseMoveFacts;
  onClose: () => void;
  onMoved: (to: SpecStatus) => void;
}) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const backward = SPEC_STATUSES.indexOf(to) < SPEC_STATUSES.indexOf(from);
  // Backward moves never carry blockers, as on the tabbed page.
  const blockers = backward ? [] : blockerFragments({ currentPhase: from, ...facts });
  const narrativeBlocked = blockers.some((b) => b.em === 'The spec narrative');

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape' && !submitting) onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, submitting]);

  async function confirm() {
    setSubmitting(true);
    setError(null);
    try {
      await updateDocStatus(docId, to);
      onMoved(to);
    } catch (err) {
      // Inline: the confirmation stays open, so a failed move costs nothing.
      setError(err instanceof Error ? err.message : 'Failed to update phase');
      setSubmitting(false);
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="phase-move-title"
        className="w-full max-w-md rounded-xl border border-edge bg-panel shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 border-b border-edge">
          <h2 id="phase-move-title" className="font-game text-base font-semibold text-heading">
            Change spec state
          </h2>
        </div>
        <div className="p-6 space-y-3 text-sm">
          <p className="text-primary">
            Move this spec from {phaseDisplayName(from)} {backward ? 'back ' : ''}to {phaseDisplayName(to)}?
          </p>
          {blockers.length > 0 && (
            <p data-testid="phase-move-warnings" className="rounded-lg border border-edge bg-overlay px-3 py-2 text-status-warning-text">
              {renderBlockers(blockers)} before {phaseDisplayName(to)}
              {narrativeBlocked ? ' — use the refresh action to generate the update prompt' : ''}.
            </p>
          )}
          {error && (
            <p role="alert" className="text-status-danger-text">
              {error}
            </p>
          )}
        </div>
        <div className="px-6 py-4 border-t border-edge flex items-center justify-end gap-2">
          <button type="button" className="verify-chip" onClick={onClose} disabled={submitting}>
            Cancel
          </button>
          <button type="button" className="verify-chip verify-chip-primary" onClick={confirm} disabled={submitting}>
            {submitting ? 'Moving…' : `Move to ${phaseDisplayName(to)}`}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
