// spec-590 t-28 — how an in-place dropdown closes: on a click outside it, and on Escape.
//
// Escape is caught on the WINDOW in the capture phase, before a dialog's own document
// listener sees it (TagDialogShell closes the whole dialog on Escape), so Escape inside
// a dropdown closes only the dropdown, and focus goes back to the control that opened
// it. A dropdown outside any dialog behaves the same.

import { useEffect, type RefObject } from 'react';

export function useDropdownDismiss(
  open: boolean,
  close: () => void,
  containerRef: RefObject<HTMLElement | null>,
  returnFocusTo: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (containerRef.current?.contains(e.target as Node)) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      e.preventDefault();
      close();
      returnFocusTo.current?.focus();
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open, close, containerRef, returnFocusTo]);
}
