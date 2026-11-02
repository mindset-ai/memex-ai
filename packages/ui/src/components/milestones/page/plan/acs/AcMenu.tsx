// spec-608 t-1 / t-7 (dec-1) — the ⋯ menu on a milestone AC row: Edit, Accept (or
// Withdraw acceptance on an accepted AC) and Remove. Which items it holds is the row's
// call (AcRow, from the stage and write access); this file is only the menu.
//
// It follows SpecMenu's look (the ⋯ trigger, a 200px panel, a rule before a danger item)
// and adds the keyboard menu-button contract SpecMenu leaves out: the trigger carries
// aria-haspopup="menu" and aria-expanded; opening it (click, Enter, Space or ArrowDown)
// focuses the first item; ArrowUp / ArrowDown move through the items and wrap, Home / End
// jump; Escape closes it and puts focus back on the trigger; Tab or a click elsewhere
// closes it.
//
// Choosing an item puts focus back on the trigger BEFORE the item runs, so a dialog the
// item opens records the trigger as the element to return focus to when it closes
// (useDialogFocusTrap). The panel is rendered beside the trigger, not portalled: the AC
// list sits in no clipping box.

import { forwardRef, useEffect, useId, useImperativeHandle, useRef, useState, type KeyboardEvent } from 'react';

export interface AcMenuItem {
  label: string;
  onSelect: () => void;
  /** A destructive act (Remove): danger ink, after a rule. */
  danger?: boolean;
}

export interface AcMenuProps {
  /** `ac-N`, for the trigger's accessible name ("Actions for ac-N"). */
  acHandle: string;
  items: readonly AcMenuItem[];
}

/** What a caller may do with the menu from outside: put focus back on its trigger. */
export interface AcMenuHandle {
  focus: () => void;
}

export const AcMenu = forwardRef<AcMenuHandle, AcMenuProps>(function AcMenu({ acHandle, items }, ref) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  useImperativeHandle(ref, () => ({ focus: () => triggerRef.current?.focus() }), []);

  const itemButtons = () => Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  };

  // Focus the first item once the panel is in the DOM.
  useEffect(() => {
    if (open) itemButtons()[0]?.focus();
  }, [open]);

  // A press anywhere outside the trigger and the panel closes it, leaving focus where it went.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const onTriggerKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowDown' && !open) {
      e.preventDefault();
      setOpen(true);
    }
  };

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const buttons = itemButtons();
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const move = (to: number) => {
      e.preventDefault();
      buttons[(to + buttons.length) % buttons.length]?.focus();
    };
    if (e.key === 'ArrowDown') move(at + 1);
    else if (e.key === 'ArrowUp') move(at - 1);
    else if (e.key === 'Home') move(0);
    else if (e.key === 'End') move(buttons.length - 1);
    else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === 'Tab') close(false);
  };

  return (
    <div className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-label={`Actions for ${acHandle}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={onTriggerKey}
        className={`inline-flex h-7 w-7 items-center justify-center rounded-md text-muted transition-colors hover:bg-overlay hover:text-primary focus-visible:outline-2 focus-visible:outline-accent ${
          open ? 'bg-overlay text-primary' : ''
        }`}
      >
        <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <circle cx="5" cy="12" r="1.75" />
          <circle cx="12" cy="12" r="1.75" />
          <circle cx="19" cy="12" r="1.75" />
        </svg>
      </button>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={`Actions for ${acHandle}`}
          onKeyDown={onMenuKey}
          className="absolute right-0 top-8 z-30 w-[200px] rounded-lg border border-edge bg-panel py-1 shadow-xl"
        >
          {items.map((item, i) => (
            <div key={item.label}>
              {item.danger && i > 0 && <div className="my-1 border-t border-edge-subtle" />}
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                onClick={() => {
                  close(true);
                  item.onSelect();
                }}
                className={`flex w-full items-center px-3 py-1.5 text-left text-sm transition-colors focus:outline-hidden ${
                  item.danger
                    ? 'text-status-danger-text hover:bg-status-danger-bg focus:bg-status-danger-bg'
                    : 'text-secondary hover:bg-overlay hover:text-primary focus:bg-overlay focus:text-primary'
                }`}
              >
                {item.label}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
});
