// spec-578 dec-18 (ac-54) — "Change spec state": how the new Spec page moves a Spec's
// phase. The levels only change the view (ac-23); this select, on the byline beside the
// posture switch, is the one control that writes the phase. Choosing a state opens a
// confirmation that shows what still blocks a forward move, in the tabbed page's own
// sentence (TransitionSentence's blockerSummary), and never refuses: as on the tabbed
// page, an editor may move a blocked Spec deliberately (spec-258 dec-5).
//
// Draft is never a target (no surface moves a Spec back to draft), and a done Spec gets
// no select at all: it is reopened from its record, which asks for the reason the server
// requires (spec-566 dec-9).
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { updateDocStatus } from '../api/client';
import { SPEC_STATUSES, type SpecStatus } from '../api/types';
import { blockerFragments, blockerSummary } from '../components/TransitionSentence';
import { TagDialogShell } from '../components/TagDialogShell';
import { phaseDisplayName } from '../utils/phaseDisplay';

/** The tabbed page's rubric counts, for the move out of the current phase. */
type PhaseMoveFacts = Omit<Parameters<typeof blockerFragments>[0], 'currentPhase'>;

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
  // The move the reader chose, pinned with the phase it was chosen FROM: the page's
  // phase is live (t-11), and a confirmation must never turn into a different move.
  const [move, setMove] = useState<{ from: SpecStatus; to: SpecStatus } | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);

  // Moved elsewhere while the reader was deciding: close, so nothing confirms a move
  // from a phase the Spec is no longer in.
  useEffect(() => {
    if (move && move.from !== phase) setMove(null);
  }, [phase, move]);

  useLayoutEffect(() => {
    if (!open || !buttonRef.current) return;
    const rect = buttonRef.current.getBoundingClientRect();
    setMenuPos({ top: rect.bottom + 4, left: Math.max(8, rect.right - MENU_WIDTH) });
  }, [open]);

  // Open: focus the first state the reader can choose.
  useEffect(() => {
    if (open && menuPos) menuRef.current?.querySelector<HTMLElement>('button:not([aria-disabled="true"])')?.focus();
  }, [open, menuPos]);

  useEffect(() => {
    if (!open) return;
    const close = () => {
      setOpen(false);
      buttonRef.current?.focus();
    };
    function onDown(e: MouseEvent) {
      const t = e.target as Node;
      if (menuRef.current?.contains(t) || buttonRef.current?.contains(t)) return;
      setOpen(false);
    }
    // Capture, and consume: the menu's keys are its own, not the page's (the build
    // map clears its selection on a document-level Escape).
    function onKey(e: KeyboardEvent) {
      const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('button') ?? []);
      const at = items.indexOf(document.activeElement as HTMLElement);
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
      } else if (e.key === 'Tab') {
        setOpen(false);
      } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && items.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        const step = e.key === 'ArrowDown' ? 1 : -1;
        items[(at + step + items.length) % items.length].focus();
      }
    }
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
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
                  // Kept focusable so the current state is announced; it just does nothing.
                  aria-disabled={current}
                  onClick={() => {
                    if (current) return;
                    setOpen(false);
                    // Focus the select first: the dialog returns focus to whatever held
                    // it when it opened, and this menu item is about to unmount.
                    buttonRef.current?.focus();
                    setMove({ from: phase, to: s });
                  }}
                  className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left text-sm text-primary hover:bg-overlay focus:bg-overlay focus:outline-hidden aria-disabled:cursor-default aria-disabled:hover:bg-transparent"
                >
                  <span className="font-medium">{phaseDisplayName(s)}</span>
                  {current && <span className="text-xs text-muted">current</span>}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
      {move && (
        <ConfirmPhaseMove
          docId={docId}
          from={move.from}
          to={move.to}
          facts={facts}
          onClose={() => setMove(null)}
          onMoved={(to) => {
            setMove(null);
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

  // The shared dialog shell gives the focus trap, the consumed Escape and focus back to
  // the select. While the write is in flight nothing closes it, so a failure is seen.
  return (
    <TagDialogShell
      title="Change spec state"
      testId="phase-move-dialog"
      onClose={() => {
        if (!submitting) onClose();
      }}
      footer={
        <>
          <button type="button" className="verify-chip" onClick={onClose} disabled={submitting}>
            Cancel
          </button>
          <button type="button" className="verify-chip verify-chip-primary" onClick={confirm} disabled={submitting}>
            {submitting ? 'Moving…' : `Move to ${phaseDisplayName(to)}`}
          </button>
        </>
      }
    >
      <p className="text-sm text-primary">
        Move this spec from {phaseDisplayName(from)} {backward ? 'back ' : ''}to {phaseDisplayName(to)}?
      </p>
      {blockers.length > 0 && (
        <p data-testid="phase-move-warnings" className="rounded-lg border border-edge bg-overlay px-3 py-2 text-sm text-status-warning-text">
          {blockerSummary(blockers, to)}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-status-danger-text">
          {error}
        </p>
      )}
    </TagDialogShell>
  );
}
