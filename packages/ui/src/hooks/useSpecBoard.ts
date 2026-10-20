import { useState, type DragEvent, type Dispatch, type SetStateAction } from 'react';
import { DONE_GATE_BLOCKED, placeSpecs, updateDocStatus, type PlacementTarget } from '../api/client';
import { ApiError } from '../api/errors';
import { type DocSummary } from '../api/types';
import { useTelemetry } from './useTelemetry';
import { type SpecKanbanStatus } from '../components/spec-board/types';
import { dropTarget, provisionalKey } from '../components/spec-board/boardOrder';

interface UseSpecBoardArgs {
  // The current board docs + their setter — the drop handler reads the dragged
  // doc's current status and applies the optimistic status update (with rollback).
  docs: DocSummary[];
  setDocs: Dispatch<SetStateAction<DocSummary[]>>;
  // spec-111 t-8: a non-member can't restatus a spec; the drop handler bails.
  canWrite: boolean;
  // A card landing in Done sticks the Done column open so the user sees what
  // they just dropped.
  setDoneExpanded: Dispatch<SetStateAction<boolean>>;
}

/**
 * spec-566 dec-10 (ac-29) — a drop the done-gate refused.
 *
 * Non-null means: the card has been rolled back AND the user is owed the
 * override affordance. Rolling back alone is the spec-391 behaviour that got a
 * block at this seam reverted — the card just snapped home and said nothing.
 */
export interface GateBlockedDrop {
  docId: string;
  /** The server's refusal, which names the criterion and the calls that clear it. */
  message: string;
  /** The column the drop was aiming at, so a successful override can complete it. */
  target: SpecKanbanStatus;
}

/**
 * spec-455 t-6 — a drop onto a slot between cards: slot `index` of the column's
 * VISIBLE cards as rendered (`cards`). A drop with no slot is a drop on the
 * column's empty area.
 */
export interface DropSlot {
  index: number;
  cards: readonly DocSummary[];
}

/** The slot a drag is hovering, so the column can draw the insertion line. */
export interface HoverSlot {
  column: SpecKanbanStatus;
  index: number;
}

export interface SpecBoardDnd {
  draggingId: string | null;
  dragOverColumn: SpecKanbanStatus | null;
  setDragOverColumn: Dispatch<SetStateAction<SpecKanbanStatus | null>>;
  /** spec-455: the slot under the pointer, or null over a column's empty area. */
  hoverSlot: HoverSlot | null;
  handleDragStart: (e: DragEvent<HTMLElement>, docId: string) => void;
  handleDragEnd: () => void;
  /** `slot` is the hovered slot index when the pointer is over a card. */
  handleDragOver: (e: DragEvent<HTMLElement>, column: SpecKanbanStatus, slot?: number | null) => void;
  handleDrop: (e: DragEvent<HTMLElement>, column: SpecKanbanStatus, slot?: DropSlot | null) => Promise<void>;
  /** spec-566 ac-29: set when a drop hit the done-gate. The page renders the
   *  override affordance from it; null the rest of the time. */
  gateBlocked: GateBlockedDrop | null;
  /** Dismiss the override affordance without overriding. */
  clearGateBlocked: () => void;
  /** Complete the refused move after an override has been recorded. */
  completeAfterOverride: () => Promise<void>;
}

const anchorKind = (t: PlacementTarget) => ('top' in t ? 'top' : 'after' in t ? 'after' : 'before');

/**
 * The Specs board drag-and-drop state machine, lifted out of SpecList (spec-365
 * sol-6). Owns the drag/hover state and the start/end/over/drop handlers:
 *
 *  - a drop in ANOTHER column is the phase move: optimistic `updateDocStatus`
 *    with rollback, the spec-566 done-gate override, `board.phase_drag`;
 *  - spec-455: a drop onto a SLOT also places the card there (`placeSpecs`,
 *    optimistic, rolled back on failure, `board.reorder_drag`). Across columns
 *    the phase move runs first and a refused move places nothing. Done is
 *    date-ordered, so a drop there is a phase move only, as is a drop on a
 *    column's empty area;
 *  - the read-only guard, and the Done-column auto-expand-on-drop.
 */
