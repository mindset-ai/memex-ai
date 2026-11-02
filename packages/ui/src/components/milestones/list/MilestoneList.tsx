// spec-590 t-15 — the ranked list of milestones, re-ranked by drag or by each row's ⋯
// menu (ac-7, ac-45). One labelled <ol>, in the server's priority order, numbered from 1.
//
// Drag: native HTML drag-and-drop, as the Specs board does it (spec-455). A drop over a
// row lands in the gap above or below it, split at the row's midpoint; the gap becomes a
// rank target by the board's own rule (rankMoves.dragRankTarget), and a drop where the
// row already sits writes nothing. Pointer-only and hidden from assistive technology —
// the ⋯ menu is the keyboard path, and it makes the same write.
//
// FOCUS (ac-45): a menu move re-inserts the moved <li>, and a real browser then drops
// focus to <body>. So the list remembers which row's menu made the move and, each time
// the rows re-render (the optimistic order, a rollback, the server's order), puts focus
// back on that row's ⋯ button — but only while focus is lost or already there. It stops
// following as soon as the person focuses or presses anything else.
//
// No overflow container: the ⋯ menu opens in place (for tab order), and a scroll box
// would clip it on the last rows. Narrow screens get a two-line row instead.
//
// t-28 (Will's visual review, 2026-10-22): each milestone is its own card under the one
// column header, with a small gap between cards; the drop line sits in that gap.
//
// The list knows nothing about the server: it hands `onMove` a row and a rank target.
//
// spec-592 t-9 (Design & UX § Pausing a milestone; ac-3): each writer's ⋯ menu ("Actions
// for <title>": it holds more than moves now) also offers Pause milestone, or Unpause while
// paused whatever its stage, after the move items. The dialog is held here, not on the page:
// it fetches the milestone's detail for its Spec offer (RowPauseDialog). After the act the
// list is read again (`onChanged`), so the row is fresh even if the bus's milestone/paused
// echo is lost; the echo refreshes every other open view (std-8).
//
// spec-599 t-4 (dec-4; ac-1): the same menu ends with Archive, at every stage, which opens the
// Archive dialog with the row's own counts (its Specs, and how many are not Done). After the
// act the list is read again (`onChanged`) and `onArchived` runs once the dialog has gone, so
// the page can move focus off the row that is leaving.

import { useEffect, useLayoutEffect, useRef, useState, type DragEvent } from 'react';
import type { MilestoneListItem, MilestonePauseMode, MilestoneRankTarget } from '../../../api/milestones';
import { offersPause, offersUnpause } from '../page/pause/pauseOffer';
import { RowPauseDialog } from '../page/pause/RowPauseDialog';
import { useMilestoneArchiveDialog } from '../archive/useMilestoneArchiveDialog';
import { HEADER_GRID, MilestoneRow, type MilestoneRowDrag } from './MilestoneRow';
import { RowMoveMenu, type RowMenuAction } from './RowMoveMenu';
import { dragRankTarget, menuRankTarget } from './rankMoves';

export interface MilestoneListProps {
  items: readonly MilestoneListItem[];
  /** False for a read-only visitor: no drag handles, no ⋯ menus. */
  canWrite: boolean;
  onMove: (item: MilestoneListItem, target: MilestoneRankTarget) => void;
  /** Read the list again after a row's pause or unpause (spec-592 t-9), or its archive (spec-599). */
  onChanged?: () => void;
  /** spec-599: a row was archived (after the dialog closed); its handle. */
  onArchived?: (handle: string) => void;
}

/** Gap `i` is above row `i`, gap `i + 1` below it. A drag with no pointer position reads as the lower half. */
function gapOf(e: DragEvent<HTMLElement>, i: number): number {
  const rect = e.currentTarget.getBoundingClientRect();
  return typeof e.clientY === 'number' && e.clientY < rect.top + rect.height / 2 ? i : i + 1;
}

/** spec-599 dec-4: the Archive dialog's words come from the row's own counts. */
function archiveSubject(item: MilestoneListItem) {
  return {
    handle: item.handle,
    title: item.title,
    stage: item.stage,
    tag: item.tag,
    specCount: item.specCounts.total,
    specsNotDone: item.specCounts.total - item.specCounts.done,
  };
}

