import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { fetchDriftInbox, type DriftInboxItem } from '../api/client';
import type { DriftInboxKind } from '../api/drift';
import { useDocChangeStream, type DocChange } from '../hooks/useDocChangeStream';
import { batchAltersInbox } from '../utils/driftInboxChanges';
import { useChat } from '../components/ChatContext';
import { getCurrentTenant, tenantPath } from '../utils/tenantUrl';
import { timeAgo } from '../utils/timeAgo';
import { Spinner } from '../components/Spinner';
import { PromptButton } from '../components/PromptButton';
import { ProposalDisclosure } from '../components/drift/ProposalDisclosure';
import { useAgentPanel } from '../components/chat/agentPanel';
import type { InboxScope } from './inboxScope';

/**
 * The Inbox's Drift tab (spec-648; reworked by spec-669 dec-8).
 *
 * The web app identifies drift; the coding agent resolves it. So each open item is ONE
 * LINE — its kind, what it concerns, and one plain sentence giving the reason — with the
 * precise detail behind a chevron, closed by default (the row itself toggles it too, and
 * a `?drift=<commentId>` link opens that row). The way to resolve an item is "Copy
 * prompt", a Scaffold Prompt Button (std-23) that hands the item to the coding agent with
 * the choice still the person's; "Copy prompt to work through all" does the same for
 * everything the tab is showing. Nothing here resolves an item itself: the Accept and
 * Reject buttons criterion changes carried (spec-657 dec-3) are gone. "Discuss" stays as
 * a secondary control and focuses the in-app drift agent, as before.
 *
 * Three kinds, named the same everywhere: drift report (the code has moved away from a
 * rule), rule change (a proposed edit to a Standard) and criterion change (a proposed
 * rewrite of a Spec's acceptance criterion). A light filter by kind sits above the list.
 *
 * `?doc=<handle>` narrows the tab to one Standard or one Spec (the per-Standard badges
 * link here), `?kind=` to one kind.
 *
 * Live updates: re-fetches on every doc-change event that can alter a row.
 */

const KINDS: { id: DriftInboxKind; one: string; many: string }[] = [
  { id: 'drift', one: 'drift report', many: 'drift reports' },
  { id: 'rule_change', one: 'rule change', many: 'rule changes' },
  { id: 'criterion_rewrite', one: 'criterion change', many: 'criterion changes' },
];
const KIND_WORD: Record<DriftInboxKind, string> = {
  drift: 'drift report',
  rule_change: 'rule change',
  criterion_rewrite: 'criterion change',
};

/** The server always sends `kind`; older fixtures may not. */
function kindOf(item: DriftInboxItem): DriftInboxKind {
  if (item.kind) return item.kind;
  if (item.commentType === 'drift') return 'drift';
  return item.ac ? 'criterion_rewrite' : 'rule_change';
}

