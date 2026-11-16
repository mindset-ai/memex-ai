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
//
// spec-608 t-7: the menu itself (the button, the keyboard contract, Tab by hand) now lives
// in the shared RowMenu, which the milestone AC row's menu uses too; this file is only the
// re-order items.

import { RowMenu, type RowMenuItem } from '../RowMenu';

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

const ITEMS: ReadonlyArray<{ verb: RowMoveVerb; text: string }> = [
  { verb: 'top', text: 'Move to top' },
  { verb: 'up', text: 'Move up' },
  { verb: 'down', text: 'Move down' },
];

export function RowMoveMenu({ label, canMoveUp, canMoveDown, onMove, actions = [] }: RowMoveMenuProps) {
  const items: RowMenuItem[] = [
    ...ITEMS.filter((i) => (i.verb === 'down' ? canMoveDown : canMoveUp)).map((i) => ({
      key: i.verb,
      text: i.text,
      pick: () => onMove(i.verb),
    })),
    ...actions.map((a) => ({ key: a.id, text: a.text, pick: a.onPick })),
  ];
  return <RowMenu label={label} items={items} testId="row-move-menu" />;
}
