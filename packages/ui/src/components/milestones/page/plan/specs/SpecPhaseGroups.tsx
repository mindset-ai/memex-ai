// spec-590 t-16 — the milestone's Specs, grouped by phase in phase order, each group in
// board order (the order the server returns). No order numbers on a Spec (Design & UX §
// Copy and vocabulary). A Spec Done before the milestone started carries the server's
// note, "Done before this milestone started, not counted" (dec-2, ac-14).

import { Link } from 'react-router-dom';
import type { MilestoneSpecView } from '../../../../../api/milestones';
import { tenantPath } from '../../../../../utils/tenantUrl';

const PHASES: ReadonlyArray<{ key: MilestoneSpecView['phase']; label: string }> = [
  { key: 'draft', label: 'Draft' },
  { key: 'specify', label: 'Specify' },
  { key: 'build', label: 'Build' },
  { key: 'verify', label: 'Verify' },
  { key: 'done', label: 'Done' },
];

export function SpecPhaseGroups({ specs }: { specs: readonly MilestoneSpecView[] }) {
  if (specs.length === 0) return <p className="text-sm text-muted">No Specs in this milestone yet.</p>;
  return (
    <div className="space-y-3">
      {PHASES.map(({ key, label }) => {
        const inPhase = specs.filter((s) => s.phase === key);
        if (inPhase.length === 0) return null;
        const headingId = `milestone-spec-group-${key}`;
        return (
          <section key={key} data-testid="milestone-spec-group" data-phase={key} aria-labelledby={headingId}>
            <h3 id={headingId} className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">
              {label} <span className="font-normal">({inPhase.length})</span>
            </h3>
            <ul className="space-y-1">
              {inPhase.map((s) => (
                <li
                  key={s.id}
                  data-testid="milestone-spec"
                  data-handle={s.handle}
                  className="rounded-md border border-edge-subtle px-3 py-1.5 text-sm"
                >
                  <Link to={tenantPath(`/specs/${s.handle}`)} className="text-primary hover:text-accent">
                    <span className="mr-2 font-mono text-xs text-muted">{s.handle}</span>
                    {s.title}
                  </Link>
                  {s.note && <p className="text-xs text-muted">{s.note}</p>}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
