// spec-590 t-16 — the milestone's Specs, grouped by phase in phase order, each group in
// board order (the order the server returns). No order numbers on a Spec (Design & UX §
// Copy and vocabulary). A Spec Done before the milestone started carries the server's
// note, "Done before this milestone started, not counted" (dec-2, ac-14).
//
// t-30 item 23: each Spec is the page's SpecRow (phase glyph, handle above title, phase pill).
// spec-591 t-22: a paused one carries the shared Paused pill (SpecRow's `pause`).

import type { MilestoneSpecView } from '../../../../../api/milestones';
import { tenantPath } from '../../../../../utils/tenantUrl';
import { phaseDisplayName } from '../../../../../utils/phaseDisplay';
import { SpecRow } from '../../SpecRow';

const PHASES: ReadonlyArray<MilestoneSpecView['phase']> = ['draft', 'specify', 'build', 'verify', 'done'];

export function SpecPhaseGroups({ specs }: { specs: readonly MilestoneSpecView[] }) {
  if (specs.length === 0) return <p className="text-sm text-muted">No Specs in this milestone yet.</p>;
  return (
    <div className="space-y-3">
      {PHASES.map((key) => {
        const inPhase = specs.filter((s) => s.phase === key);
        if (inPhase.length === 0) return null;
        const headingId = `milestone-spec-group-${key}`;
        return (
          <section key={key} data-testid="milestone-spec-group" data-phase={key} aria-labelledby={headingId}>
            <h3 id={headingId} className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">
              {phaseDisplayName(key)} <span className="font-normal">{`· ${inPhase.length}`}</span>
            </h3>
            <ul className="space-y-1.5">
              {inPhase.map((s) => (
                <SpecRow
                  key={s.id}
                  testId="milestone-spec"
                  handle={s.handle}
                  title={s.title}
                  phase={s.phase}
                  linkTo={tenantPath(`/specs/${s.handle}`)}
                  detail={s.note ?? undefined}
                  pause={s.pause}
                />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
