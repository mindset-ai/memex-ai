// spec-590 t-17 — Order of work (Design & UX § In progress, S10): the milestone's Specs
// not yet Done, in board order, reorderable by drag or by each row's ⋯ menu (Move to
// top / Move up / Move down), both making the same write — milestone order with the
// milestone's full new list (ac-5, ac-45). Done Specs are date-ordered and ignore the
// board key (spec-455 dec-2), so they are not here.
//
// Drag: native HTML drag-and-drop, as the Specs board and the Milestones page do it. A
// drop over a row lands in the gap above or below it, split at the row's midpoint; a
// drop where the row already sits writes nothing. Pointer-only and hidden from assistive
// technology — the ⋯ menu (t-15's RowMoveMenu) is the keyboard path.
//
// t-31 item 28: each row is t-30's SpecRow, dragged whole (its `drag`), and the list
// itself hears dragover and drop: over a row, the gap is split at that row's midpoint;
// between two cards (the list's own space), it is the gap the pointer is in, worked out
// from the rows' positions, so no part of the list is a dead drop zone. Only a drag that
// started on one of these rows is accepted: anything else dragged over the list (a file,
// a link from elsewhere) is left alone.
//
// FOCUS (ac-45): a menu move re-inserts the moved <li>, and a real browser then drops
// focus to <body>. So the list remembers which row's menu made the move and, each time
// the rows re-render (the optimistic order, a rollback, the server's order), puts focus
// back on that row's ⋯ button — only while focus is lost or already there, and never
// once the person has focused or pressed anything else (the t-15 pattern).
//
// Read-only visitors see the order with no drag and no menu.

import { useEffect, useLayoutEffect, useRef, useState, type DragEvent } from 'react';
import type { MilestoneDetail, MilestoneSpecView } from '../../../../../api/milestones';
import { RowMoveMenu } from '../../../list/RowMoveMenu';
import { SectionHeading } from '../../SectionHeading';
import { dropOrder, menuOrder } from './orderMoves';
import { OrderRow, type OrderRowDrag } from './OrderRow';
import { useOrderOfWork } from './useOrderOfWork';

export interface OrderOfWorkProps {
  milestone: MilestoneDetail;
  canWrite: boolean;
  onChanged: () => void;
  /** Hold live refetches while a move is in flight; returns the release. */
  hold: () => () => void;
}

/** The row under a drag event, by its data-handle (the list hears the events, not the rows). */
function rowOf(e: DragEvent<HTMLElement>): HTMLElement | null {
  return e.target instanceof Element ? e.target.closest<HTMLElement>('li[data-handle]') : null;
}

/** The gap a pointer between cards is in: the count of rows whose middle is above it. */
function gapBetween(list: HTMLOListElement | null, clientY: number): number | null {
  if (!list || typeof clientY !== 'number') return null;
  const items = Array.from(list.querySelectorAll<HTMLElement>(':scope > li[data-handle]'));
  return items.filter((li) => {
    const rect = li.getBoundingClientRect();
    return rect.top + rect.height / 2 < clientY;
  }).length;
}

/**
 * The gap a drag over the row `li` (at index `i`) points at: gap `i` is above it, gap
 * `i + 1` below it. A drag with no pointer position reads as the lower half.
 */
function gapOf(e: DragEvent<HTMLElement>, li: HTMLElement, i: number): number {
  const rect = li.getBoundingClientRect();
  return typeof e.clientY === 'number' && e.clientY < rect.top + rect.height / 2 ? i : i + 1;
}

/** Keeps focus on the ⋯ button of the row a menu move came from, across re-renders. */
function useFollowMovedRow(rows: readonly MilestoneSpecView[]) {
  const listRef = useRef<HTMLOListElement>(null);
  const followHandle = useRef<string | null>(null);

  useLayoutEffect(() => {
    const handle = followHandle.current;
    if (!handle) return;
    const button = Array.from(listRef.current?.querySelectorAll<HTMLElement>('li[data-handle]') ?? [])
      .find((li) => li.dataset.handle === handle)
      ?.querySelector<HTMLElement>('[aria-haspopup="menu"]');
    const active = document.activeElement;
    if (button && (!active || active === document.body || active === button)) button.focus();
  }, [rows]);

  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      const row = e.target instanceof Element ? e.target.closest<HTMLElement>('li[data-handle]') : null;
      if (row?.dataset.handle !== followHandle.current) followHandle.current = null;
    };
    const onPointer = () => {
      followHandle.current = null;
    };
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('mousedown', onPointer);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('mousedown', onPointer);
    };
  }, []);

  return { listRef, follow: (handle: string) => (followHandle.current = handle) };
}

