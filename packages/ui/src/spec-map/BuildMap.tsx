// spec-578 t-5 — the build lens: the Spec's decisions, ACs, tasks and issues as four
// columns joined by every recorded link (dec-2, ac-14, ac-15).
//
// Reading aids, each tied to a criterion:
//   ac-4   colour = state, from the product's status tokens (std-49: read from what
//          ships), always with a label beside it.
//   ac-15  hovering or focusing an item lights exactly the items it links to and dims
//          the rest; dependencies and supersessions are dashed.
//   ac-27  each column header carries its panel's figure, computed by the same module
//          the panels use (progressMeters) — and nowhere else on the map.
//   ac-5   every item is a button (keyboard), the same content exists as a list, and a
//          long column folds what is finished.
// Selecting an item opens it beside the map, with its open comments (read-only, the
// comment trays' renderer) and t-6's actions.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ItemActions, type ActionTarget } from './ItemActions';
import type { SpecLink, SpecViewModel } from './specViewModel';
import { layoutBuildMap, type ItemKind, type ItemState, type MapItem } from './buildMapLayout';
import { acProgress, decisionProgress, issueProgress, taskProgress } from '../components/progressMeters';
import { CommentMarkdown } from '../components/CommentTray';
import type { Comment } from '../api/types';
import { formatDate } from '../utils/format';
import { createPortal } from 'react-dom';
import { useLeftColumnDetail } from '../components/LeftColumn';

const COLUMN_TITLE: Record<ItemKind, string> = {
  decision: 'Decisions',
  ac: 'Acceptance criteria',
  task: 'Tasks',
  issue: 'Issues',
};

const STATE_CLASS: Record<ItemState, string> = {
  settled: 'border-l-status-success-border',
  active: 'border-l-status-warning-border',
  pending: 'border-l-status-neutral-border',
  blocking: 'border-l-status-danger-border',
};
const STATE_TEXT: Record<ItemState, string> = {
  settled: 'text-status-success-text',
  active: 'text-status-warning-text',
  pending: 'text-status-neutral-text',
  blocking: 'text-status-danger-text',
};

const DASHED = new Set<SpecLink['kind']>(['task-dependency', 'ac-supersession']);

export interface BuildMapProps {
  model: SpecViewModel;
  /** Write access AND the editor posture: decision and issue actions (ac-41). */
  canEdit?: boolean;
  /** Write access in either posture: the AC accept toggle, as AcPanel offers it. */
  canWrite?: boolean;
  /** Select this item when the map opens on it (another lens sent the reader here). */
  focusId?: string | null;
  /** Re-read the Spec after an action wrote. */
  onChanged?: () => void;
}

