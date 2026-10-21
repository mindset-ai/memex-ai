// spec-590 t-14 — PLACEHOLDER for one milestone's page. t-16 replaces this file whole;
// App.tsx already routes `milestones/:handle` here behind MilestonesRouteGate, so t-16
// does not touch App.tsx. Keep the named export `MilestonePage` (no props); the ms-N
// handle comes from the route param `handle`.

import { useParams } from 'react-router-dom';
import { PageHeader } from '../components/PageHeader';

export function MilestonePage() {
  const { handle } = useParams<{ handle: string }>();
  return (
    <div className="max-w-5xl mx-auto px-6 py-6 space-y-4" data-testid="milestone-page">
      <PageHeader title={handle ?? 'Milestone'} />
    </div>
  );
}