export function MilestoneList({ items, canWrite, onMove, onChanged, onArchived }: MilestoneListProps) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [hoverGap, setHoverGap] = useState<number | null>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const followHandle = useRef<string | null>(null);
  const [pausing, setPausing] = useState<{ mode: MilestonePauseMode; item: MilestoneListItem } | null>(null);
  const archive = useMilestoneArchiveDialog(
    () => onChanged?.(),
    ({ request }) => onArchived?.(request.milestone.handle),
  );

  useLayoutEffect(() => {
    const handle = followHandle.current;
    if (!handle) return;
    const button = Array.from(listRef.current?.querySelectorAll<HTMLElement>('li[data-handle]') ?? [])
      .find((li) => li.dataset.handle === handle)
      ?.querySelector<HTMLElement>('[aria-haspopup="menu"]');
    const active = document.activeElement;
    if (button && (!active || active === document.body || active === button)) button.focus();
  }, [items]);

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

  const endDrag = () => {
    setDraggingId(null);
    setHoverGap(null);
  };

  /** Commit a drop of the dragged row into `gap`, if that moves it. */
  const dropInto = (e: DragEvent<HTMLElement>, gap: number | null) => {
    const draggedId = e.dataTransfer.getData('text/plain') || draggingId;
    endDrag();
    const dragged = items.find((m) => m.id === draggedId);
    const target = dragged && gap !== null ? dragRankTarget(items, dragged.id, gap) : null;
    if (dragged && target) onMove(dragged, target);
  };

  // The gaps between cards belong to no row, so the list itself takes a drop there,
  // into the gap the line was last drawn in (t-28 review H1). A drop ON a row is the
  // row's own; the list handles only what lands on it directly.
  const listDragOver = (e: DragEvent<HTMLOListElement>) => {
    if (draggingId === null || e.target !== e.currentTarget) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  };
  const listDrop = (e: DragEvent<HTMLOListElement>) => {
    if (draggingId === null || e.target !== e.currentTarget) return;
    e.preventDefault();
    dropInto(e, hoverGap);
  };

  // The line shows only where a drop would actually move the row.
  const lineAt =
    draggingId !== null && hoverGap !== null && dragRankTarget(items, draggingId, hoverGap) !== null ? hoverGap : null;

  const dragFor = (item: MilestoneListItem, i: number): MilestoneRowDrag => ({
    dragging: draggingId === item.id,
    dropEdge: lineAt === i ? 'top' : lineAt === items.length && i === items.length - 1 ? 'bottom' : null,
    onDragStart: (e) => {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', item.id);
      setDraggingId(item.id);
    },
    onDragEnd: endDrag,
    onDragOver: (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const gap = gapOf(e, i);
      if (gap !== hoverGap) setHoverGap(gap);
    },
    onDrop: (e) => {
      e.preventDefault();
      dropInto(e, gapOf(e, i));
    },
  });

  const pauseActionsFor = (item: MilestoneListItem): RowMenuAction[] => {
    // Unpause whenever paused (dec-5 §3: never refused); Pause only where the server allows it.
    if (offersUnpause(item)) return [{ id: 'unpause', text: 'Unpause', onPick: () => setPausing({ mode: 'unpause', item }) }];
    if (offersPause(item)) return [{ id: 'pause', text: 'Pause milestone', onPick: () => setPausing({ mode: 'pause', item }) }];
    return [];
  };

  const actionsFor = (item: MilestoneListItem): RowMenuAction[] => [
    ...pauseActionsFor(item),
    { id: 'archive', text: 'Archive', onPick: () => archive.open({ mode: 'archive', milestone: archiveSubject(item) }) },
  ];

  const menuFor = (item: MilestoneListItem, i: number) => (
    <RowMoveMenu
      label={`Actions for ${item.title}`}
      canMoveUp={i > 0}
      canMoveDown={i < items.length - 1}
      actions={actionsFor(item)}
      onMove={(verb) => {
        const target = menuRankTarget(items, i, verb);
        if (!target) return;
        followHandle.current = item.handle;
        onMove(item, target);
      }}
    />
  );

  return (
    <div>
      <div
        aria-hidden="true"
        data-testid="milestones-list-header"
        className={`${HEADER_GRID} px-3 pb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted`}
      >
        <span />
        <span className="text-right">#</span>
        <span>Milestone</span>
        <span>Stage</span>
        <span>Specs</span>
        <span>Target</span>
        <span>Status</span>
        <span />
      </div>
      <ol
        ref={listRef}
        aria-label="Milestones in priority order"
        data-testid="milestones-list"
        className="space-y-1.5"
        onDragOver={listDragOver}
        onDrop={listDrop}
        onDragLeave={(e) => {
          // dragleave also fires crossing between rows; only leaving the list clears the line.
          const to = e.relatedTarget;
          if (!(to instanceof Node) || !e.currentTarget.contains(to)) setHoverGap(null);
        }}
      >
        {items.map((item, i) => (
          <MilestoneRow
            key={item.id}
            item={item}
            drag={canWrite ? dragFor(item, i) : null}
            menu={canWrite ? menuFor(item, i) : null}
          />
        ))}
      </ol>
      {pausing && (
        <RowPauseDialog
          mode={pausing.mode}
          milestone={{ handle: pausing.item.handle, title: pausing.item.title }}
          onClose={() => setPausing(null)}
          onDone={() => {
            setPausing(null);
            onChanged?.();
          }}
        />
      )}
      {archive.dialog}
    </div>
  );
}
