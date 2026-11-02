// The ⋯ menu a milestone-page row carries, rendered in place. Born as spec-590 t-15's
// RowMoveMenu (the Milestones list's and Order of work's re-order menu, plus spec-592's
// extra acts) and lifted out by spec-608 t-7 so the milestone AC row's menu (AcRow)
// shares one keyboard contract rather than a second copy of it:
//   - a real button opens it, with aria-haspopup="menu" and aria-expanded;
//   - focus moves to the first item; Arrow keys wrap, Home and End jump; Enter or Space
//     picks one;
//   - Escape closes it and gives focus back to the button, wherever focus sits: if a
//     re-render took the focused item away (a live refetch), the document-level Escape
//     still reaches it;
//   - Tab / Shift+Tab close it and move on from the button, forward or back, by hand, so
//     the result never depends on where the browser thinks the removed item sat;
//   - focus leaving the wrapper (a click or Tab elsewhere) closes it; so does a pointer
//     press outside;
//   - picking an item closes the menu and puts focus back on the button BEFORE the item
//     runs, so a dialog the item opens returns focus to the button when it closes.
// It renders in place, not in a portal, so the tab order stays the page's own (SpecMenu
// portals to <body>). Items carry a stable `key` (their slot), so a label that changes
// under an open menu keeps the same element and its focus. A `danger` item is set apart
// by a separator and danger ink.

import { useEffect, useId, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';

export interface RowMenuItem {
  /** The item's slot: stable across re-renders, even when its text changes. */
  key: string;
  text: string;
  pick: () => void;
  /** A destructive act: a separator before it and danger ink. */
  danger?: boolean;
}

export interface RowMenuProps {
  /** The button's accessible name, and the menu's. */
  label: string;
  items: readonly RowMenuItem[];
  /** The panel's width class; RowMoveMenu's is narrow. */
  widthClass?: string;
  testId?: string;
}

const TABBABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]';

/** Focus the tabbable element `step` places from `from` in document order (`from` itself when none). */
function focusFrom(from: HTMLElement | null, step: 1 | -1): void {
  if (!from) return;
  const all = Array.from(document.querySelectorAll<HTMLElement>(TABBABLE)).filter(
    (el) => el.tabIndex >= 0 && !el.closest('[role="menu"]'),
  );
  const next = all[all.indexOf(from) + step];
  (next ?? from).focus();
}

export function RowMenu({ label, items, widthClass = 'w-40', testId }: RowMenuProps) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const wrapRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (open) itemRefs.current[0]?.focus();
  }, [open]);

  // A pointer press elsewhere closes it; so does Escape anywhere, even once a re-render
  // has taken the focused item away and focus sits on <body>.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      const active = document.activeElement;
      if (!active || active === document.body || wrapRef.current?.contains(active)) buttonRef.current?.focus();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (items.length === 0) return null;

  const close = () => {
    setOpen(false);
    buttonRef.current?.focus();
  };

  const focusItem = (index: number) => {
    const n = items.length;
    itemRefs.current[((index % n) + n) % n]?.focus();
  };

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = itemRefs.current.findIndex((el) => el === document.activeElement);
    if (e.key === 'ArrowDown') focusItem(at + 1);
    else if (e.key === 'ArrowUp') focusItem(at - 1);
    else if (e.key === 'Home') focusItem(0);
    else if (e.key === 'End') focusItem(items.length - 1);
    else if (e.key === 'Escape') close();
    else if (e.key === 'Tab') {
      setOpen(false);
      focusFrom(buttonRef.current, e.shiftKey ? -1 : 1);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  // Focus that leaves the button and the menu closes it (a click or Tab elsewhere).
  const onBlur = (e: FocusEvent<HTMLDivElement>) => {
    const to = e.relatedTarget as Node | null;
    if (to && !wrapRef.current?.contains(to)) setOpen(false);
  };

  const pick = (item: RowMenuItem) => {
    close();
    item.pick();
  };

  return (
    <div ref={wrapRef} className="relative" data-testid={testId} onBlur={onBlur}>
      <button
        ref={buttonRef}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center justify-center w-7 h-7 rounded-md text-muted hover:text-primary hover:bg-overlay focus-visible:outline-2 focus-visible:outline-accent transition-colors"
      >
        <svg className="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <circle cx="5" cy="12" r="1.75" />
          <circle cx="12" cy="12" r="1.75" />
          <circle cx="19" cy="12" r="1.75" />
        </svg>
      </button>
      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKey}
          className={`absolute right-0 top-full mt-1 z-30 ${widthClass} rounded-lg border border-edge bg-panel shadow-xl py-1`}
        >
          {items.map((item, i) => [
            item.danger && i > 0 ? (
              <div key={`${item.key}-separator`} role="separator" className="my-1 border-t border-edge-subtle" />
            ) : null,
            <button
              key={item.key}
              ref={(el) => {
                itemRefs.current[i] = el;
              }}
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={() => pick(item)}
              className={`w-full px-3 py-1.5 text-left text-sm focus:outline-hidden ${
                item.danger
                  ? 'text-status-danger-text hover:bg-status-danger-bg focus:bg-status-danger-bg'
                  : 'text-secondary hover:text-primary hover:bg-overlay focus:bg-overlay focus:text-primary'
              }`}
            >
              {item.text}
            </button>,
          ])}
        </div>
      )}
    </div>
  );
}