export function OrderOfWork({ milestone, canWrite, onChanged, hold }: OrderOfWorkProps) {
  const { rows, move, error, announcement } = useOrderOfWork(milestone, onChanged, hold);
  const [draggingHandle, setDraggingHandle] = useState<string | null>(null);
  const [hoverGap, setHoverGap] = useState<number | null>(null);
  const { listRef, follow } = useFollowMovedRow(rows);
  const handles = rows.map((r) => r.handle);

  const endDrag = () => {
    setDraggingHandle(null);
    setHoverGap(null);
  };

  // The line shows only where a drop would actually move the row.
  const lineAt =
    draggingHandle !== null && hoverGap !== null && dropOrder(handles, draggingHandle, hoverGap) !== null
      ? hoverGap
      : null;

  const dragFor = (spec: MilestoneSpecView, i: number): OrderRowDrag => ({
    dragging: draggingHandle === spec.handle,
    dropEdge: lineAt === i ? 'top' : lineAt === rows.length && i === rows.length - 1 ? 'bottom' : null,
    onDragStart: (e) => {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', spec.handle);
      setDraggingHandle(spec.handle);
    },
    onDragEnd: endDrag,
  });

  /** The gap a drag over the list points at: by the row under it, else by where it falls between cards. */
  const gapAt = (e: DragEvent<HTMLElement>): number | null => {
    const li = rowOf(e);
    const i = li ? handles.indexOf(li.dataset.handle ?? '') : -1;
    return li && i >= 0 ? gapOf(e, li, i) : gapBetween(listRef.current, e.clientY);
  };

  const listDrag = {
    onDragOver: (e: DragEvent<HTMLOListElement>) => {
      if (draggingHandle === null) return; // not ours: not a drop target
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const gap = gapAt(e);
      if (gap !== hoverGap) setHoverGap(gap);
    },
    onDrop: (e: DragEvent<HTMLOListElement>) => {
      const dragged = draggingHandle;
      if (dragged === null) return;
      e.preventDefault();
      const gap = gapAt(e);
      endDrag();
      const next = gap === null ? null : dropOrder(handles, dragged, gap);
      if (next) void move(dragged, next);
    },
    onDragLeave: (e: DragEvent<HTMLOListElement>) => {
      // dragleave also fires crossing between rows; only leaving the list clears the line.
      const to = e.relatedTarget;
      if (!(to instanceof Node) || !e.currentTarget.contains(to)) setHoverGap(null);
    },
  };

  const menuFor = (spec: MilestoneSpecView, i: number) => (
    <RowMoveMenu
      label={`Re-order ${spec.title}`}
      canMoveUp={i > 0}
      canMoveDown={i < rows.length - 1}
      onMove={(verb) => {
        const next = menuOrder(handles, i, verb);
        if (!next) return;
        follow(spec.handle);
        void move(spec.handle, next);
      }}
    />
  );

  return (
    <section aria-labelledby="milestone-order-heading" className="space-y-3">
      <SectionHeading
        id="milestone-order-heading"
        helper="The same order as every board. Drag to reorder."
        helperTestId="milestone-order-helper"
      >
        Order of work
      </SectionHeading>
      {error && (
        <p
          role="alert"
          data-testid="milestone-order-error"
          className="whitespace-pre-line rounded-md border border-status-danger-border bg-status-danger-bg px-3 py-2 text-sm text-status-danger-text"
        >
          {error}
        </p>
      )}
      {rows.length === 0 ? (
        <p data-testid="milestone-order-empty" className="text-sm text-muted">
          Every Spec in this milestone is Done.
        </p>
      ) : (
        <ol
          ref={listRef}
          aria-labelledby="milestone-order-heading"
          data-testid="milestone-order-of-work"
          className="space-y-2"
          {...(canWrite ? listDrag : {})}
        >
          {rows.map((spec, i) => (
            <OrderRow
              key={spec.id}
              spec={spec}
              drag={canWrite ? dragFor(spec, i) : null}
              menu={canWrite ? menuFor(spec, i) : null}
            />
          ))}
        </ol>
      )}
      <p role="status" aria-live="polite" data-testid="milestone-order-announcer" className="sr-only">
        {announcement}
      </p>
    </section>
  );
}
