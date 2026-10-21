// spec-590 t-14 — PLACEHOLDER for the Milestones page (the ranked list). t-15 replaces
// this file whole; App.tsx already routes `milestones` here behind MilestonesRouteGate,
// so t-15 does not touch App.tsx. Keep the named export `Milestones` (no props).

import { PageHeader } from '../components/PageHeader';

export function Milestones() {
  return (
    <div className="max-w-5xl mx-auto px-6 py-6 space-y-4" data-testid="milestones-page">
      <PageHeader title="Milestones" />
    </div>
  );
}
