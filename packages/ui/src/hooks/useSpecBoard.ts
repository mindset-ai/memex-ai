import { useEffect, useRef, useState, type DragEvent, type Dispatch, type SetStateAction } from 'react';
import { DONE_GATE_BLOCKED, placeSpecs, updateDocStatus, type PlacementTarget } from '../api/client';
import { ApiError } from '../api/errors';
import { type DocSummary } from '../api/types';
import { useTelemetry } from './useTelemetry';
import { type SpecKanbanStatus } from '../components/spec-board/types';
import { columnOf, dropTarget, provisionalKey } from '../components/spec-board/boardOrder';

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
  // Refetch the board from the server. After a failed placement the client's
  // captured key may no longer be the server's (another drag, or a compaction
  // that re-keyed the whole Memex), so the board reloads instead of guessing.
  // Resolves true when the refetch landed, false when it failed — it must not
  // surface its own error: a failed drag never takes the board down.
  reload: () => Promise<boolean>;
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
 * VISIBLE cards as rendered (`cards`). A drop with no slot is a drop on a column
 * with no cards to place against.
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

/** spec-455 (WCAG 2.2 SC 2.5.7): the non-drag reorder verbs on a card's menu. */
export type MoveVerb = 'to top' | 'up' | 'down';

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
  /** The pointer left `column` (the column decides what "left" means). */
  handleDragLeave: (column: SpecKanbanStatus) => void;
  handleDrop: (e: DragEvent<HTMLElement>, column: SpecKanbanStatus, slot?: DropSlot | null) => Promise<void>;
  /** spec-455: place a card from its menu — the non-drag path to the same order. */
  moveCard: (doc: DocSummary, target: PlacementTarget, verb: MoveVerb) => Promise<void>;
  /** Screen-reader announcement of the last menu move (a polite live region). */
  announcement: string;
  /** A visible notice when a placement failed and the card went back. */
  notice: string | null;
  /** spec-566 ac-29: set when a drop hit the done-gate. The page renders the
   *  override affordance from it; null the rest of the time. */
  gateBlocked: GateBlockedDrop | null;
  /** Dismiss the override affordance without overriding. */
  clearGateBlocked: () => void;
  /** Complete the refused move after an override has been recorded. */
  completeAfterOverride: () => Promise<void>;
}

const anchorKind = (t: PlacementTarget) => ('top' in t ? 'top' : 'after' in t ? 'after' : 'before');
const NOTICE_MS = 5000;

