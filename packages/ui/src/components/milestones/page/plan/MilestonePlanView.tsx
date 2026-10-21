// spec-590 t-16 — the milestone page's Plan view (Design & UX § Plan; S5–S9, S11).
//
// Two columns. Left: the Need (sections as on a Spec, the suggested-section chips, the
// references) and Milestone acceptance. Right: Specs in order of work (search, warning,
// Specs by phase), the coding-agent handoff box and the Start box. Every write reloads
// the milestone through `onChanged`; the milestone's own change stream does the same for
// writes made elsewhere.
//
// Read-only visitors see the same content with no write affordance. The handoff box is
// for writers too: its prompt sends a coding agent to tag and draft Specs.

import type { MilestoneDetail } from '../../../../api/milestones';
import { getCurrentTenant } from '../../../../utils/tenantUrl';
import { memexRef, milestoneCanonicalRef, milestoneTagText } from '../milestoneLinks';
import { MilestoneAcs } from './acs/MilestoneAcs';
import { AgentHandoffBox } from './handoff/AgentHandoffBox';
import { NeedSections, type NewNeedSection } from './need/NeedSections';
import { MilestoneReferences } from './references/MilestoneReferences';
import { SpecsInOrder } from './specs/SpecsInOrder';
import { StartBox } from './start/StartBox';

export interface MilestonePlanViewProps {
  milestone: MilestoneDetail;
  canWrite: boolean;
  /** Reload the milestone after a write. */
  onChanged: () => void;
  /** Writes a new need section; the chips show only when it is given. */
  onAddSection?: (section: NewNeedSection) => Promise<void>;
}

export function MilestonePlanView({ milestone, canWrite, onChanged, onAddSection }: MilestonePlanViewProps) {
  const tenant = getCurrentTenant();
  return (
    <div data-testid="milestone-plan-view" className="grid gap-8 lg:grid-cols-2">
      <div className="min-w-0 space-y-8">
        <section className="space-y-3" aria-labelledby="milestone-need-heading" data-testid="milestone-need">
          <h2 id="milestone-need-heading" className="text-base font-semibold text-heading">
            Need
          </h2>
          <NeedSections sections={milestone.sections} canWrite={canWrite} onAddSection={onAddSection} />
          <MilestoneReferences
            handle={milestone.handle}
            references={milestone.references}
            canWrite={canWrite}
            onChanged={onChanged}
          />
        </section>
        <MilestoneAcs handle={milestone.handle} acs={milestone.acs} canWrite={canWrite} onChanged={onChanged} />
      </div>
      <div className="min-w-0 space-y-6">
        <SpecsInOrder milestone={milestone} canWrite={canWrite} onChanged={onChanged} />
        {canWrite && (
          <AgentHandoffBox
            milestoneRef={milestoneCanonicalRef(tenant, milestone.handle)}
            tag={milestoneTagText(milestone.tag)}
            memex={memexRef(tenant)}
          />
        )}
        <StartBox milestone={milestone} canWrite={canWrite} onStarted={onChanged} />
      </div>
    </div>
  );
}
