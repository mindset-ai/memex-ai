// spec-590 t-15 — the Milestones page (Design & UX § Milestones page; S13).
//
// One list in priority order, numbered from 1, re-ranked by drag or by each row's ⋯
// menu (ac-7, ac-45); "+ New milestone" opens the dialog (ac-2), and a created milestone
// opens its own page, where its need and ACs are written. The list is ONE request,
// refreshed over the existing change stream — never polled, never fetched per row
// (ac-28). If the server says Milestones is off (the switch flipped while the page was
// open, or the route gate could not read it), the page is the switched-off page (std-34).
//
// Not here: stage filters (spec-592) and the Archived tab (spec-599), which sit beside
// these tabs later.
//
// App.tsx routes `milestones` here behind MilestonesRouteGate (t-14).
//
// t-28 (Will's visual review, 2026-10-22): left-aligned with a max width, as the Specs and
// Drift pages are, and "+ New milestone" at the default size, as "+ New Spec" is.
//
// spec-591 t-13 (dec-10; Design & UX § Milestones page: the Done tab; ac-25): two tabs,
// Priorities and "Done · n". Priorities is spec-590's ranked list above, unchanged (the
// server leaves Done milestones out of it). Done is DoneList, newest first, no drag; n is
// the server's doneCount, from the Done listing's one request (useDoneMilestones, which
// follows the Priorities list's membership rather than a second stream subscription).
// The tabs are the ARIA tablist pattern, as the milestone guide's are: arrow keys move
// along them (wrapping), Home and End jump to the ends, selection follows focus, and only
// the selected tab is in the Tab order. The choice is in the URL (`?tab=done`, replacing
// the history entry), so a link or a reload opens on it; nothing is stored. Both panels
// stay mounted and the other is `hidden`, so switching back keeps the Priorities list's
// state and each tab's aria-controls names a panel that exists.

import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/ui/Button';
import { MilestonesSwitchedOff } from '../components/milestones/MilestonesSwitchedOff';
import { NewMilestoneDialog } from '../components/milestones/NewMilestoneDialog';
import { DoneList } from '../components/milestones/list/DoneList';
import { MilestoneList } from '../components/milestones/list/MilestoneList';
import {
  membershipKey,
  useDoneMilestones,
  type DoneMilestones,
  type DoneMilestonesState,
} from '../components/milestones/list/useDoneMilestones';
import { useMilestoneList } from '../components/milestones/list/useMilestoneList';
import { useMilestoneRanking } from '../components/milestones/list/useMilestoneRanking';
import { useMemexAccess } from '../hooks/useMemexAccess';
import { tenantPath } from '../utils/tenantUrl';

type MilestonesTab = 'priorities' | 'done';

const TABS: readonly MilestonesTab[] = ['priorities', 'done'];
const tabId = (tab: MilestonesTab) => `milestones-tab-${tab}`;
const panelId = (tab: MilestonesTab) => `milestones-panel-${tab}`;

/** "Done · n" once the Done listing has answered; "Done" until then. */
function doneTabLabel(done: DoneMilestonesState): string {
  return done.status === 'ready' ? `Done · ${done.doneCount}` : 'Done';
}

/** The tab in the URL (`?tab=done`); anything else is Priorities. */
function useMilestonesTab(): [MilestonesTab, (tab: MilestonesTab) => void] {
  const [params, setParams] = useSearchParams();
  const tab: MilestonesTab = params.get('tab') === 'done' ? 'done' : 'priorities';
  const select = (next: MilestonesTab) =>
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        if (next === 'done') out.set('tab', 'done');
        else out.delete('tab');
        return out;
      },
      { replace: true },
    );
  return [tab, select];
}

function MilestonesTabs({
  tab,
  labels,
  onSelect,
}: {
  tab: MilestonesTab;
  labels: Record<MilestonesTab, string>;
  onSelect: (tab: MilestonesTab) => void;
}) {
  const refs = useRef<Partial<Record<MilestonesTab, HTMLButtonElement | null>>>({});
  // Arrow keys move along the tabs (wrapping), Home and End jump to the ends; the newly
  // selected tab takes focus (the tablist pattern, as MilestoneGuideDialog has it).
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = TABS.indexOf(tab);
    const moves: Record<string, number> = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: TABS.length - 1 };
    if (!(e.key in moves)) return;
    e.preventDefault();
    const to = TABS[(moves[e.key] + TABS.length) % TABS.length];
    onSelect(to);
    refs.current[to]?.focus();
  };
  return (
    <div
      role="tablist"
      aria-label="Milestones"
      onKeyDown={onKey}
      data-testid="milestones-tabs"
      className="flex gap-1 overflow-x-auto border-b border-edge-subtle"
    >
      {TABS.map((t) => {
        const selected = t === tab;
        return (
          <button
            key={t}
            ref={(el) => {
              refs.current[t] = el;
            }}
            type="button"
            role="tab"
            id={tabId(t)}
            aria-selected={selected}
            aria-controls={panelId(t)}
            tabIndex={selected ? 0 : -1}
            onClick={() => onSelect(t)}
            data-testid={`milestones-tab-${t}`}
            className={`-mb-px flex-none border-b-2 px-3.5 py-2 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-accent ${
              selected ? 'border-accent text-heading' : 'border-transparent text-secondary hover:text-primary'
            }`}
          >
            {labels[t]}
          </button>
        );
      })}
    </div>
  );
}

