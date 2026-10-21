// spec-590 t-17 — where a move in Order of work lands, as pure rules over the list of
// the milestone's not-Done Spec handles in board order.
//
// milestone order takes the milestone's FULL new list (S10, t-9), so both the drag and
// the ⋯ menu produce the whole list, never a position or a key: the server re-deals the
// board keys the members already hold. Every function returns a NEW array (the input is
// untouched), or null when the move would leave the order as it is — and then nothing
// is written.

import type { RowMoveVerb } from '../../../list/RowMoveMenu';

function moved(handles: readonly string[], from: number, to: number): string[] | null {
  if (from < 0 || from === to) return null;
  const rest = handles.filter((_, i) => i !== from);
  return [...rest.slice(0, to), handles[from]!, ...rest.slice(to)];
}

/** The list once row `index` takes a ⋯ menu verb, or null at the edge it cannot pass. */
export function menuOrder(handles: readonly string[], index: number, verb: RowMoveVerb): string[] | null {
  if (verb === 'top') return index > 0 ? moved(handles, index, 0) : null;
  if (verb === 'up') return index > 0 ? moved(handles, index, index - 1) : null;
  return index < handles.length - 1 ? moved(handles, index, index + 1) : null;
}

/**
 * The list once `handle` is dropped in gap `gap` (gap i sits above row i; gap n is below
 * the last row), or null when the drop is where the row already sits.
 */
export function dropOrder(handles: readonly string[], handle: string, gap: number): string[] | null {
  const from = handles.indexOf(handle);
  if (from < 0) return null;
  // Removing the row first shifts every gap below it up by one.
  return moved(handles, from, gap > from ? gap - 1 : gap);
}
