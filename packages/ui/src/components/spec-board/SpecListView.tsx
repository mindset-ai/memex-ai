// spec-647 — the Specs list: phase tabs with counts over one row per Spec.
//
// Rows are links, never drag handles: reordering is a board-only action (dec-2).
// spec-664 (ac-12): rows come in the order the page chose — Priority (the board's one
// order, the default) or Most recent. (ac-15): a long tab shows its first 10 rows and a
// "Show N more" control; the cut resets whenever the rows themselves change shape (tab,
// filters, search, sort), and only the shown rows are in the DOM. (ac-3): a Spec marked
// as draft carries the quiet Draft pill beside its title.

import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { type DocSummary } from '../../api/types';
import { tenantPath } from '../../utils/tenantUrl';
import { docSeq } from '../../utils/format';
import { useTelemetry } from '../../hooks/useTelemetry';
import { statusTextClass } from '../../utils/statusStyles';
import { phaseDisplayName } from '../../utils/phaseDisplay';
import { Avatar } from '../ui/Avatar';
import { DraftPill } from '../DraftPill';
import { SpecStatus } from './specStatus';
import { columnOf } from './boardOrder';
import {
  LIST_PAGE_SIZE,
  PHASE_TABS,
  inTab,
  lastActiveAt,
  ownerLabel,
  ownerOf,
  relativeTime,
  sortSpecs,
  tabCounts,
  type PhaseTab,
  type SpecsSort,
} from './specListModel';

export interface SpecListViewProps {
  /** Every Spec the filters let through, in any order; the view tabs and sorts them. */
  docs: DocSummary[];
  tab: PhaseTab;
  onTabChange: (tab: PhaseTab) => void;
  /** spec-664 (ac-12): Priority (the board's order) or Most recent. */
  sort: SpecsSort;
  /**
   * spec-664 (ac-15): what makes the shown rows a different set — the page's filters
   * and search, as one string. A change resets the list to its first 10.
   */
  resetKey?: string;
}

export function SpecListView({ docs, tab, onTabChange, sort, resetKey = '' }: SpecListViewProps) {
  const { track } = useTelemetry(true);
  const counts = tabCounts(docs);
  const allRows = sortSpecs(docs.filter((d) => inTab(d, tab)), sort);
  // ac-15: back to the first 10 whenever the tab, the sort or a filter changes. Stored
  // with the key it was expanded under, so a stale expansion never outlives its rows.
  const cutKey = `${tab}|${sort}|${resetKey}`;
  const [expandedFor, setExpandedFor] = useState<string | null>(null);
  useEffect(() => {
    setExpandedFor((prev) => (prev === cutKey ? prev : null));
  }, [cutKey]);
  const expanded = expandedFor === cutKey;
  const rows = expanded ? allRows : allRows.slice(0, LIST_PAGE_SIZE);
  const hidden = allRows.length - rows.length;
  return (
    <div className="flex-1 min-h-0 flex flex-col" data-testid="spec-list">
      <div role="tablist" aria-label="Phase" className="flex-none flex gap-1 border-b border-edge-subtle mb-2 overflow-x-auto">
        {PHASE_TABS.map((t) => {
          const selected = t.id === tab;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={selected}
              data-testid={`phase-tab-${t.id}`}
              onClick={() => onTabChange(t.id)}
              className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm transition-colors ${
                selected
                  ? 'border-accent text-primary font-medium'
                  : 'border-transparent text-secondary hover:text-primary'
              }`}
            >
              {t.label}{' '}
              <span data-testid={`phase-tab-count-${t.id}`} className="text-xs text-muted tabular-nums">
                {counts[t.id]}
              </span>
            </button>
          );
        })}
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto">
        {rows.length === 0 ? (
          <div data-testid="spec-list-empty" className="py-10 text-center text-sm text-muted">
            No Specs here.
          </div>
        ) : (
          <ul className="divide-y divide-edge-subtle">
            {rows.map((d) => {
              const owner = ownerOf(d);
              const phase = columnOf(d.status) ?? d.status;
              const active = lastActiveAt(d);
              return (
                <li key={d.id}>
                  <Link
                    to={tenantPath(`/specs/${d.handle}`)}
                    data-testid="spec-row"
                    data-handle={d.handle}
                    // The same open event a board card sends, so opening a Spec reads
                    // the same in analytics whichever view it came from (std-35).
                    onClick={() =>
                      track('spec.card_opened', {
                        specSeq: docSeq(d.handle) ?? d.handle,
                        phase,
                        assigned: (d.assignees?.length ?? 0) > 0,
                        ...(d.assignees?.[0]?.userId ? { assignedUserId: d.assignees[0].userId } : {}),
                      })
                    }
                    className="grid grid-cols-[4.5rem_minmax(0,1fr)_auto] sm:grid-cols-[4.5rem_minmax(0,1fr)_5rem_9rem_8rem_5.5rem] items-center gap-x-3 gap-y-1 px-2 py-2.5 hover:bg-card-hover rounded-sm"
                  >
                    <span className="text-xs font-mono text-muted">{d.handle}</span>
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="text-sm text-heading truncate" data-testid="spec-row-title">
                        {d.title}
                      </span>
                      <DraftPill doc={d} />
                    </span>
                    <span
                      data-testid="spec-row-phase"
                      className={`text-xs font-medium uppercase tracking-wider ${statusTextClass(phase)}`}
                    >
                      {phaseDisplayName(phase)}
                    </span>
                    <span className="hidden sm:flex items-center gap-1.5 min-w-0" data-testid="spec-row-owner">
                      {owner ? (
                        <>
                          <Avatar person={owner} size="sm" decorative />
                          <span className="text-xs text-secondary truncate">{ownerLabel(owner)}</span>
                        </>
                      ) : (
                        <span className="text-xs text-muted italic">Unassigned</span>
                      )}
                    </span>
                    <span className="hidden sm:flex" data-testid="spec-row-status">
                      <SpecStatus doc={d} />
                    </span>
                    <span
                      className="hidden sm:block text-xs text-muted tabular-nums text-right"
                      data-testid="spec-row-active"
                      title={new Date(active).toLocaleString()}
                    >
                      {relativeTime(active)}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
        {hidden > 0 && (
          <div className="py-2 text-center">
            <button
              type="button"
              data-testid="spec-list-show-more"
              onClick={() => setExpandedFor(cutKey)}
              className="rounded-md px-3 py-1 text-xs text-secondary hover:text-primary hover:bg-overlay transition-colors"
            >
              {`Show ${hidden} more`}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
