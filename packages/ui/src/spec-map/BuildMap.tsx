// spec-645 — the Build view: the Spec's tasks, ACs, decisions and issues as four grouped
// lists (ac-3). Supersedes spec-578's four-column map: no connector lines, no legend,
// no map/list toggle.
//
//   * Each group lists what still asks something of the reader first (blocking, in hand,
//     not started) and folds what is settled under "Show N settled" — except the
//     selected item, which stays in view when it settles (an answered decision).
//   * Every item is a button showing its glyph (kind by shape, state by colour and
//     symbol, spec-578 ac-44), handle, state in words and title — state never rests on
//     colour alone.
//   * Selecting an item opens the detail drawer: the shell's left column on its Detail
//     tab where there is one (spec-588 dec-2), else inline under the lists. The drawer
//     shows the item, the items it links to (each one opens), its open comments and
//     its actions.
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ItemActions, type ActionTarget } from './ItemActions';
import type { SpecViewModel } from './specViewModel';
import { groupBuildItems, type ItemKind, type MapItem } from './buildMapLayout';
import { ItemContent } from './ItemContent';
import { MapGlyph } from './MapGlyph';
import { CommentMarkdown, CommentTray } from '../components/CommentTray';
import type { Comment } from '../api/types';
import { formatDate } from '../utils/format';
import { useLeftColumnDetail } from '../components/LeftColumn';
import type { GuidanceBlock } from '@memex/shared';

const GROUP_TITLE: Record<ItemKind, string> = {
  task: 'Tasks',
  ac: 'Acceptance criteria',
  decision: 'Decisions',
  issue: 'Issues',
};

export interface BuildMapProps {
  model: SpecViewModel;
  /** Write access to the Memex: every item action (spec-645 dec-2 — one permission level). */
  canWrite?: boolean;
  /** Select this item when the view opens on it (another view or a deep link sent the reader here). */
  focusId?: string | null;
  /** Re-read the Spec after an action wrote. */
  onChanged?: () => void;
  /** The Spec's handoff context and Org prompt additions (the candidate-review prompt). */
  handoff?: { context: Record<string, unknown>; orgBlocks: readonly GuidanceBlock[] };
}

