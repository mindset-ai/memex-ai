import { type DragEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { type DocSummary } from '../../api/types';
import { statusTextClass } from '../../utils/statusStyles';
import { formatDate, docSeq } from '../../utils/format';
import { CodeGroundedBadge } from '../CodeGroundedBadge';
import { SpecMenu, type SpecMenuItem } from '../SpecMenu';
import { TagChip } from '../TagChip';
import { tenantPath } from '../../utils/tenantUrl';
import { useTelemetry } from '../../hooks/useTelemetry';
import {
  borderClassForHealth,
  SpecHealthChip,
  SpecHealthStrip,
} from '../SpecHealthIndicator';
import { AssigneeAvatars } from './AssigneeAvatars';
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

/** spec-589 (Design & UX "Board card"): the tooltip carries "about 100" characters
 *  of the reason; the full reason lives on the Spec page's banner. */
const PAUSE_TOOLTIP_REASON_CHARS = 100;

// The UI's TS lib predates Intl.Segmenter's typings, so it is typed here (the shape
// @memex/shared's avatar.ts uses).
type GraphemeSegmenter = { segment(s: string): Iterable<{ segment: string }> };
type SegmenterCtor = new (l?: string, o?: { granularity: 'grapheme' }) => GraphemeSegmenter;

/** Cut to at most `max` UTF-16 units plus an ellipsis, only between graphemes, so
 *  an emoji in a reason never renders as a broken fragment. Code points where the
 *  runtime lacks a segmenter. Runs only for a reason longer than `max`. */
function truncateReason(text: string, max: number): string {
  if (text.length <= max) return text;
  const Segmenter = (Intl as { Segmenter?: SegmenterCtor }).Segmenter;
  const parts =
    typeof Segmenter === 'function'
      ? Array.from(new Segmenter(undefined, { granularity: 'grapheme' }).segment(text), (s) => s.segment)
      : Array.from(text);
  let out = '';
  for (const part of parts) {
    if (out.length + part.length > max) break;
    out += part;
  }
  return `${out}…`;
}

/**
 * spec-589 (dec-2, "Which date shows"): "Paused by {name} on {date}: {reason}". The
 * date is the LATEST pause's (pausedLatestAt), so name, date and reason describe one
 * act; pausedAt (the start of the open pause) is only the fallback. A missing name
 * reads "(no name recorded)", matching the agent header line's wording.
 */
function pausedTooltip(d: DocSummary): string {
  const when = d.pausedLatestAt ?? d.pausedAt;
  const on = when ? ` on ${formatDate(when)}` : '';
  const name = d.pausedByName?.trim();
  const who = name ? ` by ${name}${on}` : `${on} (no name recorded)`;
  const reason = d.pauseReason?.replace(/\s+/g, ' ').trim();
  return reason ? `Paused${who}: ${truncateReason(reason, PAUSE_TOOLTIP_REASON_CHARS)}` : `Paused${who}`;
}

/**
 * spec-589 (dec-2): the amber "Paused" marker in the card's tags row. A plain span,
 * never a control — it sits inside the card's <Link>, where a button is invalid — and
 * its only text is "Paused", so a screen reader focusing the card hears the state, not
 * a 280-character reason (c-13). The who/when/why is a desktop hover tooltip only; the
 * full reason is one tap away on the Spec page (c-14). React renders the reason as
 * text, never HTML.
 */
function PausedPill({ doc }: { doc: DocSummary }) {
  return (
    <span
      data-testid="spec-card-paused"
      title={pausedTooltip(doc)}
      className="inline-flex items-center rounded-full border border-status-warning-border bg-status-warning-bg px-2 py-0.5 text-[11px] font-medium leading-none text-status-warning-text"
    >
      Paused
    </span>
  );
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
  docsById: Map<string, DocSummary>;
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
    docsById,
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
          const inListParent = d.parentDocId ? docsById.get(d.parentDocId) : null;
          const parent = inListParent ?? d.parent ?? null;
          // b-66: per-card AC-health treatment. `acHealth` is populated by the
          // server-side aggregator behind `?include=acHealth`; undefined means
          // either the request omitted the include flag, or the Spec has zero
          // active ACs. Both collapse to "no commitments" — no border, no
          // chip, no strip (b-66 Scope AC-4).
          const healthBorder = borderClassForHealth(d.acHealth);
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
                } ${healthBorder}`}
              >
                {/* pr-9 only on the title row — clears the absolute top-right
                    hover menu without indenting the footer (so the grounded
                    name + seal can sit flush to the card's right edge). */}
                <div className="flex items-start gap-2 mb-2 pr-6">
                  <h3 className="flex-1 text-sm font-medium text-heading leading-snug">
                    {docSeq(d.handle) && (
                      <span className="text-muted font-normal mr-1">{docSeq(d.handle)}.</span>
                    )}
                    {d.title}
                  </h3>
                </div>
                {d.parentDocId && (
                  <div
                    className="text-xs text-muted italic mb-1"
                    data-testid="spec-parent"
                  >
                    {parent
                      ? parent.docType === 'spec'
                        ? `Promoted from ${parent.title}`
                        : `Promoted from: ${parent.title} (${parent.docType})`
                      : `Promoted from ${d.parentDocId}`}
                  </div>
                )}
                <div className="flex items-end justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    {/* spec-118 ac-18: assignee(s) lead the card — more prominent
                        than the creator, which drops to a smaller secondary line. */}
                    <AssigneeAvatars assignees={d.assignees} />
                    <div className="text-[11px] text-muted truncate mt-1">
                      {formatDate(d.createdAt)} · {d.creator?.name?.trim() || d.creator?.email?.trim() || 'Unknown'}
                    </div>
                  </div>
                  {/* spec-409 (ac-1): compact code-grounded seal lives on the
                      roomy bottom-right footer (beside the health chip) so it
                      never eats the title line. Renders only for a grounded Spec
                      (null otherwise); stale tint when a decision/AC changed
                      since grounding. */}
                  <div className="flex items-center gap-1.5 flex-none">
                    <SpecHealthChip health={d.acHealth} />
                    {/* spec-409: the seal is always the card's bottom-right corner
                        element (rightmost in this footer group, after the health
                        chip). Grounder name is dropped from the card — it lives in
                        the seal's hover tooltip + the spec page. */}
                    <CodeGroundedBadge
                      groundedInCode={d.groundedInCode ?? false}
                      groundedStale={d.groundedStale ?? false}
                      groundedBy={d.groundedByName ?? null}
                      groundedAt={d.groundedAt ? new Date(d.groundedAt).toLocaleDateString() : null}
                      compact
                    />
                  </div>
                </div>
                {/* spec-136 t-5 (ac-4): the Spec's tags render as read-only chips
                    on the card, straight from the list payload (`d.tags`, which
                    the board requests via `include: ['tags']`).
                    spec-589 (dec-2): a paused Spec's "Paused" pill follows the
                    chips, so the row also renders for a paused Spec with no tags.
                    The card is never dimmed and keeps its place. */}
                {((d.tags && d.tags.length > 0) || d.pausedAt) && (
                  <div className="mt-2 flex flex-wrap gap-1" data-testid="spec-card-tags">
                    {d.tags?.map((tag) => (
                      <TagChip key={tag.id} tag={tag} />
                    ))}
                    {d.pausedAt && <PausedPill doc={d} />}
                  </div>
                )}
                <SpecHealthStrip health={d.acHealth} />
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
