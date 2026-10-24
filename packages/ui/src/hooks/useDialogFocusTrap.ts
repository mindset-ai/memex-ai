// The modal-dialog keyboard contract, in one place. Born in TagDialogShell (spec-418
// t-6, ac-34) and lifted out by spec-590 t-35 so PromptButton's copy dialog, which
// cannot wear TagDialogShell's chrome (a wide, scrolling prompt canvas and a footer
// that changes after a copy), keeps the same behaviour rather than a second copy of it:
//   - on open, focus moves INTO the panel: an explicit [data-autofocus] target if the
//     dialog marks one, else its first focusable control, else the panel itself;
//   - FOCUS TRAP: Tab / Shift+Tab cycle within the panel, never escaping to the page,
//     and a Tab pressed while focus sits outside it (on <body>, say) is pulled back to
//     its first control (Shift+Tab: its last);
//   - only controls a keyboard can reach count as stops: hidden, inert, tabindex="-1"
//     and not-rendered controls are skipped, so none of them becomes the "last" stop;
//   - Escape closes, wherever focus is;
//   - on unmount, focus RETURNS to the element that had it when the dialog opened (the
//     trigger), so a keyboard user lands back where they were.
//
// The panel element should carry tabIndex={-1} so the "else the panel" fallback can
// take focus.

import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Whether `el` occupies the page. A browser answers from layout (an element with no
 *  box has no client rects). jsdom has no layout, so every element reports no rects
 *  there, including the open panel itself; when the panel has none, fall back to the
 *  computed `display` of the element and its ancestors. Either way `visibility:
 *  hidden` (which inherits) also takes a control out of the tab order. */
function isRendered(el: HTMLElement, layoutKnown: boolean): boolean {
  if (getComputedStyle(el).visibility === 'hidden') return false;
  if (layoutKnown) return el.getClientRects().length > 0;
  for (let node: Element | null = el; node; node = node.parentElement) {
    if (getComputedStyle(node).display === 'none') return false;
  }
  return true;
}

/** The panel's keyboard stops, in document order. */
function tabStops(panel: HTMLElement): HTMLElement[] {
  const layoutKnown = panel.getClientRects().length > 0;
  return Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => el.tabIndex >= 0 && !el.closest('[hidden], [inert]') && isRendered(el, layoutKnown),
  );
}

export function useDialogFocusTrap(panelRef: RefObject<HTMLElement | null>, onClose: () => void): void {
  // The element focused when the dialog opened, captured once before focus moves inward.
  const triggerRef = useRef<HTMLElement | null>(null);
  // The newest onClose, read at keypress time, so the listener below is added once per
  // open rather than re-added on every render (callers pass a fresh arrow each render).
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    triggerRef.current = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    const preferred = panel?.querySelector<HTMLElement>('[data-autofocus]') ?? (panel ? tabStops(panel)[0] : null);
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
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const panel = panelRef.current;
      if (!panel) return;
      const nodes = tabStops(panel);
      if (nodes.length === 0) {
        e.preventDefault();
        panel.focus();
        return;
      }
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (!active || !panel.contains(active)) {
        // Focus has slipped outside the panel (a click on the backdrop, a blur to
        // <body>): bring it back in rather than letting Tab walk the page.
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && (active === first || active === panel)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    }
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [panelRef]);
}
