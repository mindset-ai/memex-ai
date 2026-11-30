import { type DragEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { type DocSummary } from '../../api/types';
import { statusTextClass } from '../../utils/statusStyles';
import { docSeq } from '../../utils/format';
import { SpecMenu, type SpecMenuItem } from '../SpecMenu';
import { tenantPath } from '../../utils/tenantUrl';
import { useTelemetry } from '../../hooks/useTelemetry';
import { Avatar } from '../ui/Avatar';
import { SpecStatus } from './specStatus';
import { DraftPill } from '../DraftPill';
import { ownerLabel, ownerOf } from './specListModel';
import { type SpecKanbanStatus } from './types';
import { dropTarget } from './boardOrder';
import { type DropSlot, type MoveVerb } from '../../hooks/useSpecBoard';
import { type PlacementTarget } from '../../api/docs';

/**
 * spec-455: which slot a drag over card `i` points at. Slot `i` is the gap above
 * the card, `i + 1` the gap below it, split at the card's vertical midpoint.
 * (A drag event with no pointer position reads as the lower half.)
 */
function slotOf(e: DragEvent<HTMLElement>, i: number): number {
  const rect = e.currentTarget.getBoundingClientRect();
  return typeof e.clientY === 'number' && e.clientY < rect.top + rect.height / 2 ? i : i + 1;
}

/** The insertion line drawn in the gap a drop would land in. Decorative. */
function DropIndicator({ edge }: { edge: 'top' | 'bottom' }) {
  return (
    <div
      data-testid="drop-indicator"
      aria-hidden="true"
      className={`pointer-events-none absolute left-0 right-0 z-10 h-0.5 rounded-full bg-accent ${
        edge === 'top' ? 'top-0 -translate-y-1/2' : 'bottom-0 translate-y-1/2'
      }`}
    />
  );
}

export interface KanbanColumnProps {
  id: SpecKanbanStatus;
  label: string;
  // In display order: the column renders exactly this list (spec-455 — the
  // page orders it; the column never re-sorts).
  docs: DocSummary[];
  isOver: boolean;
  draggingId: string | null;
  buildMenuItems: (doc: DocSummary) => SpecMenuItem[];
  // spec-111 t-8: when false (non-member read-only view), every edit/create
  // control in the column is suppressed — no add-card, no per-card menu, no
  // drag-to-change-status.
  canWrite: boolean;
  onDragStart: (e: DragEvent<HTMLElement>, docId: string) => void;
  onDragEnd: () => void;
  // spec-455: `slot` is passed when the pointer is over a card (the gap above or
  // below it), and omitted over the column's empty area.
  onDragOver: (e: DragEvent<HTMLElement>, column: SpecKanbanStatus, slot?: number | null) => void;
  // Fires only when the pointer leaves the column itself, not when it crosses
  // from one card to another inside it.
  onDragLeave: () => void;
  onDrop: (e: DragEvent<HTMLElement>, column: SpecKanbanStatus, slot?: DropSlot | null) => void;
  // spec-455 (WCAG 2.2 SC 2.5.7): the non-drag way to reorder. When set on an
  // orderable column, each card's menu gains Move to top / Move up / Move down.
  onMove?: (doc: DocSummary, target: PlacementTarget, verb: MoveVerb) => void;
  // spec-455: true when a drop can land BETWEEN cards in this column. False for
  // Done (date-ordered) and for a read-only viewer; the column then takes only
  // whole-column drops.
  orderable?: boolean;
  // spec-455: the slot a drag is hovering in THIS column, or null.
  hoverSlot?: number | null;
  className?: string;
  headerExtra?: ReactNode;
  // Renders the "+ Add spec" pinned card at the top of the column when set.
  // Click invokes the same NewSpecModal as the page-header button.
  onAddSpec?: () => void;
}

export function KanbanColumn(props: KanbanColumnProps) {
  const { track } = useTelemetry(true);
  const {
    id,
    label,
    docs,
    isOver,
    draggingId,
    buildMenuItems,
    canWrite,
    onDragStart,
    onDragEnd,
    onDragOver,
    onDragLeave,
    onDrop,
    className = '',
    headerExtra,
    onAddSpec,
    orderable = false,
    hoverSlot = null,
    onMove,
  } = props;
  const slotsLive = orderable && canWrite;
  // The menu's reorder items, from the card's VISIBLE neighbours (the same rule a
  // drag uses), hidden at the edge a card can't go past.
  const moveItems = (i: number): SpecMenuItem[] => {
    if (!slotsLive || !onMove) return [];
    const d = docs[i]!;
    const above = docs[i - 1];
    const below = docs[i + 1];
    const items: SpecMenuItem[] = [];
    if (above) {
      items.push({ label: 'Move to top', onClick: () => onMove(d, { top: true }, 'to top') });
      items.push({ label: 'Move up', onClick: () => onMove(d, { before: above.handle }, 'up') });
    }
    if (below) items.push({ label: 'Move down', onClick: () => onMove(d, { after: below.handle }, 'down') });
    return items;
  };
  const menuItemsFor = (i: number): SpecMenuItem[] => {
    const moves = moveItems(i);
    const rest = buildMenuItems(docs[i]!);
    return moves.length === 0
      ? rest
      : [...moves, ...rest.map((item, k) => (k === 0 ? { ...item, separatorBefore: true } : item))];
  };
  // The line shows only where a drop would actually place: never on either edge
  // of the card being dragged, where it would land where it already is.
  const indicatorAt =
    slotsLive && draggingId !== null && hoverSlot !== null && dropTarget(docs, draggingId, hoverSlot) !== null
      ? hoverSlot
      : null;
  return (
    <div
      data-testid={`kanban-column-${id}`}
      onDragOver={(e) => onDragOver(e, id)}
      onDragLeave={(e) => {
        // dragleave also fires crossing between children; only a pointer that
        // has left the column (or gone nowhere we can see) clears its state.
        const to = e.relatedTarget;
        if (!(to instanceof Node) || !e.currentTarget.contains(to)) onDragLeave();
      }}
      onDrop={(e) => onDrop(e, id)}
      className={`flex flex-col min-h-0 rounded-lg border transition-colors ${className} ${
        isOver ? 'border-edge-strong bg-overlay' : 'border-edge-subtle bg-surface/40'
      }`}
    >
      <div className="flex-none px-3 py-2.5 border-b border-edge-subtle flex items-center justify-between gap-2">
        <h2 className={`text-xs font-medium uppercase tracking-wider ${statusTextClass(id)}`}>
          {label}
        </h2>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted tabular-nums">{docs.length}</span>
          {headerExtra}
        </div>
      </div>
      {/* Cards carry their own vertical padding (py-1) instead of a space-y gap,
          so every pixel between two cards belongs to a card and a drop there
          lands in a slot, not on the column's empty area. */}
      <div className="flex-1 overflow-y-auto px-2 py-1 flex flex-col">
        {canWrite && onAddSpec && (
          <div className="py-1">
          <button
            type="button"
            onClick={onAddSpec}
            className="w-full flex flex-col items-center justify-center gap-1.5 px-3 py-6 rounded-md border-2 border-dashed border-edge-subtle text-secondary hover:text-primary hover:border-edge-strong hover:bg-card-hover/40 transition-colors"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
            </svg>
            <span className="text-sm">Add spec</span>
          </button>
          </div>
        )}
        {docs.map((d, i) => {
          return (
            // spec-521 t-4: `spec-card` gives the e2e journeys a stable handle on one
            // card (the archive journey has to open THIS card's overflow menu), rather
            // than reaching through brittle class selectors.
            <div
              key={d.id}
              data-testid="spec-card"
              className="relative group py-1"
              onDragOver={
                slotsLive
                  ? (e) => {
                      e.stopPropagation();
                      onDragOver(e, id, slotOf(e, i));
                    }
                  : undefined
              }
              onDrop={
                slotsLive
                  ? (e) => {
                      e.stopPropagation();
                      onDrop(e, id, { index: slotOf(e, i), cards: docs });
                    }
                  : undefined
              }
            >
              {indicatorAt === i && <DropIndicator edge="top" />}
              {indicatorAt === docs.length && i === docs.length - 1 && <DropIndicator edge="bottom" />}
              <Link
                to={tenantPath(`/specs/${d.handle}`)}
                draggable={canWrite}
                onClick={() =>
                  track('spec.card_opened', {
                    specSeq: docSeq(d.handle) ?? d.handle,
                    phase: id,
                    assigned: (d.assignees?.length ?? 0) > 0,
                    ...(d.assignees?.[0]?.userId
                      ? { assignedUserId: d.assignees[0].userId }
                      : {}),
                  })
                }
                onDragStart={canWrite ? (e) => onDragStart(e, d.id) : undefined}
                onDragEnd={canWrite ? onDragEnd : undefined}
                className={`block border rounded-md p-3 transition-all bg-panel border-edge-subtle hover:border-edge hover:bg-card-hover ${
                  draggingId === d.id ? 'opacity-40' : ''
                }`}
              >
                {/* spec-647 (ac-4): a card is the title, the owner's avatar and the
                    one status the list row shows (dec-1) — nothing else. pr-6 on the
                    title clears the absolute top-right hover menu. */}
                <h3 className="text-sm font-medium text-heading leading-snug mb-2 pr-6">
                  {docSeq(d.handle) && (
                    <span className="text-muted font-normal mr-1">{docSeq(d.handle)}.</span>
                  )}
                  {d.title}
                  {/* spec-664 (ac-3): a Spec marked as draft says so, quietly, by its title. */}
                  {d.draftAt && (
                    <>
                      {' '}
                      <DraftPill doc={d} testId="spec-card-draft" />
                    </>
                  )}
                </h3>
                <div className="flex items-center justify-between gap-2">
                  {(() => {
                    const owner = ownerOf(d);
                    return owner ? (
                      <span data-testid="spec-card-owner" title={ownerLabel(owner)}>
                        <Avatar person={owner} size="md" />
                      </span>
                    ) : (
                      <span data-testid="spec-unassigned" className="text-xs text-muted/70 italic">
                        Unassigned
                      </span>
                    );
                  })()}
                  <SpecStatus doc={d} />
                </div>
              </Link>
              {canWrite && (
                <div className="absolute top-2.5 right-1.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                  <SpecMenu
                    items={menuItemsFor(i)}
                    size="sm"
                    ariaLabel={`Actions for ${d.title}`}
                  />
                </div>
              )}
            </div>
          );
        })}
        {/* spec-455: the space below the last card is the slot after it, so a
            drop there lands at the bottom of this column. A column with no cards
            has no slot: a drop on it is a phase move only. Pointer-only and
            hidden from assistive tech (the card menu is the non-drag path). */}
        {slotsLive && docs.length > 0 && (
          <div
            data-testid="column-tail"
            aria-hidden="true"
            className="flex-1 min-h-6"
            onDragOver={(e) => {
              e.stopPropagation();
              onDragOver(e, id, docs.length);
            }}
            onDrop={(e) => {
              e.stopPropagation();
              onDrop(e, id, { index: docs.length, cards: docs });
            }}
          />
        )}
        {docs.length === 0 && !onAddSpec && (
          <div className="text-xs text-muted text-center py-6">Drop here</div>
        )}
      </div>
    </div>
  );
}
