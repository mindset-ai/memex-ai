// spec-590 t-28 — how an in-place dropdown closes: on a click outside it, on focus
// leaving it, and on an Escape pressed inside it.
//
// Escape is caught on the WINDOW in the capture phase, before a dialog's own document
// listener sees it (TagDialogShell closes the whole dialog on Escape), so Escape inside
// a dropdown closes only the dropdown, and focus goes back to the control that opened
// it. An Escape from anywhere else (⌘K, a PromptButton dialog opened over the page,
// another open dropdown) is left alone: only one whose target or focused element is
// inside the container is this dropdown's.

import { useEffect, type RefObject } from 'react';

export function useDropdownDismiss(
  open: boolean,
  close: () => void,
  containerRef: RefObject<HTMLElement | null>,
  returnFocusTo: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    const container = containerRef.current;
    if (!open || !container) return;
    const inside = (node: EventTarget | null) => node instanceof Node && container.contains(node);
    const onDown = (e: MouseEvent) => {
      if (!inside(e.target)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !(inside(e.target) || inside(document.activeElement))) return;
      e.stopPropagation();
      e.preventDefault();
      close();
      returnFocusTo.current?.focus();
    };
    // Focus moving to another control outside closes it; focus lost to nothing (the
    // window blurring, say) does not.
    const onFocusOut = (e: FocusEvent) => {
      if (e.relatedTarget instanceof Node && !inside(e.relatedTarget)) close();
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    container.addEventListener('focusout', onFocusOut);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey, true);
      container.removeEventListener('focusout', onFocusOut);
    };
  }, [open, close, containerRef, returnFocusTo]);
}