export function BuildMap({ model, canEdit = false, canWrite = false, focusId = null, onChanged = () => undefined }: BuildMapProps) {
  const layout = useMemo(
    () =>
      layoutBuildMap({
        decisions: model.decisions,
        acs: model.acs,
        tasks: model.tasks,
        issues: model.issues,
        links: model.links,
      }),
    [model],
  );
  const [view, setView] = useState<'map' | 'list'>('map');
  // The column a focused item is folded into, if any: focusing it unfolds that column,
  // so the reader sees the node and not only its detail (#757 review L2).
  const foldedKindOf = (id: string | null) =>
    id ? layout.columns.find((c) => c.folded.some((i) => i.id === id))?.kind : undefined;
  const [unfolded, setUnfolded] = useState<Set<ItemKind>>(() => {
    const kind = foldedKindOf(focusId);
    return new Set(kind ? [kind] : []);
  });
  const [activeId, setActiveId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(focusId);
  const left = useLeftColumnDetail();
  useEffect(() => {
    if (!focusId) return;
    setSelectedId(focusId);
    left.showTab('detail');
    // Bring the focused node into view (ac-30: the assistant navigated to it).
    requestAnimationFrame(() =>
      document.querySelector(`[data-testid="map-node"][data-node-id="${focusId}"]`)?.scrollIntoView?.({ block: 'center', behavior: 'smooth' }),
    );
    const kind = foldedKindOf(focusId);
    if (kind) setUnfolded((prev) => (prev.has(kind) ? prev : new Set([...prev, kind])));
    // foldedKindOf reads the layout of this render; re-run only when the focus moves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId]);

  const itemById = useMemo(() => {
    const all = layout.columns.flatMap((c) => [...c.items, ...c.folded]);
    return new Map(all.map((i) => [i.id, i]));
  }, [layout]);
  const neighbours = useCallback(
    (id: string) =>
      new Set(model.links.flatMap((l) => (l.from === id ? [l.to] : l.to === id ? [l.from] : []))),
    [model.links],
  );
  const lit = activeId ? neighbours(activeId) : null;

  const meters = useMemo(() => {
    const a = acProgress(model.acs);
    const t = taskProgress(model.tasks);
    const i = issueProgress(model.issues);
    const d = decisionProgress(model.decisions);
    return {
      decision: `${d.open} open · ${d.resolved} resolved`,
      ac: `${a.pctCovered}% covered · ${a.pctVerified}% verified`,
      task: `${t.pctComplete}% complete`,
      issue: `${i.pctResolved}% resolved`,
    } as Record<ItemKind, string>;
  }, [model]);

  // Memoised so hovering (which re-renders BuildMap) does not hand MapCanvas a new
  // `columns` and make it re-measure every card (PR #755 review L2).
  const canvasColumns = useMemo(
    () =>
      layout.columns.map((c) => ({
        kind: c.kind,
        items: unfolded.has(c.kind) ? [...c.items, ...c.folded] : c.items,
        folded: c.folded.length,
        open: unfolded.has(c.kind),
      })),
    [layout, unfolded],
  );
  const visibleIds = useMemo(
    () => new Set(canvasColumns.flatMap((c) => c.items.map((i) => i.id))),
    [canvasColumns],
  );
  const visibleLinks = useMemo(
    () => model.links.filter((l) => visibleIds.has(l.from) && visibleIds.has(l.to)),
    [model.links, visibleIds],
  );
  const selected = selectedId ? itemById.get(selectedId) : undefined;
  // dec-7 (ac-28): in the shell's open column the detail is the left column's Detail
  // tab, so the map keeps its width; without one (collapsed, desktop) it sits beside
  // the map, from lg (c-10).
  const select = (id: string | null) => {
    setSelectedId(id);
    if (id) left.showTab('detail');
  };
  const detail = selected ? (
    <ItemDetail
      item={selected}
      linked={[...neighbours(selected.id)].map((id) => itemById.get(id)!).filter(Boolean)}
      comments={(model.commentsByItemId.get(selected.id) ?? []).filter((c) => !c.resolvedAt)}
      docId={model.doc.id}
      inColumn={!!left.host}
    >
      <ItemActions
        target={actionTarget(model, selected)}
        canEdit={canEdit}
        canWrite={canWrite}
        phase={model.doc.status}
        onChanged={onChanged}
      />
    </ItemDetail>
  ) : null;

  return (
    <div className="mt-2">
      <div className="mb-3 flex justify-end">
        <button
          type="button"
          onClick={() => setView(view === 'map' ? 'list' : 'map')}
          className="rounded-md border border-border px-2.5 py-1 text-xs text-secondary hover:text-heading"
        >
          {view === 'map' ? 'List view' : 'Map view'}
        </button>
      </div>
      {/* Below md the columns stack and their link curves are hidden (they assume
          side-by-side columns) — the list view carries the links at any width (PR #755
          review L3). The detail sits beside the map only from lg: between md and lg it
          would leave ~80px per column, so it drops under the map there (c-10). */}
      <div className="flex flex-col gap-6 lg:flex-row">
        <div className="min-w-0 flex-1">
          {view === 'list' ? (
            <ItemList items={[...itemById.values()]} neighbours={neighbours} itemById={itemById} />
          ) : (
            <MapCanvas
              columns={canvasColumns}
              meters={meters}
              links={visibleLinks}
              activeId={activeId}
              lit={lit}
              selectedId={selectedId}
              onActive={setActiveId}
              onSelect={select}
              onToggleFold={(kind) =>
                setUnfolded((prev) => {
                  const next = new Set(prev);
                  if (next.has(kind)) next.delete(kind);
                  else next.add(kind);
                  return next;
                })
              }
            />
          )}
        </div>
        {left.host ? createPortal(detail ?? <p className="text-sm text-muted">Select an item on the map to see it here.</p>, left.host) : detail}
      </div>
    </div>
  );
}

interface CanvasProps {
  columns: { kind: ItemKind; items: MapItem[]; folded: number; open: boolean }[];
  meters: Record<ItemKind, string>;
  links: SpecLink[];
  activeId: string | null;
  lit: Set<string> | null;
  selectedId: string | null;
  onActive: (id: string | null) => void;
  onSelect: (id: string) => void;
  onToggleFold: (kind: ItemKind) => void;
}

function MapCanvas({ columns, meters, links, activeId, lit, selectedId, onActive, onSelect, onToggleFold }: CanvasProps) {
  const box = useRef<HTMLDivElement>(null);
  const [anchors, setAnchors] = useState<Map<string, { left: number; right: number; y: number }>>(new Map());

  // Measure where each card sits so the links can be drawn between real positions.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const origin = el.getBoundingClientRect();
      const next = new Map<string, { left: number; right: number; y: number }>();
      el.querySelectorAll<HTMLElement>('[data-node-id]').forEach((n) => {
        const r = n.getBoundingClientRect();
        next.set(n.dataset.nodeId!, {
          left: r.left - origin.left,
          right: r.right - origin.left,
          y: r.top - origin.top + r.height / 2,
        });
      });
      setAnchors(next);
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [columns]);

  const path = (l: SpecLink) => {
    const a = anchors.get(l.from) ?? { left: 0, right: 0, y: 0 };
    const b = anchors.get(l.to) ?? { left: 0, right: 0, y: 0 };
    // Left-to-right between columns; a link inside one column (dependency, supersession)
    // bows out to the right of it.
    const sameColumn = Math.abs(a.left - b.left) < 1;
    if (sameColumn) {
      const x = Math.max(a.right, b.right);
      return `M ${x} ${a.y} C ${x + 28} ${a.y}, ${x + 28} ${b.y}, ${x} ${b.y}`;
    }
    const [from, to] = a.left < b.left ? [a, b] : [b, a];
    const mid = (from.right + to.left) / 2;
    return `M ${from.right} ${from.y} C ${mid} ${from.y}, ${mid} ${to.y}, ${to.left} ${to.y}`;
  };

  return (
    <div ref={box} className="relative grid grid-cols-1 gap-6 md:grid-cols-4 md:gap-10">
      <svg
        className="pointer-events-none absolute inset-0 hidden h-full w-full overflow-visible md:block"
        aria-hidden="true"
      >
        {links.map((l, i) => {
          const touches = activeId !== null && (l.from === activeId || l.to === activeId);
          return (
            <path
              key={`${l.kind}-${l.from}-${l.to}-${i}`}
              data-link-kind={l.kind}
              d={path(l)}
              fill="none"
              stroke="currentColor"
              strokeWidth={touches ? 2 : 1.5}
              strokeDasharray={DASHED.has(l.kind) ? '4 3' : undefined}
              className={activeId === null ? 'text-secondary opacity-70' : touches ? 'text-heading' : 'text-muted opacity-20'}
            />
          );
        })}
      </svg>
      {columns.map((c) => (
        <section key={c.kind} aria-labelledby={`col-${c.kind}`} className="relative min-w-0">
          <header className="mb-3">
            <h3 id={`col-${c.kind}`} className="font-game text-sm text-heading">
              {COLUMN_TITLE[c.kind]}
            </h3>
            <p data-testid={`meter-${c.kind}`} className="font-game text-xs text-secondary">
              {meters[c.kind]}
            </p>
          </header>
          <ul className="space-y-2">
            {c.items.map((item) => (
              <li key={item.id}>
                <MapNode
                  item={item}
                  linked={lit?.has(item.id) ?? false}
                  dimmed={lit !== null && item.id !== activeId && !lit.has(item.id)}
                  selected={item.id === selectedId}
                  onActive={onActive}
                  onSelect={onSelect}
                />
              </li>
            ))}
          </ul>
          {c.folded > 0 && (
            <button
              type="button"
              onClick={() => onToggleFold(c.kind)}
              className="mt-2 text-xs text-secondary underline-offset-2 hover:underline"
            >
              {c.open ? 'Hide finished' : `Show ${c.folded} finished`}
            </button>
          )}
        </section>
      ))}
    </div>
  );
}

function MapNode({
  item,
  linked,
  dimmed,
  selected,
  onActive,
  onSelect,
}: {
  item: MapItem;
  linked: boolean;
  dimmed: boolean;
  selected: boolean;
  onActive: (id: string | null) => void;
  onSelect: (id: string) => void;
}) {
  return (
    <button
      type="button"
      data-testid="map-node"
      data-node-id={item.id}
      data-handle={item.handle}
      data-state={item.state}
      data-linked={linked ? 'true' : undefined}
      data-dimmed={dimmed ? 'true' : undefined}
      aria-pressed={selected}
      onMouseEnter={() => onActive(item.id)}
      onMouseLeave={() => onActive(null)}
      onFocus={() => onActive(item.id)}
      onBlur={() => onActive(null)}
      onClick={() => onSelect(item.id)}
      className={`w-full rounded-md border border-border border-l-4 bg-surface px-2.5 py-2 text-left transition-opacity ${
        STATE_CLASS[item.state]
      } ${dimmed ? 'opacity-30' : ''} ${linked || selected ? 'ring-1 ring-accent' : ''}`}
    >
      <span className="font-mono text-[11px] text-muted">{item.handle}</span>{' '}
      <span className="line-clamp-2 text-sm text-primary">{item.title}</span>
      <span className={`mt-1 block text-[11px] ${STATE_TEXT[item.state]}`}>{item.stateLabel}</span>
    </button>
  );
}

/** The underlying record an action needs, found by the map item's kind and id. */
function actionTarget(model: SpecViewModel, item: MapItem): ActionTarget {
  if (item.kind === 'decision') return { kind: 'decision', decision: model.decisions.find((d) => d.id === item.id)! };
  if (item.kind === 'ac') return { kind: 'ac', row: model.acs.find((a) => a.ac.id === item.id)! };
  if (item.kind === 'task') return { kind: 'task', task: model.tasks.find((t) => t.id === item.id)! };
  return { kind: 'issue', issue: model.issues.find((i) => i.id === item.id)! };
}

function ItemDetail({
  item,
  linked,
  comments,
  docId,
  inColumn,
  children,
}: {
  item: MapItem;
  linked: MapItem[];
  comments: Comment[];
  docId: string;
  /** Rendered in the shell's left column (full width there), not beside the map. */
  inColumn: boolean;
  children?: ReactNode;
}) {
  return (
    <aside
      role="region"
      aria-label={item.handle}
      className={`w-full shrink-0 self-start rounded-md border border-border bg-surface p-4 ${inColumn ? '' : 'lg:w-80'}`}
    >
      <p className="font-mono text-xs text-muted">{item.handle}</p>
      <h3 className="mt-1 text-sm font-semibold text-heading">{item.title}</h3>
      <p className={`mt-1 text-xs ${STATE_TEXT[item.state]}`}>{item.stateLabel}</p>
      {linked.length > 0 && (
        <p className="mt-3 text-xs text-secondary">
          Linked to: {linked.map((l) => l.handle).join(', ')}
        </p>
      )}
      {comments.length > 0 && (
        <div data-testid="item-comments" className="mt-4">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">Comments ({comments.length})</h4>
          <ul className="mt-2 space-y-2">
            {comments.map((c) => (
              <li key={c.id} className="rounded-md border border-edge px-2.5 py-2 text-sm">
                <p className="mb-1 text-[11px] text-muted">
                  {c.authorName} · {formatDate(c.createdAt)}
                </p>
                <CommentMarkdown content={c.content} parentDocId={docId} />
              </li>
            ))}
          </ul>
        </div>
      )}
      <h4 className="mt-4 text-xs font-semibold uppercase tracking-wide text-muted">What you can do here</h4>
      {children}
    </aside>
  );
}

function ItemList({
  items,
  neighbours,
  itemById,
}: {
  items: MapItem[];
  neighbours: (id: string) => Set<string>;
  itemById: Map<string, MapItem>;
}) {
  return (
    <ul aria-label="Spec items" className="space-y-1.5">
      {items.map((item) => {
        const linked = [...neighbours(item.id)].map((id) => itemById.get(id)?.handle).filter(Boolean);
        return (
          <li key={item.id} className="text-sm">
            <span className="font-mono text-xs text-muted">{item.handle}</span> {item.title}{' '}
            <span className={`text-xs ${STATE_TEXT[item.state]}`}>({item.stateLabel})</span>
            {linked.length > 0 && <span className="text-xs text-secondary"> · linked to {linked.join(', ')}</span>}
          </li>
        );
      })}
    </ul>
  );
}
