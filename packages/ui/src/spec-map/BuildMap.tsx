// spec-578 t-5 — the build lens: the Spec's decisions, ACs, tasks and issues as four
// columns joined by every recorded link (dec-2, ac-14, ac-15).
//
// Reading aids, each tied to a criterion:
//   ac-4   colour = state, always with a symbol and a label beside it; ac-44 (t-14):
//          the validated prototype's node — kind by glyph shape, state by the map
//          palette (dec-15, read from what ships), handle in the mono face.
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
import { ItemContent } from './ItemContent';
import { MapGlyph, STATE_NAME } from './MapGlyph';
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

/** The prototype's line under each column head (ac-52). */
const COLUMN_LINE: Record<ItemKind, string> = {
  decision: 'how it will be built',
  ac: 'what proves it',
  task: 'the work',
  issue: 'what came up',
};

/** One column figure: the panel's percentage (ac-27), drawn as the prototype's meter. */
interface Meter {
  key: string;
  pct: number;
  /** The whole figure in words — the meter's accessible name and tooltip. */
  said: string;
}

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
  // Arriving at an item scrolls the map under a pointer that has not moved; the browser
  // then fires mouseenter on whatever node slid beneath it. Hover counts again only once
  // the pointer really moves (t-14), so the arrival's highlight is not stolen.
  const [hoverArmed, setHoverArmed] = useState(!focusId);
  useEffect(() => {
    if (hoverArmed) return;
    const onMove = (e: MouseEvent) => {
      if (e.movementX || e.movementY) setHoverArmed(true);
    };
    document.addEventListener('mousemove', onMove);
    return () => document.removeEventListener('mousemove', onMove);
  }, [hoverArmed]);
  const onActive = useCallback((id: string | null) => setActiveId(id), []);
  const onHover = useCallback(
    (id: string | null) => {
      if (hoverArmed || id === null) setActiveId(id);
    },
    [hoverArmed],
  );
  const [selectedId, setSelectedId] = useState<string | null>(focusId);
  const left = useLeftColumnDetail();
  const wide = useAtLeastLg();
  // spec-588 dec-2: with the column collapsed, a selection expands it on Detail from
  // `lg`; below `lg` the detail stays under the map and no column opens over it.
  const showDetail = () => {
    if (left.open || wide) left.showTab('detail');
  };
  useEffect(() => {
    if (!focusId) return;
    setSelectedId(focusId);
    setHoverArmed(false);
    showDetail();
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
  // The prototype's focus: the hovered item, else the selected one — a selection keeps
  // its neighbourhood lit after the pointer leaves, and an item opened from another
  // lens arrives lit (t-14).
  const focused = activeId ?? selectedId;
  const lit = focused ? neighbours(focused) : null;

  const meters = useMemo(() => {
    const a = acProgress(model.acs);
    const t = taskProgress(model.tasks);
    const i = issueProgress(model.issues);
    const d = decisionProgress(model.decisions);
    const iOpen = i.total - i.resolved;
    return {
      decision: [{ key: 'resolved', pct: d.pctResolved, said: `${d.resolved} of ${d.open + d.resolved} decisions resolved` }],
      ac: [
        { key: 'covered', pct: a.pctCovered, said: `${a.covered.length} of ${a.total} active ACs have tests · ${a.total - a.covered.length} uncovered` },
        { key: 'verified', pct: a.pctVerified, said: `${a.verified.length + a.accepted.length} of ${a.accountable} covered ACs pass` },
      ],
      task: [{ key: 'complete', pct: t.pctComplete, said: `${t.complete} of ${t.total} tasks complete` }],
      issue: [{ key: 'resolved', pct: i.pctResolved, said: `${i.resolved} of ${i.total} issues resolved — ${iOpen} open` }],
    } as Record<ItemKind, Meter[]>;
  }, [model]);

  // ac-44: a decision with no AC on record carries the prototype's '?'.
  const noAc = useMemo(() => {
    const withAc = new Set(model.links.filter((l) => l.kind === 'decision-ac').map((l) => l.from));
    return new Set(model.decisions.filter((d) => !withAc.has(d.id)).map((d) => d.id));
  }, [model.links, model.decisions]);

  // Memoised so hovering (which re-renders BuildMap) does not hand MapCanvas a new
  // `columns` and make it re-measure every card (PR #755 review L2).
  const canvasColumns = useMemo(
    () =>
      layout.columns.map((c) => ({
        kind: c.kind,
        items: unfolded.has(c.kind) ? [...c.items, ...c.folded] : c.items,
        folded: c.folded.length,
        total: c.items.length + c.folded.length,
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
  // tab, so the map keeps its width. spec-588 dec-2: a collapsed column expands on it
  // from lg; without a column (desktop) or below lg the detail stays inline.
  const select = (id: string | null) => {
    setSelectedId(id);
    if (id) showDetail();
  };
  // As in the prototype, Escape clears the selection (and with it the dim); so does a
  // second click on the selected node.
  useEffect(() => {
    if (!selectedId) return;
    const onKey = (e: KeyboardEvent) => {
      // Not while typing: Escape in the assistant's composer, or any field, is the
      // field's own (#766 review L1).
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
      if (e.key === 'Escape' && !e.defaultPrevented && !typing) setSelectedId(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [selectedId]);
  const detail = selected ? (
    // Keyed by item (#768 review M1): moving to another item remounts its content, so
    // no state — an unfolded test history, an optimistic pick, a plan read — carries over.
    <ItemDetail
      key={selected.id}
      item={selected}
      linked={[...neighbours(selected.id)].map((id) => itemById.get(id)!).filter(Boolean)}
      comments={(model.commentsByItemId.get(selected.id) ?? []).filter((c) => !c.resolvedAt)}
      docId={model.doc.id}
      inColumn={!!left.host}
      content={
        <ItemContent
          target={actionTarget(model, selected)}
          acs={model.acs}
          gateOverrides={model.doc.gateOverrides}
          reopens={model.doc.reopens}
          canEdit={canEdit}
          onOpenItem={select}
          onChanged={onChanged}
          handleOf={(id) => itemById.get(id)?.handle}
        />
      }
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
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <MapLegend />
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
              activeId={focused}
              lit={lit}
              selectedId={selectedId}
              onActive={onActive}
              onHover={onHover}
              onSelect={(id) => select(id === selectedId ? null : id)}
              onToggleFold={(kind) =>
                setUnfolded((prev) => {
                  const next = new Set(prev);
                  if (next.has(kind)) next.delete(kind);
                  else next.add(kind);
                  return next;
                })
              }
              noAc={noAc}
            />
          )}
        </div>
        {left.host
          ? createPortal(detail ?? <p className="text-sm text-muted">Select an item on the map to see it here.</p>, left.host)
          : // spec-588 ac-4: where the shell has a column, a collapsed one shows no detail
            // beside the map from lg (the selection stays lit on the map; selecting
            // reopens the column). Below lg, or with no column (desktop), it is inline.
            left.available && wide
            ? null
            : detail}
      </div>
    </div>
  );
}

interface CanvasProps {
  columns: { kind: ItemKind; items: MapItem[]; folded: number; total: number; open: boolean }[];
  meters: Record<ItemKind, Meter[]>;
  links: SpecLink[];
  activeId: string | null;
  lit: Set<string> | null;
  selectedId: string | null;
  onActive: (id: string | null) => void;
  /** The pointer's hover — gated after an arrival until the pointer moves. */
  onHover: (id: string | null) => void;
  onSelect: (id: string) => void;
  onToggleFold: (kind: ItemKind) => void;
  /** Decisions with no AC on record (the '?'). */
  noAc: Set<string>;
}

function MapCanvas({ columns, meters, links, activeId, lit, selectedId, onActive, onHover, onSelect, onToggleFold, noAc }: CanvasProps) {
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
          // ac-46: an item's own links go hot; every other link dims (the prototype's
          // neighbourhood highlight). Dependencies and supersessions keep their dash.
          const touches = activeId !== null && (l.from === activeId || l.to === activeId);
          const cls = [
            'map-edge',
            l.kind === 'task-dependency' ? 'map-edge-dep' : l.kind === 'ac-supersession' ? 'map-edge-sup' : '',
            touches ? 'map-edge-hot' : activeId !== null ? 'map-edge-dim' : '',
          ].join(' ');
          return <path key={`${l.kind}-${l.from}-${l.to}-${i}`} data-link-kind={l.kind} d={path(l)} className={cls} />;
        })}
      </svg>
      {columns.map((c) => (
        <section key={c.kind} aria-labelledby={`col-${c.kind}`} className="relative min-w-0">
          <header className="mb-3">
            <h3 id={`col-${c.kind}`} className="map-colhead font-game">
              {COLUMN_TITLE[c.kind]} · {c.total}
            </h3>
            <p className="map-colsub">{COLUMN_LINE[c.kind]}</p>
            <div data-testid={`meter-${c.kind}`} className="map-meters">
              {meters[c.kind].map((m) => (
                <MeterBar key={m.key} meter={m} />
              ))}
            </div>
          </header>
          <ul className="space-y-2">
            {c.items.map((item) => (
              <li key={item.id}>
                <MapNode
                  item={item}
                  linked={lit?.has(item.id) ?? false}
                  dimmed={lit !== null && item.id !== activeId && !lit.has(item.id)}
                  selected={item.id === selectedId}
                  noAc={noAc.has(item.id)}
                  onActive={onActive}
                  onHover={onHover}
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
  noAc,
  onActive,
  onHover,
  onSelect,
}: {
  item: MapItem;
  linked: boolean;
  dimmed: boolean;
  selected: boolean;
  /** A decision with no AC on record: the prototype's '?'. */
  noAc: boolean;
  onActive: (id: string | null) => void;
  onHover: (id: string | null) => void;
  onSelect: (id: string) => void;
}) {
  // ac-44: the prototype's node — glyph (kind by shape, state by colour and symbol),
  // the handle and state text in the mono face, the title on one line.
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
      aria-label={`${item.handle} ${item.title}, ${item.stateLabel}${noAc ? ', no AC on record' : ''}`}
      onMouseEnter={() => onHover(item.id)}
      onMouseLeave={() => onHover(null)}
      onFocus={() => onActive(item.id)}
      onBlur={() => onActive(null)}
      onClick={() => onSelect(item.id)}
      className={`map-node ${dimmed ? 'map-node-dim' : ''}`}
    >
      {item.state === 'blocking' && <span data-pulse className="map-pulse" aria-hidden="true" />}
      <MapGlyph kind={item.kind} state={item.state} />
      <span className={`min-w-0 ${noAc ? 'pr-5' : ''}`}>
        <span data-node-head className="map-node-head block font-mono">
          {item.handle} <span className="map-node-state">· {item.stateLabel}</span>
        </span>
        <span className="map-node-title block">{item.title}</span>
      </span>
      {noAc && (
        <span data-no-ac className="map-node-q" title="No AC on record for this decision" aria-hidden="true">
          ?
        </span>
      )}
    </button>
  );
}

/** ac-46 / ac-44: what the shapes and colours mean, from the same glyph the nodes draw. */
/** ac-52: big percentage and its word, over a bar as wide as the percentage. */
function MeterBar({ meter }: { meter: Meter }) {
  return (
    <div role="img" aria-label={meter.said} title={meter.said} data-meter={meter.key} className="map-meter">
      <span className="map-meter-big font-game" aria-hidden="true">
        {meter.pct}% <small>{meter.key}</small>
      </span>
      <span className="map-meter-bar" aria-hidden="true">
        <i data-meter-fill style={{ width: `${meter.pct}%` }} />
      </span>
    </div>
  );
}

function MapLegend() {
  const kinds: [ItemKind, string][] = [
    ['decision', 'Decision'],
    ['ac', 'AC'],
    ['task', 'Task'],
    ['issue', 'Issue'],
  ];
  const states: ItemState[] = ['settled', 'active', 'blocking', 'pending'];
  return (
    <ul aria-label="Legend" className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-xs text-secondary">
      {kinds.map(([k, label]) => (
        <li key={k} className="inline-flex items-center gap-1.5">
          <MapGlyph kind={k} size={14} />
          {label}
        </li>
      ))}
      {states.map((st) => (
        <li key={st} className="inline-flex items-center gap-1.5">
          <MapGlyph kind="ac" state={st} size={16} />
          {STATE_NAME[st]}
        </li>
      ))}
      <li className="inline-flex items-center gap-1.5">
        <span className="inline-grid h-4 w-4 place-items-center rounded-full border border-border text-[10px] font-semibold">?</span>
        No AC on record
      </li>
    </ul>
  );
}

const LG_QUERY = '(min-width: 1024px)';

/** Whether the viewport is at Tailwind's `lg` breakpoint or wider, kept current as the
 *  window resizes (spec-588 dec-2). No matchMedia (a non-browser host) reads as narrow. */
function useAtLeastLg(): boolean {
  const query = () => (typeof window.matchMedia === 'function' ? window.matchMedia(LG_QUERY) : null);
  const [wide, setWide] = useState(() => query()?.matches ?? false);
  useEffect(() => {
    const mql = query();
    if (!mql) return;
    const onChange = () => setWide(mql.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);
  return wide;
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
  content,
  children,
}: {
  item: MapItem;
  linked: MapItem[];
  comments: Comment[];
  docId: string;
  /** Rendered in the shell's left column (full width there), not beside the map. */
  inColumn: boolean;
  /** What the item IS (t-15): its kind's content, from ItemContent. */
  content?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <aside
      role="region"
      aria-label={item.handle}
      className={`w-full shrink-0 self-start rounded-md border border-border bg-surface p-4 ${inColumn ? '' : 'lg:w-80'}`}
    >
      <p className="font-mono text-xs text-muted">{item.handle}</p>
      {/* An AC's title IS its statement, which its content renders as markdown (t-18). */}
      {item.kind !== 'ac' && <h3 className="mt-1 text-sm font-semibold text-heading">{item.title}</h3>}
      <p className="mt-1 inline-flex items-center gap-1.5 text-xs text-secondary">
        <MapGlyph kind={item.kind} state={item.state} size={16} />
        {item.stateLabel}
      </p>
      {content}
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
      {/* t-14: the prototype's actions box. */}
      <section aria-labelledby={`actions-${item.id}`} className="item-actions-box">
        <h4 id={`actions-${item.id}`} className="font-game">What you can do here</h4>
        {children}
      </section>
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
            <span className="inline-flex items-center gap-1 align-middle text-xs text-secondary">
              <MapGlyph kind={item.kind} state={item.state} size={14} />({item.stateLabel})
            </span>
            {linked.length > 0 && <span className="text-xs text-secondary"> · linked to {linked.join(', ')}</span>}
          </li>
        );
      })}
    </ul>
  );
}
