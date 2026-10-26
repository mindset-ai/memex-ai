// spec-590 t-15 — the ⋯ re-order menu on a row: Move to top, Move up, Move down (ac-45).
//
// It is the non-drag path (agreed 2026-10-20), so it is built for the keyboard first:
// a real button opens it; focus moves to the first item; Arrow keys, Home and End move
// between items; Enter or Space picks one; Escape closes it and gives focus back to the
// button; Tab closes it and moves on. The menu renders in place, not in a portal, so the
// tab order stays the page's own (SpecMenu portals to <body>, which leaves a keyboard
// user's Tab on the page behind it).
//
// The caller decides what a verb writes. On the Milestones page it is milestone rank;
// t-17's Order of work can hand the same verbs to milestone order. A row that can move
// neither way (the only row) gets no menu at all.
//
// spec-592 t-9: `actions` adds other acts after the move items, on the same keyboard
// contract (the Milestones row's Pause milestone / Unpause). A row with actions keeps its
// menu even when it can move neither way.

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';

export type RowMoveVerb = 'top' | 'up' | 'down';

/** A non-move entry after the move items: the menu closes (focus back on ⋯), then `onPick` runs. */
export interface RowMenuAction {
  id: string;
  text: string;
  onPick: () => void;
}

export interface RowMoveMenuProps {
  /** The button's accessible name, e.g. "Re-order Northwind launch". */
  label: string;
  /** False for the first row: no Move to top, no Move up. */
  canMoveUp: boolean;
  /** False for the last row: no Move down. */
  canMoveDown: boolean;
  onMove: (verb: RowMoveVerb) => void;
  /** Entries after the move items (spec-592 t-9). */
  actions?: readonly RowMenuAction[];
}

interface MenuEntry {
  key: string;
  text: string;
  pick: () => void;
}

const ITEMS: ReadonlyArray<{ verb: RowMoveVerb; text: string }> = [
  { verb: 'top', text: 'Move to top' },
  { verb: 'up', text: 'Move up' },
  { verb: 'down', text: 'Move down' },
];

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

export function RowMoveMenu({ label, canMoveUp, canMoveDown, onMove, actions = [] }: RowMoveMenuProps) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const wrapRef = useRef<HTMLDivElement>(null);
  const items: MenuEntry[] = [
    ...ITEMS.filter((i) => (i.verb === 'down' ? canMoveDown : canMoveUp)).map((i) => ({
      key: i.verb,
      text: i.text,
      pick: () => onMove(i.verb),
    })),
    ...actions.map((a) => ({ key: a.id, text: a.text, pick: a.onPick })),
  ];

  useEffect(() => {
    if (open) itemRefs.current[0]?.focus();
  }, [open]);

  // A pointer press anywhere else closes it, like any menu.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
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
      // Tab / Shift+Tab leave the menu as if it had never opened: focus moves on from
      // the button, forward or back. Done by hand, so the result never depends on where
      // the browser thinks the (now removed) menu item sat.
      setOpen(false);
      focusFrom(buttonRef.current, e.shiftKey ? -1 : 1);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const pick = (entry: MenuEntry) => {
    close();
    entry.pick();
  };

  return (
    <div ref={wrapRef} className="relative" data-testid="row-move-menu">
      <button
        ref={buttonRef}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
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
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKey}
          className="absolute right-0 top-full mt-1 z-30 w-40 rounded-lg border border-edge bg-panel shadow-xl py-1"
        >
          {items.map((item, i) => (
            <button
              key={item.key}
              ref={(el) => {
                itemRefs.current[i] = el;
              }}
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={() => pick(item)}
              className="w-full px-3 py-1.5 text-left text-sm text-secondary hover:text-primary hover:bg-overlay focus:bg-overlay focus:text-primary focus:outline-hidden"
            >
              {item.text}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
