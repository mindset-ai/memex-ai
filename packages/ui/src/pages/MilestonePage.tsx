// spec-590 t-16 — one milestone's page (Design & UX § The milestone page; S5–S9, S11).
//
// App.tsx routes `milestones/:handle` here behind MilestonesRouteGate (t-14). The page
// reads the milestone once and keeps it live over the milestone's own change stream
// (useMilestoneDetail). What it shows:
//   - Milestones switched off (the REST read says so) → the switched-off page (std-34);
//   - an unknown, unreadable or archived ms-N → the ordinary not-found (std-7);
//   - otherwise the shell: header, stage bar, and the Plan or In progress view.
// Write affordances follow write access to the Memex (std-4): a read-only visitor sees
// the milestone and nothing to change.
//
// The need's suggested-section chips need a write path that creates a section on the
// milestone; none exists over REST yet, so none is passed and the chips stay hidden
// (reported as a Spec-vs-code gap in t-16). Passing `onAddSection` to MilestoneShell is
// the one line that turns them on.

import { Link, useParams } from 'react-router-dom';
import { Button } from '../components/ui/Button';
import { MilestonesSwitchedOff } from '../components/milestones/MilestonesSwitchedOff';
import { MilestoneShell } from '../components/milestones/page/MilestoneShell';
import { useMilestoneDetail } from '../components/milestones/page/useMilestoneDetail';
import { useMemexAccess } from '../hooks/useMemexAccess';
import { tenantPath } from '../utils/tenantUrl';

export function MilestonePage() {
  const { handle } = useParams<{ handle: string }>();
  const { canWrite } = useMemexAccess();
  const { state, reload } = useMilestoneDetail(handle);

  if (state.status === 'off') return <MilestonesSwitchedOff />;
  if (state.status === 'notFound') return <MilestoneNotFound />;
  if (state.status === 'loading') {
    return <p className="max-w-6xl mx-auto px-6 py-6 text-sm text-muted">Loading milestone…</p>;
  }
  if (state.status === 'error') {
    return (
      <div role="alert" className="max-w-6xl mx-auto px-6 py-6 space-y-2 text-sm text-status-danger-text">
        <p>{state.message}</p>
        <Button type="button" variant="secondary" size="sm" onClick={reload}>
          Try again
        </Button>
      </div>
    );
  }
  return <MilestoneShell milestone={state.milestone} canWrite={canWrite} onChanged={reload} />;
}

function MilestoneNotFound() {
  return (
    <div className="max-w-3xl mx-auto px-6 py-12" data-testid="milestone-not-found">
      <Link to={tenantPath('/milestones')} className="text-sm text-secondary hover:text-primary mb-8 inline-block">
        &larr; Back to milestones
      </Link>
      <div className="text-secondary text-center py-16 border border-edge rounded-lg bg-panel">Milestone not found</div>
    </div>
  );
}