function isKind(raw: string | null): raw is DriftInboxKind {
  return raw === 'drift' || raw === 'rule_change' || raw === 'criterion_rewrite';
}

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function DriftInbox({
  scope,
  openCount,
  onShowEveryone,
}: {
  scope: InboxScope;
  /** Every open item in the Memex, offered on the Assigned-to-me empty state. */
  openCount?: number | null;
  onShowEveryone?: () => void;
}) {
  const [items, setItems] = useState<DriftInboxItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const chat = useChat();
  // Focusing the agent on an item opens its panel: a focus on a closed panel would
  // be invisible (spec-648 — the panel starts closed).
  const { setOpen: setAgentOpen } = useAgentPanel('drift');
  const assignee = scope === 'me' ? ('me' as const) : undefined;
  const docFilter = searchParams.get('doc');

  // `fetchDriftInbox` follows `nextCursor` until no page remains (spec-605). A newer
  // load aborts the previous one, and only the LATEST load may write state.
  const loadSeq = useRef(0);
  const inFlight = useRef<AbortController | null>(null);
  const itemsRef = useRef<DriftInboxItem[]>([]);
  itemsRef.current = items;
  const load = useCallback(() => {
    const seq = ++loadSeq.current;
    const isLatest = () => seq === loadSeq.current;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    fetchDriftInbox({
      ...(docFilter ? { doc: docFilter } : {}),
      ...(assignee ? { assignee } : {}),
      signal: controller.signal,
    })
      .then((next) => {
        if (!isLatest()) return;
        setError(null);
        setItems(next);
      })
      .catch((err) => {
        if (!isLatest() || controller.signal.aborted) return;
        // A failed load must not show the "all clear" state on top of the failure.
        setItems([]);
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (isLatest()) setLoading(false);
      });
  }, [docFilter, assignee]);

  useEffect(() => {
    load();
    return () => inFlight.current?.abort();
  }, [load]);

  // A reload fetches every page, so it runs only for a change that can alter a row
  // here (utils/driftInboxChanges.ts). An unknown batch (null) always reloads.
  const onChange = useCallback(
    (changes: DocChange[] | null) => {
      if (batchAltersInbox(changes, itemsRef.current)) load();
    },
    [load],
  );
  useDocChangeStream(null, onChange);

  // spec-143 i-2: Discuss focuses the drift agent on the item (a context chip) and
  // opens the conversation about it. The item is named by its comment handle, which
  // the agent's drift context maps to the item.
  const handleDiscuss = useCallback(
    (item: DriftInboxItem) => {
      const word = KIND_WORD[kindOf(item)];
      setAgentOpen(true);
      chat.addContextChip({
        type: 'drift_item',
        id: item.commentId,
        label: `${capitalise(word)} ${item.commentHandle} on ${item.doc.handle} — ${item.doc.title}`,
      });
      chat.sendMessage(
        `Help me resolve the ${word} ${item.commentHandle} on ${item.doc.handle} ("${item.doc.title}"). ` +
          `Explain what it is and why it matters, then walk me through the options: update the ${
            item.ac ? 'criterion' : 'Standard'
          }, or create a Spec to change the code.`,
      );
    },
    [chat, setAgentOpen],
  );

  if (loading) {
    return (
      <div className="flex justify-center items-center min-h-[50vh]">
        <Spinner />
      </div>
    );
  }
  return (
    <DriftInboxBody
      scope={scope}
      items={items}
      error={error}
      docFilter={docFilter}
      searchParams={searchParams}
      setSearchParams={setSearchParams}
      onDiscuss={handleDiscuss}
      openCount={openCount ?? null}
      onShowEveryone={onShowEveryone}
    />
  );
}

interface DriftInboxBodyProps {
  scope: InboxScope;
  items: DriftInboxItem[];
  error: string | null;
  docFilter: string | null;
  searchParams: URLSearchParams;
  setSearchParams: (next: URLSearchParams) => void;
  onDiscuss: (item: DriftInboxItem) => void;
  openCount: number | null;
  onShowEveryone?: () => void;
}

