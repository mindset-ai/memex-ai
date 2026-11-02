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
//
// t-30: the prototype's layout. The left column is the wider one's partner (1 : 1.25),
// each section under a small uppercase label with its helper line; the Start box sits at
// the top of the right column, above the search, so a long Spec list never pushes it
// off screen (item 21).
//
// spec-591 t-12: Milestone acceptance gets the stage, the milestone's Specs and the
// signed-in person, so covering Specs and evidence notes gather from Plan on (s-2).
//
// spec-608 t-6 (dec-3): the Plan view opens at every stage, from the stage bar, so the
// need, references and ACs are read and edited here after Start too. Its edit gate is
// still the one `canWrite`. Two parts are tied to the stage, and show only while the
// milestone is in Plan: the Start box (Start is the act that moves a milestone out of
// Plan) and the coding-agent box (spec-598: outside Plan the page offers no prompt, as
// get(view: 'prompt') says over MCP).
//
// spec-608 t-9 (ac-7): the owner's plain copy (2026-11-02). Each helper describes only its
// own section: the Need's says what the milestone is for, and the References carry their
// own helper (MilestoneReferences).

import type { MilestoneDetail } from '../../../../api/milestones';
import { getCurrentTenant } from '../../../../utils/tenantUrl';
import { useAuth } from '../../../AuthContext';
import { memexRef, milestoneCanonicalRef, milestoneTagText } from '../milestoneLinks';
import { SectionHeading } from '../SectionHeading';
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
  const { user } = useAuth();
  return (
    <div
      data-testid="milestone-plan-view"
      className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]"
    >
      <div className="min-w-0 space-y-8">
        <section className="space-y-3" aria-labelledby="milestone-need-heading" data-testid="milestone-need">
          <SectionHeading
            id="milestone-need-heading"
            helper="What this milestone is for: the problem, who it helps, and what is out of scope."
          >
            Need
          </SectionHeading>
          <NeedSections
            sections={milestone.sections}
            canWrite={canWrite}
            stage={milestone.stage}
            onChanged={onChanged}
            onAddSection={onAddSection}
          />
          <MilestoneReferences
            handle={milestone.handle}
            references={milestone.references}
            revision={milestone.revision}
            canWrite={canWrite}
            onChanged={onChanged}
          />
        </section>
        <MilestoneAcs
          handle={milestone.handle}
          acs={milestone.acs}
          removedAcs={milestone.removedAcs}
          canWrite={canWrite}
          onChanged={onChanged}
          stage={milestone.stage}
          specs={milestone.specs}
          currentUserId={user?.id ?? null}
        />
      </div>
      <div className="min-w-0 space-y-6" data-testid="milestone-plan-right">
        {milestone.stage === 'plan' && <StartBox milestone={milestone} canWrite={canWrite} onStarted={onChanged} />}
        <SpecsInOrder milestone={milestone} canWrite={canWrite} onChanged={onChanged} />
        {canWrite && milestone.stage === 'plan' && (
          <AgentHandoffBox
            milestoneRef={milestoneCanonicalRef(tenant, milestone.handle)}
            tag={milestoneTagText(milestone.tag)}
            memex={memexRef(tenant)}
          />
        )}
      </div>
    </div>
  );
}