export function useSpecBoard({
  docs,
  setDocs,
  canWrite,
  setDoneExpanded,
}: UseSpecBoardArgs): SpecBoardDnd {
  const { track } = useTelemetry(true);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverColumn, setDragOverColumn] = useState<SpecKanbanStatus | null>(null);
  const [hoverSlot, setHoverSlot] = useState<HoverSlot | null>(null);
  const [gateBlocked, setGateBlocked] = useState<GateBlockedDrop | null>(null);

  const handleDragStart = (e: DragEvent<HTMLElement>, docId: string) => {
    setDraggingId(docId);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', docId);
  };

  const handleDragEnd = () => {
    setDraggingId(null);
    setDragOverColumn(null);
    setHoverSlot(null);
  };

  const handleDragOver = (e: DragEvent<HTMLElement>, column: SpecKanbanStatus, slot: number | null = null) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dragOverColumn !== column) setDragOverColumn(column);
    if (slot === null) {
      if (hoverSlot !== null) setHoverSlot(null);
    } else if (hoverSlot?.column !== column || hoverSlot.index !== slot) {
      setHoverSlot({ column, index: slot });
    }
  };

  /** Set one card's key without touching anything else on it (or on the board). */
  const setKey = (docId: string, boardKey: DocSummary['boardKey']) =>
    setDocs((prev) => prev.map((d) => (d.id === docId ? { ...d, boardKey } : d)));

  /**
   * Place one card at `target` (its provisional key is already applied). On
   * success the server's key replaces the provisional one; on failure the card's
   * key goes back to `restoreKey`. Only the key is restored, so a phase move that
   * already succeeded stands.
   */
  const place = async (doc: DocSummary, target: PlacementTarget, restoreKey: DocSummary['boardKey']) => {
    try {
      const { placed } = await placeSpecs([doc.handle], target);
      const mine = placed.find((p) => p.handle === doc.handle);
      if (mine) setKey(doc.id, mine.boardKey);
    } catch (err) {
      console.error('Failed to place spec', err);
      setKey(doc.id, restoreKey);
    }
  };

  const handleDrop = async (e: DragEvent<HTMLElement>, column: SpecKanbanStatus, slot: DropSlot | null = null) => {
    e.preventDefault();
    // Read-only guard (spec-111 t-8): a non-member can't restatus or place a
    // spec even if a drag somehow fires. Server also rejects via canWriteMemex.
    if (!canWrite) return;
    const docId = e.dataTransfer.getData('text/plain') || draggingId;
    setDraggingId(null);
    setDragOverColumn(null);
    setHoverSlot(null);
    if (!docId) return;

    const current = docs.find((d) => d.id === docId);
    if (!current) return;

    // spec-455: Done is ordered by completion date, never by the board order, so
    // a slot there means nothing; no slot means the column's empty area.
    const target = slot && column !== 'done' ? dropTarget(slot.cards, docId, slot.index) : null;
    const crossColumn = current.status !== column;
    if (!crossColumn && !target) return;

    if (crossColumn) {
      // The drag interaction (intent). The OUTCOME is document.status_changed
      // (back-end); this captures whether drag-to-move is used vs the detail view.
      track('board.phase_drag', { from: current.status, to: column });
    }
    if (target) track('board.reorder_drag', { phase: column, crossColumn, anchor: anchorKind(target) });

    // Promote the drag-time auto-expand to a sticky open state once a card
    // actually lands in Done, so the user can see what they just dropped.
    if (column === 'done') setDoneExpanded(true);

    const key = target ? provisionalKey(docs, docId, target) : null;
    const previous = docs;
    setDocs((prev) =>
      prev.map((d) => (d.id === docId ? { ...d, status: column, ...(key ? { boardKey: key } : {}) } : d)),
    );

    if (crossColumn) {
      try {
        await updateDocStatus(docId, column);
      } catch (err) {
        // A refused phase move places nothing: the whole drop rolls back.
        setDocs(previous);
        // spec-566 dec-10 (ac-29) — the branch that separates this from
        // spec-391's reverted block. A gate refusal is not a fault: roll the card
        // back, AND hand the user the override. Rolling back in silence is what
        // "moving a card on the kanban must never error out" was really objecting
        // to, and it is what this branch exists to not do.
        if (err instanceof ApiError && err.code === DONE_GATE_BLOCKED) {
          setGateBlocked({ docId, message: err.message, target: column });
          return;
        }
        console.error('Failed to update status', err);
        return;
      }
    }
    if (target) await place(current, target, current.boardKey);
  };

  /**
   * Re-run the refused move once an override has been recorded. Kept here rather
   * than in the dialog so the optimistic update and its rollback stay in one
   * place — two owners of the same card state is how a board starts lying.
   * spec-455: this completes the PHASE move only; the card keeps its place.
   */
  const completeAfterOverride = async () => {
    const pending = gateBlocked;
    if (!pending) return;
    setGateBlocked(null);
    const previous = docs;
    setDocs((prev) =>
      prev.map((d) => (d.id === pending.docId ? { ...d, status: pending.target } : d)),
    );
    try {
      await updateDocStatus(pending.docId, pending.target);
    } catch (err) {
      console.error('Failed to update status after override', err);
      setDocs(previous);
    }
  };

  return {
    draggingId,
    dragOverColumn,
    setDragOverColumn,
    hoverSlot,
    handleDragStart,
    handleDragEnd,
    handleDragOver,
    handleDrop,
    gateBlocked,
    clearGateBlocked: () => setGateBlocked(null),
    completeAfterOverride,
  };
}
