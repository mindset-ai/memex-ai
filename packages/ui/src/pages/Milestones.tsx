// spec-590 t-15 — the Milestones page (Design & UX § Milestones page; S13).
//
// One list in priority order, numbered from 1, re-ranked by drag or by each row's ⋯
// menu (ac-7, ac-45); "+ New milestone" opens the dialog (ac-2), and a created milestone
// opens its own page, where its need and ACs are written. The list is ONE request,
// refreshed over the existing change stream — never polled, never fetched per row
// (ac-28). If the server says Milestones is off (the switch flipped while the page was
// open, or the route gate could not read it), the page is the switched-off page (std-34).
//
// App.tsx routes `milestones` here behind MilestonesRouteGate (t-14).
//
// t-28 (Will's visual review, 2026-10-22): left-aligned with a max width, as the Specs and
// Drift pages are, and "+ New milestone" at the default size, as "+ New Spec" is.
//
// spec-591 t-13 (dec-10; Design & UX § Milestones page: the Done tab; ac-25): two tabs,
// Priorities and "Done · n". Priorities is spec-590's ranked list above, unchanged (the
// server leaves Done milestones out of it). Done is DoneList, newest first, no drag; n is
// the server's doneCount, carried on the Priorities reply (useMilestoneList), so the page
// still loads with ONE request; the Done listing is fetched only once Done is opened
// (useDoneMilestones), and kept live over the change stream while it is open.
// The tabs are the ARIA tablist pattern, as the milestone guide's are: arrow keys move
// along them (wrapping), Home and End jump to the ends, selection follows focus, and only
// the selected tab is in the Tab order. The choice is in the URL (`?tab=done`, replacing
// the history entry), so a link or a reload opens on it; nothing is stored. Both panels
// stay mounted and the other is `hidden`, so switching back keeps the Priorities list's
// state and each tab's aria-controls names a panel that exists.
//
// spec-592 t-8 (Design & UX § Stage filters; ac-2, ac-24): the Priorities tab filters by
// stage with StageFilterChips, over the list already loaded (`?stage=`, beside `?tab=`).
// The re-rank still reads the WHOLE list (its optimistic order is placed over every row);
// only MilestoneList is handed the visible rows, so a move ranks against the visible
// neighbour.
//
// spec-592 t-10 (Design & UX § The re-rank follow-up; ac-4, ac-25): the note after a
// re-rank is RerankNote, which adds the Prompt Button that asks a coding agent to reorder
// the boards to match. It shows only after a move that changed the order, as before.
//
// spec-599 t-4 (dec-4; ac-9, ac-1, ac-4): a third tab, "Archived · n", with no intro text:
// ArchivedList, fetched only once the tab is open (useArchivedMilestones), `?tab=archived`.
// Its n is the Priorities reply's archivedCount, counted in the same statement as doneCount,
// so the page still loads with one request. A Priorities row's ⋯
// menu archives (MilestoneList); an Archived row restores. After either act both lists are
// read again, the announcer says where the milestone went, and focus moves to the panel the
// row left, since its row and the button that opened the dialog are gone.

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/ui/Button';
import { MilestonesSwitchedOff } from '../components/milestones/MilestonesSwitchedOff';
import { NewMilestoneDialog } from '../components/milestones/NewMilestoneDialog';
import { ArchivedList } from '../components/milestones/list/ArchivedList';
import { DoneList } from '../components/milestones/list/DoneList';
import { MilestoneList } from '../components/milestones/list/MilestoneList';
import { RerankNote } from '../components/milestones/list/RerankNote';
import { StageFilterChips, useStageFilter } from '../components/milestones/list/StageFilterChips';
import {
  useArchivedMilestones,
  type ArchivedMilestones,
} from '../components/milestones/list/useArchivedMilestones';
import { useDoneMilestones, type DoneMilestones } from '../components/milestones/list/useDoneMilestones';
import { useMilestoneList, type MilestoneListState } from '../components/milestones/list/useMilestoneList';
import { useMilestoneRanking } from '../components/milestones/list/useMilestoneRanking';
import { useMemexAccess } from '../hooks/useMemexAccess';
import type { MilestoneStage } from '../api/milestones';
import { tenantPath } from '../utils/tenantUrl';

type MilestonesTab = 'priorities' | 'done' | 'archived';

const TABS: readonly MilestonesTab[] = ['priorities', 'done', 'archived'];
const tabId = (tab: MilestonesTab) => `milestones-tab-${tab}`;
const panelId = (tab: MilestonesTab) => `milestones-panel-${tab}`;

/** "Done · n" once the Priorities reply has counted them; "Done" until then. */
function doneTabLabel(state: MilestoneListState): string {
  return state.status === 'ready' ? `Done · ${state.doneCount}` : 'Done';
}

/** spec-599: "Archived · n", n from the Priorities reply as Done's is; "Archived" until it is read. */
function archivedTabLabel(state: MilestoneListState): string {
  return state.status === 'ready' ? `Archived · ${state.archivedCount}` : 'Archived';
}