export function BuildMap({ model, canWrite = false, focusId = null, onChanged = () => undefined, handoff }: BuildMapProps) {
  const groups = useMemo(() => groupBuildItems(model), [model]);
  const itemById = useMemo(
    () => new Map(groups.flatMap((g) => [...g.open, ...g.settled]).map((i) => [i.id, i])),
    [groups],
  );
  const settledKindOf = (id: string | null) => (id ? groups.find((g) => g.settled.some((i) => i.id === id))?.kind : undefined);
  const [unfolded, setUnfolded] = useState<Set<ItemKind>>(() => {
    const kind = settledKindOf(focusId);
    return new Set(kind ? [kind] : []);
  });
  const [selectedId, setSelectedId] = useState<string | null>(focusId);
  const left = useLeftColumnDetail();
  const wide = useAtLeastLg();
  // spec-588 dec-2: with the column collapsed, a selection expands it on Detail from
  // `lg`; below `lg` the detail stays under the lists.
  const showDetail = () => {
    if (left.open || wide) left.showTab('detail');
  };
  const select = (id: string | null) => {
    setSelectedId(id);
    if (!id) return;
    showDetail();
    const kind = settledKindOf(id);
    if (kind) setUnfolded((prev) => (prev.has(kind) ? prev : new Set([...prev, kind])));
  };
  useEffect(() => {
    if (!focusId) return;
    select(focusId);
    requestAnimationFrame(() =>
      document.querySelector(`[data-testid="map-node"][data-node-id="${focusId}"]`)?.scrollIntoView?.({ block: 'center', behavior: 'smooth' }),
    );
    // select reads this render's groups; re-run only when the focus moves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId]);
  // Escape clears the selection — not while typing in a field (#766 review L1).
  useEffect(() => {
    if (!selectedId) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
      if (e.key === 'Escape' && !e.defaultPrevented && !typing) setSelectedId(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [selectedId]);

  const linkedTo = (id: string) =>
    [...new Set(model.links.flatMap((l) => (l.from === id ? [l.to] : l.to === id ? [l.from] : [])))]
      .map((other) => itemById.get(other))
      .filter((i): i is MapItem => !!i);

  const selected = selectedId ? itemById.get(selectedId) : undefined;
  const detail = selected ? (
    // Keyed by item (#768 review M1): moving to another item remounts its content.
    <ItemDetail
      key={selected.id}
      item={selected}
      linked={linkedTo(selected.id)}
      onOpen={select}
      comments={model.commentsByItemId.get(selected.id) ?? []}
      canWrite={canWrite}
      onCommentsChange={onChanged}
      docId={model.doc.id}
      inColumn={!!left.host}
      content={
        <ItemContent
          target={actionTarget(model, selected)}
          acs={model.acs}
          gateOverrides={model.doc.gateOverrides}
          reopens={model.doc.reopens}
          canWrite={canWrite}
          onOpenItem={select}
          onChanged={onChanged}
          handleOf={(id) => itemById.get(id)?.handle}
        />
      }
    >
      <ItemActions target={actionTarget(model, selected)} canWrite={canWrite} phase={model.doc.status} onChanged={onChanged} handoff={handoff} />
    </ItemDetail>
  ) : null;

  return (
    <div className="mt-2 flex flex-col gap-6 lg:flex-row">
      <div data-testid="build-groups" className="grid min-w-0 flex-1 grid-cols-1 gap-6 md:grid-cols-2">
        {groups.map((g) => {
          const open = unfolded.has(g.kind);
          const titleId = `group-${g.kind}`;
          return (
            <section key={g.kind} data-group={g.kind} aria-labelledby={titleId} className="min-w-0">
              <h3 id={titleId} className="map-colhead font-game">
                {GROUP_TITLE[g.kind]} · {g.open.length + g.settled.length}
              </h3>
              {g.open.length + g.settled.length === 0 ? (
                <p className="mt-2 text-sm text-muted">None yet.</p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {[...g.open, ...(open ? g.settled : g.settled.filter((i) => i.id === selectedId))].map((item) => (
                    <li key={item.id}>
                      <BuildItem item={item} selected={item.id === selectedId} onSelect={() => select(item.id === selectedId ? null : item.id)} />
                    </li>
                  ))}
                </ul>
              )}
              {g.settled.length > 0 && (
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() =>
                    setUnfolded((prev) => {
                      const next = new Set(prev);
                      if (next.has(g.kind)) next.delete(g.kind);
                      else next.add(g.kind);
                      return next;
                    })
                  }
                  className="mt-2 text-xs text-secondary underline-offset-2 hover:underline"
                >
                  {open ? 'Hide settled' : `Show ${g.settled.length} settled`}
                </button>
              )}
            </section>
          );
        })}
      </div>
      {left.host
        ? createPortal(detail ?? <p className="text-sm text-muted">Select an item to see it here.</p>, left.host)
        : // spec-588 ac-4: a collapsed column shows no detail beside the lists from lg
          // (selecting reopens it). Below lg, or with no column (desktop), it is inline.
          left.available && wide
          ? null
          : detail}
    </div>
  );
}

function BuildItem({ item, selected, onSelect }: { item: MapItem; selected: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      data-testid="map-node"
      data-node-id={item.id}
      data-handle={item.handle}
      data-state={item.state}
      aria-pressed={selected}
      aria-label={`${item.handle} ${item.title}, ${item.stateLabel}`}
      onClick={onSelect}
      className="map-node"
    >
      {item.state === 'blocking' && <span data-pulse className="map-pulse" aria-hidden="true" />}
      <MapGlyph kind={item.kind} state={item.state} />
      <span className="min-w-0">
        <span data-node-head className="map-node-head block font-mono">
          {item.handle} <span className="map-node-state">· {item.stateLabel}</span>
        </span>
        <span className="map-node-title block">{item.title}</span>
      </span>
    </button>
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

/** The underlying record an action needs, found by the item's kind and id. */
function actionTarget(model: SpecViewModel, item: MapItem): ActionTarget {
  if (item.kind === 'decision') return { kind: 'decision', decision: model.decisions.find((d) => d.id === item.id)! };
  if (item.kind === 'ac') return { kind: 'ac', row: model.acs.find((a) => a.ac.id === item.id)! };
  if (item.kind === 'task') return { kind: 'task', task: model.tasks.find((t) => t.id === item.id)! };
  return { kind: 'issue', issue: model.issues.find((i) => i.id === item.id)! };
}

function ItemDetail({
  item,
  linked,
  onOpen,
  comments,
  canWrite,
  onCommentsChange,
  docId,
  inColumn,
  content,
  children,
}: {
  item: MapItem;
  linked: MapItem[];
  onOpen: (id: string) => void;
  /** Every comment on the item, resolved ones included (the tray folds those). */
  comments: Comment[];
  canWrite: boolean;
  onCommentsChange: () => void;
  docId: string;
  /** Rendered in the shell's left column (full width there), not beside the lists. */
  inColumn: boolean;
  content?: ReactNode;
  children?: ReactNode;
}) {
  const open = comments.filter((c) => !c.resolvedAt);
  return (
    <aside
      role="region"
      aria-label={item.handle}
      data-testid="item-detail"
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
        <div data-testid="item-links" className="mt-3">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">Linked to</h4>
          <ul className="mt-1.5 flex flex-wrap gap-1.5">
            {linked.map((l) => (
              <li key={l.id}>
                <button
                  type="button"
                  onClick={() => onOpen(l.id)}
                  aria-label={`Open ${l.handle} ${l.title}`}
                  title={l.title}
                  className="verify-chip inline-flex items-center gap-1"
                >
                  <MapGlyph kind={l.kind} state={l.state} size={14} />
                  <span className="font-mono">{l.handle}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {/* Decisions and tasks are discussed here — anyone with write access comments,
          with @-mentions (spec-320), as on a section. Other items' comments (an AC's
          rewrite proposal) are read here and decided where they belong. */}
      {item.kind === 'decision' || item.kind === 'task' ? (
        <div data-testid="item-comments" className="mt-4">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">Comments</h4>
          <CommentTray
            targetType={item.kind}
            targetId={item.id}
            comments={comments}
            onCommentsChange={onCommentsChange}
            canWrite={canWrite}
            muteAgentChatter={item.kind === 'task'}
          />
        </div>
      ) : (
        open.length > 0 && (
          <div data-testid="item-comments" className="mt-4">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">Comments ({open.length})</h4>
            <ul className="mt-2 space-y-2">
              {open.map((c) => (
                <li key={c.id} className="rounded-md border border-edge px-2.5 py-2 text-sm">
                  <p className="mb-1 text-[11px] text-muted">
                    {c.authorName} · {formatDate(c.createdAt)}
                  </p>
                  <CommentMarkdown content={c.content} parentDocId={docId} />
                </li>
              ))}
            </ul>
          </div>
        )
      )}
      <section aria-labelledby={`actions-${item.id}`} className="item-actions-box">
        <h4 id={`actions-${item.id}`} className="font-game">What you can do here</h4>
        {children}
      </section>
    </aside>
  );
}
