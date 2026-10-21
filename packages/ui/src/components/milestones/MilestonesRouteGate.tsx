// spec-590 t-14 — the guard on the `milestones` and `milestones/:handle` routes.
//
// Switch on → the page. Switch off → the switched-off page, never the milestone page
// (ac-38). While the switch is still being read → nothing, so the off message never
// flashes before an on Memex's page. If the read failed ('unavailable') the page renders
// and its own REST call decides: a MilestonesDisabledError there renders
// MilestonesSwitchedOff too, so a failed read can neither hide nor fake the state.

import type { ReactNode } from 'react';
import { useMilestonesSwitch } from './MilestonesSwitch';
import { MilestonesSwitchedOff } from './MilestonesSwitchedOff';

export function MilestonesRouteGate({ children }: { children: ReactNode }) {
  const { status, enabled } = useMilestonesSwitch();
  if (status === 'loading') return null;
  if (status === 'ready' && !enabled) return <MilestonesSwitchedOff />;
  return <>{children}</>;
}