/** The tab in the URL (`?tab=done`, `?tab=archived`); anything else is Priorities. */
function useMilestonesTab(): [MilestonesTab, (tab: MilestonesTab) => void] {
  const [params, setParams] = useSearchParams();
  const asked = params.get('tab');
  const tab: MilestonesTab = asked === 'done' || asked === 'archived' ? asked : 'priorities';
  const select = (next: MilestonesTab) =>
    setParams(
      (prev) => {
        const out = new URLSearchParams(prev);
        if (next === 'priorities') out.delete('tab');
        else out.set('tab', next);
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

/** spec-599: the Archived tab's body: the list, or why it isn't there yet. */
function ArchivedPanel({
  archived,
  canWrite,
  onRestored,
}: {
  archived: ArchivedMilestones;
  canWrite: boolean;
  onRestored: (restored: { handle: string; stage: MilestoneStage }) => void;
}) {
  const { state, reload } = archived;
  if (state.status === 'ready') return <ArchivedList items={state.items} canWrite={canWrite} onRestored={onRestored} />;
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

/** Focus a tab panel (it is in the DOM whichever tab is selected). */
const focusPanel = (tab: MilestonesTab) => document.getElementById(panelId(tab))?.focus();

export function Milestones() {
  const { canWrite } = useMemexAccess();
  const navigate = useNavigate();
  const { state, reload, replaceItems, hold } = useMilestoneList();
  const items = useMemo(() => (state.status === 'ready' ? state.items : []), [state]);
  const ranking = useMilestoneRanking({ items, replaceItems, reload, hold });
  const filter = useStageFilter(items);
  const [creating, setCreating] = useState(false);
  const boundTagIds = useMemo(() => new Set(items.map((m) => m.tag.id)), [items]);
  const [tab, selectTab] = useMilestonesTab();
  const done = useDoneMilestones(tab === 'done');
  const archived = useArchivedMilestones(tab === 'archived');
  // spec-599: where an archived or restored milestone went; a later move's words replace it.
  const [archiveNote, setArchiveNote] = useState<string | null>(null);
  useEffect(() => setArchiveNote(null), [ranking.announcement]);

  if (state.status === 'off' || done.state.status === 'off' || archived.state.status === 'off') {
    return <MilestonesSwitchedOff />;
  }

  const onArchived = (handle: string) => {
    archived.refresh();
    done.refresh();
    setArchiveNote(`${handle} archived. It is on the Archived tab.`);
    focusPanel('priorities');
  };
  const onRestored = ({ handle, stage }: { handle: string; stage: MilestoneStage }) => {
    archived.refresh();
    done.refresh();
    reload();
    // A Done milestone comes back to the Done tab; any other to the bottom of Priorities (dec-5).
    setArchiveNote(
      stage === 'done'
        ? `${handle} restored. It is on the Done tab.`
        : `${handle} restored. It is at the bottom of the Priorities list.`,
    );
    focusPanel('archived');
  };

  const newButton = canWrite ? (
    <Button type="button" onClick={() => setCreating(true)} data-testid="new-milestone-button">
      + New milestone
    </Button>
  ) : null;

  return (
    <div className="max-w-6xl px-6 py-6 space-y-4" data-testid="milestones-page">
      {/* In the header whenever the Priorities empty state (which carries its own) isn't showing. */}
      <PageHeader title="Milestones" info="milestones" actions={items.length > 0 || tab !== 'priorities' ? newButton : null} />

      {/* Announces each move to screen readers; always mounted so the first move is heard. */}
      <div role="status" aria-live="polite" className="sr-only" data-testid="milestones-announcer">
        {archiveNote ?? ranking.announcement}
      </div>

      <MilestonesTabs
        tab={tab}
        labels={{ priorities: 'Priorities', done: doneTabLabel(state), archived: archivedTabLabel(state) }}
        onSelect={selectTab}
      />

      <div
        role="tabpanel"
        id={panelId('priorities')}
        aria-labelledby={tabId('priorities')}
        hidden={tab !== 'priorities'}
        tabIndex={0}
        className="space-y-4"
      >
        {ranking.error && (
          <p role="alert" data-testid="milestones-rerank-error" className="text-sm text-status-danger-text">
            {ranking.error}
          </p>
        )}
        {ranking.note && <RerankNote note={ranking.note} onDismiss={ranking.dismissNote} />}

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
          <>
            <StageFilterChips items={items} stage={filter.stage} onSelect={filter.select} />
            {filter.emptyText ? (
              <p data-testid="milestones-stage-empty" className="text-sm text-muted">
                {filter.emptyText}
              </p>
            ) : (
              <MilestoneList
                items={filter.visible}
                canWrite={canWrite}
                // spec-592 t-9: a row's pause / unpause reads the list again, not only on the bus echo.
                onChanged={reload}
                onArchived={onArchived}
                // While filtered, Move to top means the top of the visible list, as every other move is relative to the visible rows.
                onMove={(item, target) =>
                  void ranking.move(
                    item,
                    filter.stage && 'top' in target && filter.visible[0] ? { before: filter.visible[0].handle } : target,
                  )
                }
              />
            )}
          </>
        )}
      </div>

      <div role="tabpanel" id={panelId('done')} aria-labelledby={tabId('done')} hidden={tab !== 'done'} tabIndex={0}>
        <DonePanel done={done} />
      </div>

      <div
        role="tabpanel"
        id={panelId('archived')}
        aria-labelledby={tabId('archived')}
        hidden={tab !== 'archived'}
        tabIndex={0}
      >
        <ArchivedPanel archived={archived} canWrite={canWrite} onRestored={onRestored} />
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
