// spec-590 t-15 — the Milestones page (Design & UX § Milestones page; S13).
//
// One list in priority order, numbered from 1, re-ranked by drag or by each row's ⋯
// menu (ac-7, ac-45); "+ New milestone" opens the dialog (ac-2), and a created milestone
// opens its own page, where its need and ACs are written. The list is ONE request,
// refreshed over the existing change stream — never polled, never fetched per row
// (ac-28). If the server says Milestones is off (the switch flipped while the page was
// open, or the route gate could not read it), the page is the switched-off page (std-34).
//
// Not here: stage filters (spec-592) and the Done tab (spec-591).
//
// App.tsx routes `milestones` here behind MilestonesRouteGate (t-14).
//
// t-28 (Will's visual review, 2026-10-22): left-aligned with a max width, as the Specs and
// Drift pages are, and "+ New milestone" at the default size, as "+ New Spec" is.

import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/ui/Button';
import { MilestonesSwitchedOff } from '../components/milestones/MilestonesSwitchedOff';
import { NewMilestoneDialog } from '../components/milestones/NewMilestoneDialog';
import { MilestoneList } from '../components/milestones/list/MilestoneList';
import { useMilestoneList } from '../components/milestones/list/useMilestoneList';
import { useMilestoneRanking } from '../components/milestones/list/useMilestoneRanking';
import { useMemexAccess } from '../hooks/useMemexAccess';
import { tenantPath } from '../utils/tenantUrl';

export function Milestones() {
  const { canWrite } = useMemexAccess();
  const navigate = useNavigate();
  const { state, reload, replaceItems, hold } = useMilestoneList();
  const items = useMemo(() => (state.status === 'ready' ? state.items : []), [state]);
  const ranking = useMilestoneRanking({ items, replaceItems, reload, hold });
  const [creating, setCreating] = useState(false);
  const boundTagIds = useMemo(() => new Set(items.map((m) => m.tag.id)), [items]);

  if (state.status === 'off') return <MilestonesSwitchedOff />;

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
