// spec-455 t-6 — the board's one order, as the client reads and writes it.
//
// Three pure rules, kept out of the components so they can be tested on their
// own (std-51):
//
//   orderColumn     the order a column shows: board order (key, then id) for
//                   every phase column; completion date, newest first, for Done
//                   (dec-2: Done never reads the board order).
//   dropTarget      where a drop on a slot places the card, from the VISIBLE
//                   cards in that column only, so a tag-filtered board makes the
//                   same write as the unfiltered board for the same neighbours.
//   provisionalKey  the key the card holds locally until the server answers,
//                   so the optimistic move renders in the right place.
//
// None of these ever shows a position to a person: the order IS the position.

import { compareBoardOrder, keyBetween } from '@memex/shared';
import type { DocSummary } from '../../api/types';
import type { PlacementTarget } from '../../api/docs';
import type { SpecKanbanStatus } from './types';

type Keyed = DocSummary & { boardKey: string };

const hasKey = (d: DocSummary): d is Keyed => typeof d.boardKey === 'string' && d.boardKey.length > 0;

/**
 * Board order over summaries that may lack a key. The server guarantees every
 * Spec has one (a CHECK), so a key-less card is a stale or partial payload: it
 * sorts after every keyed card, by id, rather than throwing mid-render.
 */
function byBoardOrder(x: DocSummary, y: DocSummary): number {
  if (hasKey(x) && hasKey(y)) return compareBoardOrder(x, y);
  if (hasKey(x)) return -1;
  if (hasKey(y)) return 1;
  return x.id < y.id ? -1 : x.id > y.id ? 1 : 0;
}

function byCompletionNewestFirst(x: DocSummary, y: DocSummary): number {
  const dx = Date.parse(x.statusChangedAt);
  const dy = Date.parse(y.statusChangedAt);
  return dy - dx || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);
}

/**
 * The board column a status renders in: legacy `review` / `implementation` map to
 * `specify` / `build` (doc-10 backfill), and anything that is not a board phase
 * (`approved`, a non-Spec status) has no column. The page buckets cards by this,
 * and a drop compares against it, so a legacy-status card dropped in the column
 * it is shown in is not mistaken for a cross-column move.
 */
export function columnOf(status: string): SpecKanbanStatus | null {
  if (status === 'review') return 'specify';
  if (status === 'implementation') return 'build';
  return (BOARD_COLUMNS as readonly string[]).includes(status) ? (status as SpecKanbanStatus) : null;
}

const BOARD_COLUMNS: readonly SpecKanbanStatus[] = ['draft', 'specify', 'build', 'verify', 'done'];

/** The cards of one column, in the order that column shows them. Returns a new array. */
export function orderColumn(column: SpecKanbanStatus, docs: readonly DocSummary[]): DocSummary[] {
  return [...docs].sort(column === 'done' ? byCompletionNewestFirst : byBoardOrder);
}

/**
 * Where a drop on slot `index` of a column places the dragged card.
 *
 * `cards` is the column as rendered: visible cards only, in order, including the
 * dragged card when it is dragged within its own column. Slot `i` is the gap
 * above `cards[i]`; slot `cards.length` is below the last card.
 *
 *  - after the visible card above the slot, if there is one;
 *  - otherwise before the visible card below it (the top of the column);
 *  - null when the drop would leave the card where it already is, when there is
 *    no other visible card to place against, or for a slot outside the column.
 *
 * Null means "no placement": a same-column drop does nothing, and a drop from
 * another column is a phase move only, so the card keeps its place.
 */
export function dropTarget(
  cards: readonly Pick<DocSummary, 'id' | 'handle'>[],
  draggedId: string,
  index: number,
): PlacementTarget | null {
  if (!Number.isInteger(index) || index < 0 || index > cards.length) return null;
  const from = cards.findIndex((c) => c.id === draggedId);
  if (from >= 0 && (index === from || index === from + 1)) return null;
  const others = cards.filter((c) => c.id !== draggedId);
  const at = from >= 0 && index > from ? index - 1 : index;
  const above = others[at - 1];
  if (above) return { after: above.handle };
  const below = others[at];
  if (below) return { before: below.handle };
  return null;
}

/**
 * The key the dragged card holds until the server's key arrives: a key between
 * the anchor and its neighbour in the loaded board order. The loaded board may be
 * tag-filtered, so this neighbour can differ from the server's, but it still
 * lands the card between the same VISIBLE cards. Null when the anchor is not
 * loaded, when the anchor is tied with its neighbour on the drop side (no key
 * lands between two equal keys; the server separates the tie, dec-4), or when no
 * key fits; the card then waits for the server instead of landing a slot off.
 */
export function provisionalKey(
  boardDocs: readonly DocSummary[],
  draggedId: string,
  target: PlacementTarget,
): string | null {
  const board = boardDocs.filter((d): d is Keyed => d.id !== draggedId && hasKey(d)).sort(compareBoardOrder);
  try {
    if ('top' in target) return keyBetween(null, board[0]?.boardKey ?? null);
    const handle = 'after' in target ? target.after : target.before;
    const at = board.findIndex((d) => d.handle === handle);
    if (at < 0) return null;
    const anchor = board[at]!.boardKey;
    const neighbour = ('after' in target ? board[at + 1] : board[at - 1])?.boardKey ?? null;
    if (neighbour === anchor) return null;
    return 'after' in target ? keyBetween(anchor, neighbour) : keyBetween(neighbour, anchor);
  } catch {
    // A tied or exhausted gap the generator refuses: the server re-keys it
    // (dec-4), so the card simply waits for the server's answer.
    return null;
  }
}
