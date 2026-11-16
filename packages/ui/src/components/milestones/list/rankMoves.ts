// spec-590 t-15 — where a re-rank on the Milestones page lands, as pure rules.
//
// A drag and the ⋯ menu make the same write: milestone rank with { top } | { before } |
// { after } another milestone's handle (ac-45). The drag's rule is the board's own
// (spec-455's dropTarget: after the row above the gap, else before the row below it,
// null when the row would stay put), so the two drag surfaces cannot disagree. The menu
// names its neighbours directly. Neither ever sends a position or a key: the server
// mints the key, and the order IS the position.

import { dropTarget } from '../../spec-board/boardOrder';
import type { MilestoneListItem, MilestoneRankTarget } from '../../../api/milestones';
import type { RowMoveVerb } from './RowMoveMenu';

type Ranked = Pick<MilestoneListItem, 'id' | 'handle'>;

/** The rank a drop in gap `slot` makes for the dragged row, or null when it stays put. */
export function dragRankTarget(rows: readonly Ranked[], draggedId: string, slot: number): MilestoneRankTarget | null {
  return dropTarget(rows, draggedId, slot);
}

/** The rank a ⋯ menu verb makes for row `index`, or null at the edge it cannot pass. */
export function menuRankTarget(rows: readonly Ranked[], index: number, verb: RowMoveVerb): MilestoneRankTarget | null {
  const above = rows[index - 1];
  const below = rows[index + 1];
  if (verb === 'top') return above ? { top: true } : null;
  if (verb === 'up') return above ? { before: above.handle } : null;
  return below ? { after: below.handle } : null;
}

/**
 * The list as it reads once `handle` has moved to `target`, numbered from 1 again: the
 * optimistic order shown until the server's list comes back. A new array of new rows;
 * the input is untouched. An unknown handle or anchor leaves the order as it was.
 */
export function placeLocally(
  rows: readonly MilestoneListItem[],
  handle: string,
  target: MilestoneRankTarget,
): MilestoneListItem[] {
  const renumber = (list: readonly MilestoneListItem[]) => list.map((r, i) => ({ ...r, position: i + 1 }));
  const moving = rows.find((r) => r.handle === handle);
  const rest = rows.filter((r) => r.handle !== handle);
  const at = insertionIndex(rest, target);
  if (!moving || at === null) return renumber(rows);
  return renumber([...rest.slice(0, at), moving, ...rest.slice(at)]);
}

/** Where in `rest` (the list without the moving row) the target puts it, or null. */
function insertionIndex(rest: readonly Ranked[], target: MilestoneRankTarget): number | null {
  if ('top' in target) return 0;
  const anchor = 'before' in target ? target.before : target.after;
  const i = rest.findIndex((r) => r.handle === anchor);
  if (i < 0) return null;
  return 'before' in target ? i : i + 1;
}