/** The card as it was: what a rollback restores, and nothing else. */
type CardPlace = Pick<DocSummary, 'id' | 'status' | 'boardKey' | 'statusChangedAt'>;
const placeOf = (d: DocSummary): CardPlace => ({
  id: d.id,
  status: d.status,
  boardKey: d.boardKey,
  statusChangedAt: d.statusChangedAt,
});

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
 *    column with no cards. The card menu's Move items take the same path;
 *  - the read-only guard, and the Done-column auto-expand-on-drop.
 *
 * Replies can arrive out of order (a retried request can land after a later
 * move's), so every move takes a per-card sequence number and a reply is applied
 * only while its move is still that card's latest. A rollback restores only the
 * moved card's own fields, never a whole-board snapshot.
 */
export function useSpecBoard({
  docs,
  setDocs,
  canWrite,
  setDoneExpanded,
  reload,
}: UseSpecBoardArgs): SpecBoardDnd {
  const { track } = useTelemetry(true);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverColumn, setDragOverColumn] = useState<SpecKanbanStatus | null>(null);
  const [hoverSlot, setHoverSlot] = useState<HoverSlot | null>(null);
  const [gateBlocked, setGateBlocked] = useState<GateBlockedDrop | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const moveSeq = useRef(new Map<string, number>());

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(t);
  }, [notice]);

  /** Start a move of `docId`; the returned check says whether it is still the latest. */
  const beginMove = (docId: string) => {
    const n = (moveSeq.current.get(docId) ?? 0) + 1;
    moveSeq.current.set(docId, n);
    return () => moveSeq.current.get(docId) === n;
  };

  /** Patch one card in place; the rest of the board is untouched. */
  const patchCard = (docId: string, patch: Partial<DocSummary>) =>
    setDocs((prev) => prev.map((d) => (d.id === docId ? { ...d, ...patch } : d)));

  /** Put one card back exactly where it was (phase, key, completion date). */
  const restoreCard = ({ id, ...was }: CardPlace) => patchCard(id, was);

  /** The optimistic fields for a card moving into `column`. */
  const movedInto = (doc: DocSummary, column: SpecKanbanStatus): Partial<DocSummary> =>
    columnOf(doc.status) === column
      ? {}
      : { status: column, ...(column === 'done' ? { statusChangedAt: new Date().toISOString() } : {}) };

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

  const handleDragLeave = (column: SpecKanbanStatus) => {
    setDragOverColumn((c) => (c === column ? null : c));
    setHoverSlot((s) => (s?.column === column ? null : s));
  };

  /**
   * Place one card at `target` (its provisional key is already applied). On
   * success the server's key replaces the provisional one. On failure the board
   * is refetched rather than the captured key restored: that key may be stale (a
   * concurrent drag, or a compaction that re-keyed the Memex), and the refetch
   * keeps a phase move that already succeeded. Only if the refetch fails too does
   * the captured key come back — the best the client knows. Either reply is
   * dropped if a later move of the same card has started since.
   */
  const place = async (doc: DocSummary, target: PlacementTarget, isLatest: () => boolean): Promise<boolean> => {
    try {
      const { placed } = await placeSpecs([doc.handle], target);
      const mine = placed.find((p) => p.handle === doc.handle);
      if (mine && isLatest()) patchCard(doc.id, { boardKey: mine.boardKey });
      return true;
    } catch (err) {
      console.error('Failed to place spec', err);
      if (isLatest()) {
        setNotice(`Couldn't move ${doc.handle}. It's back where it was.`);
        const refreshed = await reload();
        if (!refreshed && isLatest()) patchCard(doc.id, { boardKey: doc.boardKey });
      }
      return false;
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
    // a slot there means nothing; no slot means a column with nothing to place
    // against.
    const target = slot && column !== 'done' ? dropTarget(slot.cards, docId, slot.index) : null;
    // Compared as the page buckets it, so a legacy `review` card dropped in the
    // Specify column it is shown in is a reorder, not a phase move.
    const crossColumn = columnOf(current.status) !== column;
    if (!crossColumn && !target) return;

    if (crossColumn) {
      // The drag interaction (intent). The OUTCOME is document.status_changed
      // (back-end); this captures whether drag-to-move is used vs the detail view.
      track('board.phase_drag', { from: current.status, to: column });
    }
    if (target) track('board.reorder_drag', { phase: column, crossColumn, anchor: anchorKind(target), via: 'drag' });

    // Promote the drag-time auto-expand to a sticky open state once a card
    // actually lands in Done, so the user can see what they just dropped.
    if (column === 'done') setDoneExpanded(true);

    const isLatest = beginMove(docId);
    const was = placeOf(current);
    const key = target ? provisionalKey(docs, docId, target) : null;
    patchCard(docId, { ...movedInto(current, column), ...(key ? { boardKey: key } : {}) });

    if (crossColumn) {
      try {
        await updateDocStatus(docId, column);
      } catch (err) {
        // A refused phase move places nothing: the card goes back, phase and key.
        if (isLatest()) restoreCard(was);
        // spec-566 dec-10 (ac-29) — the branch that separates this from
        // spec-391's reverted block. A gate refusal is not a fault: roll the card
        // back, AND hand the user the override. Rolling back in silence is what
        // "moving a card on the kanban must never error out" was really objecting
        // to, and it is what this branch exists to not do.
        if (err instanceof ApiError && err.code === DONE_GATE_BLOCKED) {
          if (isLatest()) setGateBlocked({ docId, message: err.message, target: column });
          return;
        }
        console.error('Failed to update status', err);
        return;
      }
      // A later move of this card has taken over; its own reply decides.
      if (!isLatest()) return;
    }
    if (target) await place(current, target, isLatest);
  };

  const moveCard = async (doc: DocSummary, target: PlacementTarget, verb: MoveVerb) => {
    if (!canWrite) return;
    const phase = columnOf(doc.status);
    if (!phase || phase === 'done') return;
    track('board.reorder_drag', { phase, crossColumn: false, anchor: anchorKind(target), via: 'menu' });
    const isLatest = beginMove(doc.id);
    const key = provisionalKey(docs, doc.id, target);
    if (key) patchCard(doc.id, { boardKey: key });
    const ok = await place(doc, target, isLatest);
    if (ok && isLatest()) setAnnouncement(`${doc.handle} moved ${verb}`);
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
    const current = docs.find((d) => d.id === pending.docId);
    if (!current) return;
    const isLatest = beginMove(pending.docId);
    const was = placeOf(current);
    patchCard(pending.docId, movedInto(current, pending.target));
    try {
      await updateDocStatus(pending.docId, pending.target);
    } catch (err) {
      console.error('Failed to update status after override', err);
      if (isLatest()) restoreCard(was);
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
    handleDragLeave,
    handleDrop,
    moveCard,
    announcement,
    notice,
    gateBlocked,
    clearGateBlocked: () => setGateBlocked(null),
    completeAfterOverride,
  };
}
