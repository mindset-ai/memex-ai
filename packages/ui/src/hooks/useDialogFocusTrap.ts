// The modal-dialog keyboard contract, in one place. Born in TagDialogShell (spec-418
// t-6, ac-34) and lifted out by spec-590 t-35 so PromptButton's copy dialog, which
// cannot wear TagDialogShell's chrome (a wide, scrolling prompt canvas and a footer
// that changes after a copy), keeps the same behaviour rather than a second copy of it:
//   - on open, focus moves INTO the panel: an explicit [data-autofocus] target if the
//     dialog marks one, else its first focusable control, else the panel itself;
//   - FOCUS TRAP: Tab / Shift+Tab cycle within the panel, never escaping to the page;
//   - Escape closes, wherever focus is;
//   - on unmount, focus RETURNS to the element that had it when the dialog opened (the
//     trigger), so a keyboard user lands back where they were.
//
// The panel element should carry tabIndex={-1} so the "else the panel" fallback can
// take focus.

import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function useDialogFocusTrap(panelRef: RefObject<HTMLElement | null>, onClose: () => void): void {
  // The element focused when the dialog opened, captured once before focus moves inward.
  const triggerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    triggerRef.current = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    const preferred =
      panel?.querySelector<HTMLElement>('[data-autofocus]') ?? panel?.querySelector<HTMLElement>(FOCUSABLE);
    (preferred ?? panel)?.focus();
    return () => {
      // Return focus to whatever opened us (guard against a detached node).
      const trigger = triggerRef.current;
      if (trigger && document.contains(trigger)) trigger.focus();
    };
  }, [panelRef]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== 'Tab') return;
      const panel = panelRef.current;
      if (!panel) return;
      const nodes = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (nodes.length === 0) {
        e.preventDefault();
        panel.focus();
        return;
      }
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey && (active === first || active === panel)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    }
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [panelRef, onClose]);
}
