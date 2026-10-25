// spec-592 t-7 — the burn-up section of the In progress view (Design & UX § Burn-up):
// its heading, the read's loading and failure states, then the chart (BurnupChart.tsx).
// MilestoneProgressView renders it for an In progress milestone only, so no other stage
// and never the Milestones list reads the burn-up route (ac-15).

import type { MilestoneDetail } from '../../../../../api/milestones';
import { SectionHeading } from '../../SectionHeading';
import { BurnupChart } from './BurnupChart';
import { useMilestoneBurnup, type MilestoneBurnupLoad } from './useMilestoneBurnup';

const HEADING_ID = 'milestone-burnup-heading';

function Body({ load }: { load: MilestoneBurnupLoad }) {
  const { state, retry } = load;
  switch (state.status) {
    case 'loading':
      return (
        <p role="status" data-testid="milestone-burnup-loading" className="flex h-64 items-center justify-center text-xs text-muted">
          Loading the burn-up…
        </p>
      );
    case 'error':
      return (
        <div
          role="alert"
          data-testid="milestone-burnup-error"
          className="flex items-center justify-between gap-3 rounded-md border border-edge-subtle bg-overlay px-3 py-2 text-xs text-secondary"
        >
          <span>{`Couldn't load the burn-up. ${state.message}`}</span>
          <button type="button" onClick={retry} className="flex-none font-medium text-accent hover:underline">
            Try again
          </button>
        </div>
      );
    case 'ready':
      return <BurnupChart burnup={state.burnup} />;
  }
}

export function MilestoneBurnupPanel({ milestone }: { milestone: MilestoneDetail }) {
  // The milestone object is the read's version: a page refetch re-reads the burn-up.
  const load = useMilestoneBurnup(milestone.handle, milestone);
  return (
    <section aria-labelledby={HEADING_ID} data-testid="milestone-burnup" className="space-y-3">
      <SectionHeading id={HEADING_ID}>Burn-up</SectionHeading>
      <Body load={load} />
    </section>
  );
}