/** The Done tab's body: the list, or why it isn't there yet. */
function DonePanel({ done }: { done: DoneMilestones }) {
  const { state, reload } = done;
  if (state.status === 'ready') return <DoneList items={state.items} />;
  if (state.status === 'error') {
    return (
      <div role="alert" className="space-y-2 text-sm text-status-danger-text">
        <p>{state.message}</p>
        <Button type="button" variant="secondary" size="sm" onClick={reload}>
          Try again
        </Button>
      </div>
    );
  }
  return <p className="text-sm text-muted">Loading milestones…</p>;
}

export function Milestones() {
  const { canWrite } = useMemexAccess();
  const navigate = useNavigate();
  const { state, reload, replaceItems, hold } = useMilestoneList();
  const items = useMemo(() => (state.status === 'ready' ? state.items : []), [state]);
  const ranking = useMilestoneRanking({ items, replaceItems, reload, hold });
  const [creating, setCreating] = useState(false);
  const boundTagIds = useMemo(() => new Set(items.map((m) => m.tag.id)), [items]);
  const [tab, selectTab] = useMilestonesTab();
  // The Done listing waits for the first Priorities answer, then follows its membership.
  const doneFollowKey =
    state.status === 'ready' ? membershipKey(state.items) : state.status === 'loading' ? null : state.status;
  const done = useDoneMilestones(doneFollowKey);

  if (state.status === 'off' || done.state.status === 'off') return <MilestonesSwitchedOff />;

  const newButton = canWrite ? (
    <Button type="button" onClick={() => setCreating(true)} data-testid="new-milestone-button">
      + New milestone
    </Button>
  ) : null;

  return (
    <div className="max-w-6xl px-6 py-6 space-y-4" data-testid="milestones-page">
      <PageHeader title="Milestones" actions={items.length > 0 ? newButton : null} />

      {/* Announces each move to screen readers; always mounted so the first move is heard. */}
      <div role="status" aria-live="polite" className="sr-only" data-testid="milestones-announcer">
        {ranking.announcement}
      </div>

      <MilestonesTabs
        tab={tab}
        labels={{ priorities: 'Priorities', done: doneTabLabel(done.state) }}
        onSelect={selectTab}
      />

      <div
        role="tabpanel"
        id={panelId('priorities')}
        aria-labelledby={tabId('priorities')}
        hidden={tab !== 'priorities'}
        className="space-y-4"
      >
        {ranking.error && (
          <p role="alert" data-testid="milestones-rerank-error" className="text-sm text-status-danger-text">
            {ranking.error}
          </p>
        )}
        {ranking.note && (
          <div
            data-testid="milestones-rerank-note"
            className="flex items-center justify-between gap-3 rounded-md border border-edge-subtle bg-overlay px-3 py-2 text-sm text-secondary"
          >
            <span>{ranking.note}</span>
            <button type="button" onClick={ranking.dismissNote} className="text-xs text-muted hover:text-primary">
              Dismiss
            </button>
          </div>
        )}

        {state.status === 'loading' && <p className="text-sm text-muted">Loading milestones…</p>}
        {state.status === 'error' && (
          <div role="alert" className="space-y-2 text-sm text-status-danger-text">
            <p>{state.message}</p>
            <Button type="button" variant="secondary" size="sm" onClick={reload}>
              Try again
            </Button>
          </div>
        )}
        {state.status === 'ready' && items.length === 0 && (
          <div
            data-testid="milestones-empty"
            className="rounded-lg border border-dashed border-edge-subtle px-6 py-10 text-center space-y-3"
          >
            <h2 className="text-base font-semibold text-heading">No milestones yet</h2>
            <p className="text-sm text-secondary">
              A milestone gathers the Specs that deliver one outcome, with an owner, a target date and its own
              acceptance, in one ranked list.
            </p>
            {newButton}
          </div>
        )}
        {state.status === 'ready' && items.length > 0 && (
          <MilestoneList items={items} canWrite={canWrite} onMove={(item, target) => void ranking.move(item, target)} />
        )}
      </div>

      <div role="tabpanel" id={panelId('done')} aria-labelledby={tabId('done')} hidden={tab !== 'done'}>
        <DonePanel done={done} />
      </div>

      {creating && (
        <NewMilestoneDialog
          boundTagIds={boundTagIds}
          onClose={() => setCreating(false)}
          onCreated={(created) => {
            setCreating(false);
            navigate(tenantPath(`/milestones/${created.handle}`));
          }}
        />
      )}
    </div>
  );
}
