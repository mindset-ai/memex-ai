// The large prompt dialog: a long prompt shown on its own canvas with one Copy action.
//
// spec-697 dec-4 retired it from every copy-prompt button (a click now copies one short
// line at once, CopyPromptButton). It stays only for the in-app agent's refusal hand-off
// (std-38, MindsetAgentHost), where the agent writes long text at runtime.
import { useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from './ui';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap';

// spec-585: exported for MindsetAgentHost's refusal handoff (std-38).
export function PromptDialog({
  title,
  prompt,
  onCopy,
  onClose,
}: {
  title: string;
  prompt: string;
  onCopy?: (prompt: string) => void;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  // spec-590 t-35 (ac-54): the same keyboard contract as every other modal here —
  // focus moves in on open (to "Copy prompt", the dialog's one action), Tab and
  // Shift+Tab stay inside, Escape closes from anywhere, and focus goes back to the
  // button or link that opened it. Shared with TagDialogShell, whose chrome this
  // wide, scrolling prompt dialog cannot wear.
  const panelRef = useRef<HTMLDivElement>(null);
  useDialogFocusTrap(panelRef, onClose);
  // The dialog is named by its heading and described by the copy-and-paste guidance
  // (std-23 invariant 3), so a screen reader hears that guidance when focus lands on
  // "Copy prompt" (spec-590 t-35).
  const titleId = useId();
  const guidanceId = useId();

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopyFailed(false);
      // spec-282 dec-5(B): the copied state is STICKY (no auto-reset) — once the
      // clipboard is loaded the dialog stays in its "Copied. Now go and paste"
      // state: the confirmation sits next to the action and the copy button has
      // become a Close button (one obvious click to dismiss).
      setCopied(true);
      onCopy?.(prompt);
    } catch {
      // Clipboard blocked (NotAllowedError / non-HTTPS): the prompt is already
      // on screen and selectable, so we just tell the user to copy manually.
      setCopyFailed(true);
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={guidanceId}
        tabIndex={-1}
        className="w-full sm:w-[900px] sm:max-w-[92vw] max-h-[85vh] flex flex-col rounded-t-xl sm:rounded-xl border border-edge bg-panel shadow-2xl focus:outline-hidden"
      >
        <div className="flex items-center justify-between px-5 py-3 border-b border-edge">
          <h2 id={titleId} className="text-sm font-semibold text-heading">
            {title}
          </h2>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="p-1 rounded-md text-muted hover:text-primary hover:bg-overlay transition-colors"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Guidance — plain prose, deliberately NOT boxed (spec-282 dec-5): the
            bordered "canvas" treatment is reserved for the prompt artifact
            below, so the thing you copy is the thing that looks liftable. */}
        <p id={guidanceId} className="mx-5 mt-4 text-xs text-secondary">
          <span className="font-medium text-heading">Copy this prompt and paste it into a coding-agent session</span>{' '}
          (e.g. Claude Code) to hand the work off. It's also a template — read it to learn the
          prompting pattern.
        </p>

        {copyFailed && (
          <p role="alert" className="px-5 pt-3 text-xs text-status-danger-text">
            Couldn't write to the clipboard — select the text below and copy it manually.
          </p>
        )}

        {/* The prompt sits on its own canvas — a bordered, inset surface
            distinct from the dialog chrome — so it reads as the artifact to
            copy (spec-282 dec-5). Read-only (D-1): shown verbatim and selectable
            but not editable; Copy emits exactly this text. */}
        <pre className="flex-1 overflow-auto mx-5 my-4 p-4 rounded-lg border border-edge bg-surface text-xs text-secondary whitespace-pre-wrap wrap-break-word select-text">
          {prompt}
        </pre>

        {/* spec-282 dec-5(B): once copied, the confirmation sits right next to
            the action and the copy button has BECOME the Close button — one
            obvious click to dismiss and get back to the coding agent. */}
        <div className="flex items-center justify-end gap-3 px-5 py-3 border-t border-edge">
          {copied ? (
            <>
              <p
                role="status"
                data-testid="copy-confirmation"
                className="text-xs font-medium text-heading"
              >
                Copied. Now go to your coding agent and paste.
              </p>
              <Button type="button" variant="agent" size="sm" onClick={onClose} autoFocus>
                Close
              </Button>
            </>
          ) : (
            <>
              <Button type="button" variant="secondary" size="sm" onClick={onClose}>
                Close
              </Button>
              <Button type="button" variant="agent" size="sm" onClick={handleCopy} data-autofocus>
                Copy prompt
              </Button>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
