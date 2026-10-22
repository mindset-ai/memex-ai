// spec-589 t-7 (dec-2, c-12) — the one reason dialog behind Pause… and Unpause…, opened
// from the board card's menu (t-8) and the Spec page (t-9).
//
// It borrows ArchiveSpecDialog's STRUCTURE only — a portal, a form with a reason box,
// a counter, inline errors, Cancel + one primary action — and none of its severity.
// Archive withholds a Spec from every agent; a pause is advisory and fully reversible
// (dec-1: agents stop and ask, people are never stopped). So: neutral styling, the
// primary button, no danger colour, no warning icon.
//
// The reason is required (every pause and unpause goes on the record with a reason,
// dec-4) and capped at the server's 280. This Memex is publicly readable, so the
// placeholder warns before anything is typed [std-31] — the reason renders as text
// on the banner, the card tooltip and in agent output.
//
// std-34: a human surface, so it names no MCP tool and implies no MCP-only step.

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { Button, TextArea } from './ui';
import { pauseDoc, unpauseDoc } from '../api/client';

/** Mirrors PAUSE_REASON_MAX_LENGTH in the server's spec-pause service, so the user is
 *  told before the request, not by a 400 afterwards. The server remains the enforcer. */
export const PAUSE_REASON_MAX_LENGTH = 280;

export type PauseReasonDialogMode = 'pause' | 'unpause';

export interface PauseReasonDialogProps {
  /** Which act the dialog performs. */
  mode: PauseReasonDialogMode;
  /** The Spec's document id (the REST routes take the id). */
  docId: string;
  /** The Spec's title, shown as plain text in the question. */
  title: string;
  /** Called once: on Cancel, Escape, a backdrop click or ×, or after a successful act.
   *  Never while the act is in flight. */
  onClose: () => void;
  /** Called once the server accepted the act, with the trimmed reason, before onClose. */
  onDone?: (reason: string) => void;
}

const COPY: Record<
  PauseReasonDialogMode,
  { heading: string; action: string; busy: string; explainer: string | null; failure: string }
> = {
  pause: {
    heading: 'Pause Spec',
    action: 'Pause',
    busy: 'Pausing…',
    explainer: 'Agents will stop and ask before working on this Spec. You can unpause any time.',
    failure: 'Could not pause this spec.',
  },
  unpause: {
    heading: 'Unpause Spec',
    action: 'Unpause',
    busy: 'Unpausing…',
    explainer: null,
    failure: 'Could not unpause this spec.',
  },
};

const PLACEHOLDER = "Visible to anyone who can read this Memex. Don't name people or customers.";

export function PauseReasonDialog({ mode, docId, title, onClose, onDone }: PauseReasonDialogProps) {
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const copy = COPY[mode];
  const trimmed = reason.trim();
  const ids = useId();
  // Where focus was when the dialog opened (its trigger). Read during the first render,
  // before the mount effect below moves focus into the reason box.
  const returnFocusTo = useRef<Element | null>(typeof document === 'undefined' ? null : document.activeElement);

  // Every dismissal goes through here. While the act is in flight the dialog cannot be
  // dismissed: closing mid-request would hide whether the pause landed, and the
  // success path then closes it exactly once.
  const requestClose = useCallback(() => {
    if (!submitting) onClose();
  }, [submitting, onClose]);

  useEffect(() => {
    inputRef.current?.focus();
    // On every way out (Cancel, Escape, the backdrop, ×, or success) hand focus back to
    // the trigger — if it is still on the page. After a successful act the page swaps
    // that trigger for its opposite (Pause… ⇄ Unpause…), which takes focus itself when
    // it mounts (t-9, pauseHandoff); until then the trigger holds it.
    const target = returnFocusTo.current;
    return () => {
      if (target instanceof HTMLElement && target.isConnected) target.focus();
    };
  }, []);

  // After a refusal, put the user back in the reason box so they can fix it and retry.
  useEffect(() => {
    if (error) inputRef.current?.focus();
  }, [error]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') requestClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [requestClose]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await (mode === 'pause' ? pauseDoc : unpauseDoc)(docId, trimmed);
      onDone?.(trimmed);
      onClose();
    } catch (err) {
      // Inline: the dialog stays open with the typed reason intact, so a refusal
      // (e.g. an archived Spec) costs the user nothing.
      setError(err instanceof Error && err.message ? err.message : copy.failure);
      setSubmitting(false);
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
      onClick={requestClose}
    >
      <form
        className="w-full max-w-md rounded-xl border border-edge bg-panel shadow-2xl"
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${ids}-title`}
      >
        <div className="px-6 py-4 border-b border-edge flex items-center justify-between">
          <h2 id={`${ids}-title`} className="text-base font-semibold text-heading">
            {copy.heading}
          </h2>
          <button
            type="button"
            onClick={requestClose}
            disabled={submitting}
            className="text-muted hover:text-primary transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            aria-label="Close"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
        <div className="p-6 space-y-3">
          <p className="text-sm text-primary">
            {copy.action} <span className="font-medium text-heading">“{title}”</span>?
          </p>
          {copy.explainer && <p className="text-sm text-muted">{copy.explainer}</p>}
          <label
            htmlFor={`${ids}-reason`}
            className="block text-xs font-medium uppercase tracking-wider text-muted pt-1"
          >
            Reason
          </label>
          <TextArea
            id={`${ids}-reason`}
            ref={inputRef}
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={PAUSE_REASON_MAX_LENGTH}
            required
            // readOnly, not disabled, while in flight: the box keeps its place in the
            // focus order, so the refocus after a refusal lands.
            readOnly={submitting}
            aria-busy={submitting}
            placeholder={PLACEHOLDER}
            aria-describedby={`${ids}-count`}
          />
          <p id={`${ids}-count`} className="text-xs text-muted text-right tabular-nums">
            {reason.length}/{PAUSE_REASON_MAX_LENGTH}
          </p>
          {/* Readable as an error (role, accent border) but neutral: a refused pause is
              not a destructive event, so no danger colour (c-12). */}
          {error && (
            <div role="alert" className="text-sm text-primary border-l-2 border-edge-strong pl-3">
              {error}
            </div>
          )}
        </div>
        <div className="px-6 py-4 border-t border-edge flex items-center justify-end gap-2">
          <Button type="button" variant="secondary" size="sm" onClick={requestClose} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" size="sm" variant="primary" disabled={submitting || !trimmed}>
            {submitting ? copy.busy : copy.action}
          </Button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
