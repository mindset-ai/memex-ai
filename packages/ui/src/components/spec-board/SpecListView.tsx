// spec-647 — the Specs list: phase tabs with counts over one row per Spec.
//
// Rows are links, never drag handles: reordering is a board-only action (dec-2), and
// the list sorts by last activity, most recent first.

import { Link } from 'react-router-dom';
import { type DocSummary } from '../../api/types';
import { tenantPath } from '../../utils/tenantUrl';
import { docSeq } from '../../utils/format';
import { useTelemetry } from '../../hooks/useTelemetry';
import { statusTextClass } from '../../utils/statusStyles';
import { phaseDisplayName } from '../../utils/phaseDisplay';
import { Avatar } from '../ui/Avatar';
import { SpecStatus } from './specStatus';
import { columnOf } from './boardOrder';
import {
  PHASE_TABS,
  inTab,
  lastActiveAt,
  ownerLabel,
  ownerOf,
  relativeTime,
  sortByActivity,
  tabCounts,
  type PhaseTab,
} from './specListModel';

export interface SpecListViewProps {
  /** Every Spec the filters let through, in any order; the view tabs and sorts them. */
  docs: DocSummary[];
  tab: PhaseTab;
  onTabChange: (tab: PhaseTab) => void;
}

export function SpecListView({ docs, tab, onTabChange }: SpecListViewProps) {
  const { track } = useTelemetry(true);
  const counts = tabCounts(docs);
  const rows = sortByActivity(docs.filter((d) => inTab(d, tab)));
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
                    <span className="text-sm text-heading truncate" data-testid="spec-row-title">
                      {d.title}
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
      </div>
    </div>
  );
}
