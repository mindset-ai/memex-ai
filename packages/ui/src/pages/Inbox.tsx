// spec-648 dec-1 — the Inbox: open drift and open issues on one page, as two tabs.
//
//   /:ns/:mx/inbox?tab=drift|issues&scope=me|everyone
//
// It replaces the separate Drift and Build Issues pages (their old addresses redirect
// here, keeping their query strings — App.tsx). Each tab is the page that used to stand
// alone (DriftInbox / IssuesList), gated by its own Memex feature as before. Both open
// on the viewer's own items (inboxScope.ts) with an Everyone toggle in the header.
//
// The agent: each tab has its own in-app agent (drift / issues, std-38's per-mode
// scope), docked in the shared rail and CLOSED until the header's Ask button opens it
// (ac-1). Switching tab swaps the agent mode with the tab.

import { useCallback } from 'react';
import { Navigate, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { PageHeader } from '../components/PageHeader';
import { ChatPanel } from '../components/ChatPanel';
import { ResizableChatRail } from '../components/chat/ResizableChatRail';
import { AskButton } from '../components/chat/AskButton';
import { OpeningDriftController } from '../components/chat/OpeningDriftController';
import { OpeningIssuesController } from '../components/chat/OpeningIssuesController';
import { FeatureRouteGate } from '../components/features/FeatureRouteGate';
import { useMemexFeatures } from '../components/features/MemexFeatures';
import type { MemexFeatureSlug } from '@memex/shared';
import { DriftInbox } from './DriftInbox';
import { IssuesList } from './IssuesList';
import { Spinner } from '../components/Spinner';
import { useInboxCounts } from '../hooks/useInboxCount';
import { driftScopeOf, inboxScopeOf, type InboxScope } from './inboxScope';

type InboxTab = 'drift' | 'issues';

const TABS: { id: InboxTab; label: string }[] = [
  { id: 'drift', label: 'Drift' },
  { id: 'issues', label: 'Issues' },
];

// Query params that belong to one tab only, dropped when the other tab is chosen so a
// drift deep-link's `?doc=` cannot linger on the Issues tab (and vice versa).
const TAB_PARAMS: Record<InboxTab, readonly string[]> = {
  drift: ['doc', 'drift', 'kind'],
  issues: ['phases', 'types'],
};

/**
 * spec-648 dec-1 (ac-5): the old Drift and Issues addresses — bookmarks, emails, the
 * per-Standard drift badge and the Trails drift links — open the matching Inbox tab,
 * carrying their query string (`?doc=`, `?drift=`, `?scope=`, `?phases=`…) through.
 */
export function InboxRedirect({ tab }: { tab: InboxTab }) {
  const { namespace, memex } = useParams<{ namespace: string; memex: string }>();
  const location = useLocation();
  if (!namespace || !memex) return null; // params always present under /:ns/:mx
  const params = new URLSearchParams(location.search);
  params.set('tab', tab);
  return <Navigate to={`/${namespace}/${memex}/inbox?${params.toString()}${location.hash}`} replace />;
}

/**
 * The tab the URL names; with none, Drift — unless Drift is switched off for this
 * Memex and Issues is on, so the sidebar's Inbox item (shown while EITHER is on) never
 * lands on a switched-off tab.
 */
function tabOf(params: URLSearchParams, shows: (slug: MemexFeatureSlug) => boolean): InboxTab {
  const named = params.get('tab');
  if (named === 'issues' || named === 'drift') return named;
  return !shows('drift') && shows('issues') ? 'issues' : 'drift';
}

export function Inbox() {
  const [params, setParams] = useSearchParams();
  const { shows } = useMemexFeatures();
  const tab = tabOf(params, shows);
  // spec-669 dec-8: the Drift tab's default view depends on whether the viewer has
  // anything of their own, and both its views show their counts.
  const { counts, settled } = useInboxCounts();
  const driftScope = driftScopeOf(params, settled ? (counts?.drift ?? 0) : null);
  const scope: InboxScope | null = tab === 'drift' ? driftScope : inboxScopeOf(params);
  const viewCounts =
    tab === 'drift' && counts ? { me: counts.drift, everyone: counts.driftOpen } : undefined;

  const chooseTab = useCallback(
    (next: InboxTab) => {
      setParams(
        (prev) => {
          const out = new URLSearchParams(prev);
          out.set('tab', next);
          for (const key of TAB_PARAMS[next === 'drift' ? 'issues' : 'drift']) out.delete(key);
          return out;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  const chooseScope = useCallback(
    (next: InboxScope) => {
      // Always explicit: a drift deep-link defaults to Everyone, so "me" must be
      // written down to stick.
      setParams(
        (prev) => {
          const out = new URLSearchParams(prev);
          out.set('scope', next);
          return out;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  return (
    <div className="flex h-full min-h-0" data-testid="inbox-page">
      {/* Leaving a tab unmounts its controller (leaving its agent mode) before the next
          one enters its own. */}
      {tab === 'drift' && <OpeningDriftController />}
      {tab === 'issues' && <OpeningIssuesController />}
      <ResizableChatRail
        agent={tab}
        storageKey="inbox-chat-width"
        testId="inbox-assistant-panel"
        handleTestId="inbox-chat-resize"
      >
        <ChatPanel />
      </ResizableChatRail>
      <div className="flex-1 min-w-0 h-full flex flex-col px-6 py-6">
        <PageHeader
          title="Inbox"
          info={tab === 'drift' ? 'inbox-drift' : 'inbox-issues'}
          actions={
            <>
              {scope && <ScopeToggle value={scope} onChange={chooseScope} counts={viewCounts} />}
              <AskButton agent={tab} />
            </>
          }
        />
        <div role="tablist" aria-label="Inbox" className="flex gap-1 border-b border-edge mb-4 flex-none">
          {TABS.map((t) => {
            const active = t.id === tab;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => chooseTab(t.id)}
                data-testid={`inbox-tab-${t.id}`}
                className={`relative px-3 py-2 text-sm font-medium transition-colors ${
                  active ? 'text-primary' : 'text-muted hover:text-secondary'
                }`}
              >
                {t.label}
                {active && <span className="absolute bottom-0 left-0 right-0 h-0.5 bg-primary rounded-full" />}
              </button>
            );
          })}
        </div>
        <div role="tabpanel" className="flex-1 min-h-0 flex flex-col">
          {scope === null ? (
            <div className="flex justify-center items-center min-h-[50vh]">
              <Spinner />
            </div>
          ) : tab === 'drift' ? (
            <FeatureRouteGate slug="drift">
              <DriftInbox
                scope={scope}
                openCount={counts?.driftOpen ?? null}
                onShowEveryone={() => chooseScope('everyone')}
              />
            </FeatureRouteGate>
          ) : (
            <FeatureRouteGate slug="issues">
              <IssuesList scope={scope} onShowEveryone={() => chooseScope('everyone')} />
            </FeatureRouteGate>
          )}
        </div>
      </div>
    </div>
  );
}

const SCOPES: { value: InboxScope; label: string }[] = [
  { value: 'me', label: 'Assigned to me' },
  { value: 'everyone', label: 'Everyone' },
];

function ScopeToggle({
  value,
  onChange,
  counts,
}: {
  value: InboxScope;
  onChange: (next: InboxScope) => void;
  /** spec-669 dec-8: each view's count, on the Drift tab. */
  counts?: Record<InboxScope, number>;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Whose items"
      className="flex rounded-sm border border-edge overflow-hidden"
      data-testid="inbox-scope"
    >
      {SCOPES.map((s) => (
        <button
          key={s.value}
          type="button"
          role="radio"
          aria-checked={value === s.value}
          onClick={() => value !== s.value && onChange(s.value)}
          data-testid={`inbox-scope-${s.value}`}
          className={`text-xs px-3 py-1.5 transition-colors ${
            value === s.value ? 'bg-card-hover text-heading' : 'text-secondary hover:bg-card-hover'
          }`}
        >
          {s.label}
          {counts && (
            <span className="ml-1.5 text-muted" data-testid={`inbox-scope-${s.value}-count`}>
              {counts[s.value]}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}
