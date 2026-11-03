// spec-590 t-16 — one milestone's page (Design & UX § The milestone page; S5–S9, S11).
//
// App.tsx routes `milestones/:handle` here behind MilestonesRouteGate (t-14). The page
// reads the milestone once and keeps it live over the milestone's own change stream
// (useMilestoneDetail). What it shows:
//   - Milestones switched off (the REST read says so) → the switched-off page (std-34);
//   - an unknown or unreadable ms-N → the ordinary not-found (std-7);
//   - otherwise the shell: header, stage bar, and the Plan or In progress view. An archived
//     milestone renders too (spec-599 t-4): the shell shows it read-only under its banner.
// Write affordances follow write access to the Memex (std-4): a read-only visitor sees
// the milestone and nothing to change.
//
// The need's suggested-section chips write through the milestone's own sections route
// (addMilestoneSection, ac-15); the reload after it coalesces with the stream's echo.
//
// t-30 item 13: AppShell draws this page with the doc-page chrome, whose content area
// does not scroll by itself (a Spec page's DocumentShell scrolls its own panes), so the
// page is its own scroll container, left-aligned like a Spec page.

import type { ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { addMilestoneSection } from '../api/milestones';
import { Button } from '../components/ui/Button';
import { MilestonesSwitchedOff } from '../components/milestones/MilestonesSwitchedOff';
import { MilestoneShell } from '../components/milestones/page/MilestoneShell';
import { useMilestoneDetail } from '../components/milestones/page/useMilestoneDetail';
import { useMemexAccess } from '../hooks/useMemexAccess';
import { tenantPath } from '../utils/tenantUrl';

export function MilestonePage() {
  const { handle } = useParams<{ handle: string }>();
  const { canWrite } = useMemexAccess();
  const { state, reload, hold } = useMilestoneDetail(handle);

  if (state.status === 'off') return <Scroll><MilestonesSwitchedOff /></Scroll>;
  if (state.status === 'notFound') return <Scroll><MilestoneNotFound /></Scroll>;
  if (state.status === 'loading') {
    return <p className="px-6 py-4 text-sm text-muted">Loading milestone…</p>;
  }
  if (state.status === 'error') {
    return (
      <div role="alert" className="px-6 py-4 space-y-2 text-sm text-status-danger-text">
        <p>{state.message}</p>
        <Button type="button" variant="secondary" onClick={reload}>
          Try again
        </Button>
      </div>
    );
  }
  const milestone = state.milestone;
  return (
    <Scroll>
      <MilestoneShell
        milestone={milestone}
        canWrite={canWrite}
        onChanged={reload}
        hold={hold}
        refreshError={state.refreshError}
        onAddSection={async (section) => {
          await addMilestoneSection(milestone.handle, section);
          reload();
        }}
      />
    </Scroll>
  );
}

/**
 * The page's own scroll container inside the doc-page chrome.
 *
 * spec-591 t-18 (issue-1): `relative` makes it the containing block of the page's
 * `.sr-only` live regions (the order and scope announcers are `position:absolute`).
 * Without it they resolve against the root, sit below the fold and make the DOCUMENT
 * taller than the window, so a wheel outside this scroller slides the h-screen shell up
 * and shows bare <html> in a band under the last Scope changes entry.
 */
function Scroll({ children }: { children: ReactNode }) {
  return <div className="relative h-full overflow-y-auto">{children}</div>;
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