function DriftInboxBody({
  scope,
  items,
  error,
  docFilter,
  searchParams,
  setSearchParams,
  onDiscuss,
  openCount,
  onShowEveryone,
}: DriftInboxBodyProps) {
  const rawKind = searchParams.get('kind');
  const kindFilter = isKind(rawKind) ? rawKind : null;
  const counts = useMemo(() => {
    const out: Record<DriftInboxKind, number> = { drift: 0, rule_change: 0, criterion_rewrite: 0 };
    for (const it of items) out[kindOf(it)] += 1;
    return out;
  }, [items]);
  const shown = useMemo(
    () => (kindFilter ? items.filter((it) => kindOf(it) === kindFilter) : items),
    [items, kindFilter],
  );

  // Which rows have their detail open. A `?drift=<commentId>` link opens its row,
  // scrolls it into view and highlights it briefly.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const deepLink = searchParams.get('drift');
  useEffect(() => {
    if (!deepLink) {
      setHighlighted(null);
      return;
    }
    if (!items.some((it) => it.commentId === deepLink)) return;
    setExpanded((prev) => (prev.has(deepLink) ? prev : new Set(prev).add(deepLink)));
    const el = rowRefs.current.get(deepLink);
    if (!el) return;
    const reduce =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // jsdom has no scrollIntoView.
    el.scrollIntoView?.({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
    setHighlighted(deepLink);
    const timer = window.setTimeout(() => setHighlighted(null), 2000);
    return () => window.clearTimeout(timer);
  }, [deepLink, items]);

  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(searchParams);
    if (value === null) next.delete(key);
    else next.set(key, value);
    setSearchParams(next);
  };

  const tenant = getCurrentTenant();
  const allContext = {
    namespace: tenant?.namespace ?? '',
    memex: tenant?.memex ?? '',
    count: shown.length,
    filter: filterWords(docFilter, kindFilter),
    filterArgs: [
      docFilter ? `, doc: '${docFilter}'` : '',
      kindFilter ? `, kind: '${kindFilter}'` : '',
      scope === 'me' ? `, assignee: ['me']` : '',
    ].join(''),
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4 flex-none">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Kind" data-testid="drift-kind-filter">
          <KindChip label="All" count={items.length} active={kindFilter === null} onClick={() => setParam('kind', null)} testId="drift-kind-all" />
          {KINDS.map((k) => (
            <KindChip
              key={k.id}
              label={capitalise(k.many)}
              count={counts[k.id]}
              active={kindFilter === k.id}
              onClick={() => setParam('kind', kindFilter === k.id ? null : k.id)}
              testId={`drift-kind-${k.id}`}
            />
          ))}
          {docFilter && (
            <button
              type="button"
              onClick={() => setParam('doc', null)}
              className="text-xs px-2.5 py-1 rounded-full border border-edge bg-card-hover text-secondary hover:text-primary"
              data-testid="drift-filter-chip"
              title="Showing the items for one Standard or Spec. Click to show all."
            >
              Only <span className="font-mono">{docFilter}</span> · Clear
            </button>
          )}
        </div>
        {shown.length > 0 && (
          <div data-testid="drift-work-through-all">
            <PromptButton buttonId="drift-work-through-all" context={allContext} variant="agent-outline" />
          </div>
        )}
      </div>

      {error && (
        <div className="bg-status-danger-bg border border-status-danger-border rounded-lg p-4 text-status-danger-text mb-4">
          {error}
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto">
        {shown.length === 0 ? (
          error ? null : (
            <div
              className="border border-edge-subtle rounded-lg p-8 text-center bg-surface/40"
              data-testid="drift-empty-state"
            >
              {kindFilter && items.length > 0 ? (
                <p className="text-sm text-secondary">No {KIND_WORD[kindFilter]}s open.</p>
              ) : scope === 'me' ? (
                <>
                  <p className="text-sm text-secondary">Nothing open is assigned to you.</p>
                  {onShowEveryone && !!openCount && (
                    <button
                      type="button"
                      onClick={onShowEveryone}
                      className="mt-2 text-sm text-accent hover:underline"
                      data-testid="drift-show-everyone"
                    >
                      Show everyone's ({openCount})
                    </button>
                  )}
                </>
              ) : (
                <p className="text-sm text-secondary">No open drift.</p>
              )}
            </div>
          )
        ) : (
          <ul className="divide-y divide-edge-subtle border border-edge-subtle rounded-md bg-panel">
            {shown.map((item) => (
              <DriftRow
                key={item.commentId}
                item={item}
                open={expanded.has(item.commentId)}
                highlighted={highlighted === item.commentId}
                onToggle={() => toggle(item.commentId)}
                onDiscuss={() => onDiscuss(item)}
                rowRef={(el) => {
                  if (el) rowRefs.current.set(item.commentId, el);
                  else rowRefs.current.delete(item.commentId);
                }}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** " for std-3 (drift reports only)" — what the work-through-all prompt covers. */
function filterWords(doc: string | null, kind: DriftInboxKind | null): string {
  const parts = [doc ? ` for ${doc}` : '', kind ? ` (${KINDS.find((k) => k.id === kind)!.many} only)` : ''];
  return parts.join('');
}

function KindChip({
  label,
  count,
  active,
  onClick,
  testId,
}: {
  label: string;
  count: number;
  active: boolean;
  onClick: () => void;
  testId: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      data-testid={testId}
      className={`text-xs px-2.5 py-1 rounded-full border transition-colors ${
        active ? 'border-edge bg-card-hover text-heading' : 'border-edge-subtle text-secondary hover:bg-card-hover'
      }`}
    >
      {label} <span className="text-muted">{count}</span>
    </button>
  );
}

function docHrefOf(item: DriftInboxItem): string {
  return tenantPath(
    item.doc.docType === 'standard' ? `/standards/${item.doc.handle}` : `/specs/${item.doc.handle}`,
  );
}

/** The item's canonical ref, as the Memex tools take it [per std-10]. */
function itemRef(item: DriftInboxItem, ns: string, mx: string): string {
  const kind = item.doc.docType === 'standard' ? 'standards' : 'specs';
  return `${ns}/${mx}/${kind}/${item.doc.handle}/comments/${item.commentHandle}`;
}

function DriftRow({
  item,
  open,
  highlighted,
  onToggle,
  onDiscuss,
  rowRef,
}: {
  item: DriftInboxItem;
  open: boolean;
  highlighted: boolean;
  onToggle: () => void;
  onDiscuss: () => void;
  rowRef: (el: HTMLDivElement | null) => void;
}) {
  const kind = kindOf(item);
  const word = KIND_WORD[kind];
  const detailId = `drift-detail-${item.commentId}`;
  const reason = item.reason || item.content.split('\n')[0];
  const tenant = getCurrentTenant();
  const ns = tenant?.namespace ?? '';
  const mx = tenant?.memex ?? '';
  const target = item.ac
    ? `criterion ${item.ac.handle} on ${item.doc.handle} "${item.doc.title}"`
    : `Standard ${item.doc.handle} "${item.doc.title}"${item.section?.title ? `, section "${item.section.title}"` : ''}`;
  const decisionLine = item.decision?.specHandle
    ? `It came from decision ${ns}/${mx}/specs/${item.decision.specHandle}/decisions/${item.decision.handle} ("${item.decision.title}").\n`
    : item.cause
      ? `It was filed under decision ${ns}/${mx}/specs/${item.cause.specHandle}/decisions/${item.cause.decisionHandle}.\n`
      : '';
  const promptContext = {
    namespace: ns,
    memex: mx,
    kind: word,
    ref: itemRef(item, ns, mx),
    target,
    reason,
    decisionLine,
    subject: item.ac ? 'criterion' : 'Standard',
  };
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();

  return (
    <li>
      <div
        ref={rowRef}
        className={`transition-colors ${highlighted ? 'ring-2 ring-inset ring-status-danger-border' : ''}`}
        data-testid="drift-inbox-row"
        data-comment-id={item.commentId}
        data-comment-type={item.commentType}
        data-kind={kind}
        data-expanded={open ? 'true' : 'false'}
        data-highlighted={highlighted ? 'true' : undefined}
      >
        <div
          className="flex items-center gap-3 px-3 py-2.5 cursor-pointer hover:bg-card-hover min-w-0"
          onClick={onToggle}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggle();
            }}
            aria-expanded={open}
            aria-controls={detailId}
            aria-label={open ? `Hide the detail of this ${word}` : `Show the detail of this ${word}`}
            className="flex-none text-muted hover:text-primary"
            data-testid="drift-row-chevron"
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
              className={`transition-transform ${open ? 'rotate-90' : ''}`}
            >
              <polyline points="9 6 15 12 9 18" />
            </svg>
          </button>
          <span
            className={`flex-none whitespace-nowrap px-2 py-0.5 rounded-full border text-xs ${
              kind === 'drift'
                ? 'bg-status-danger-bg text-status-danger-text border-status-danger-border'
                : 'bg-status-info-bg text-status-info-text border-status-info-border'
            }`}
            data-testid="drift-kind"
          >
            {capitalise(word)}
          </span>
          <span className="flex-none flex items-baseline gap-1 text-sm" data-testid="drift-target">
            {item.ac && <span className="font-mono text-secondary">{item.ac.handle} on </span>}
            <Link to={docHrefOf(item)} onClick={stop} className="font-mono text-secondary hover:underline">
              {item.doc.handle}
            </Link>
          </span>
          <span className="flex-1 min-w-0 truncate text-sm text-primary" data-testid="drift-reason" title={reason}>
            {reason}
          </span>
          {item.assignee !== undefined && (
            <span className="hidden lg:inline flex-none text-xs text-muted whitespace-nowrap" data-testid="drift-assignee">
              {item.assignee
                ? `Assigned to ${item.assignee.name ?? item.assignee.email ?? 'a former member'}`
                : 'Unassigned'}
            </span>
          )}
          <div className="flex-none flex items-center gap-2" onClick={stop}>
            <span data-testid="drift-copy-prompt">
              <PromptButton buttonId="drift-item" context={promptContext} variant="agent-outline" />
            </span>
            {!item.awaitingOtherSpec && (
              <button
                type="button"
                onClick={onDiscuss}
                className="whitespace-nowrap text-xs px-2.5 py-1 rounded-full border border-edge-subtle text-muted hover:text-primary hover:border-edge transition-colors"
                data-testid="drift-discuss-button"
                title="Talk this item through with the in-app agent"
              >
                Discuss
              </button>
            )}
          </div>
        </div>
        {open && (
          <div id={detailId} className="px-10 pb-4 text-sm space-y-2" data-testid="drift-row-detail">
            <DriftDetail item={item} />
          </div>
        )}
      </div>
    </li>
  );
}

/** The precise detail behind the chevron. */
function DriftDetail({ item }: { item: DriftInboxItem }) {
  const docHref = docHrefOf(item);
  const decHref = item.decision?.specHandle
    ? tenantPath(`/specs/${item.decision.specHandle}/decisions/${item.decision.handle}`)
    : null;
  const opened = (
    <p className="text-xs text-muted">
      Filed {timeAgo(item.createdAt)} by {item.authorName}
    </p>
  );

  if (item.commentType === 'plan_revision') {
    return (
      <>
        <p className="text-secondary">
          {item.ac ? 'Proposes a new wording for' : 'Proposes a change to'}{' '}
          {item.ac && <span className="font-mono">{item.ac.handle} on </span>}
          <Link to={docHref} className="font-mono hover:underline">
            {item.doc.handle}
          </Link>{' '}
          {item.doc.title}
        </p>
        {item.cause?.crossSpec && (
          <p className="text-xs" data-testid="drift-cross-spec">
            <span className="px-2 py-0.5 rounded-full border border-status-warning-border bg-status-warning-bg text-status-warning-text">
              From another Spec: {item.cause.specHandle}/{item.cause.decisionHandle}
              {item.doc.status === 'done' ? ' (this Spec is closed)' : ''}
            </span>
            {item.awaitingOtherSpec && (
              <span data-testid="drift-awaiting-other-spec" className="ml-2 text-muted">
                Waiting on {item.doc.handle}, whose people decide it
              </span>
            )}
          </p>
        )}
        <ProposalDisclosure proposal={item.proposal ?? null} taggedTests={item.ac?.tests ?? []} initiallyOpen />
        {opened}
      </>
    );
  }

  return (
    <>
      <p className="whitespace-pre-wrap text-secondary" data-testid="drift-observation-body">
        {item.content}
      </p>
      <p className="text-xs text-muted" data-testid="drift-standard">
        Against{' '}
        <Link to={docHref} className="font-mono hover:underline">
          {item.doc.handle}
        </Link>{' '}
        {item.doc.title}
        {item.section?.title ? `, section "${item.section.title}"` : ''}
      </p>
      {item.decision && (
        <p className="text-xs text-muted" data-testid="drift-decision">
          From decision{' '}
          {decHref ? (
            <Link to={decHref} className="font-mono hover:underline" data-testid="drift-decision-link">
              {item.decision.handle}
            </Link>
          ) : (
            <span className="font-mono">{item.decision.handle}</span>
          )}{' '}
          {item.decision.title}
        </p>
      )}
      {opened}
    </>
  );
}
