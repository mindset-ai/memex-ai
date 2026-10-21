// spec-590 t-16 — the Start box (S11, Design & UX § Plan).
//
// Ready: "Ready to start · N Specs to deliver · target · days to target", with Start
// milestone and the line "Records the plan as it stands. Nothing is built or run."
// (dec-1, ac-12). Every part is the server's: the status text, the counted Specs
// (Done-before-start excluded), the target label and the days to target (ac-19) — this
// box only joins them.
//
// Blocked: the button is disabled and each missing condition is its own line, in the
// server's order (Spec first), so both show when both are missing — never an "and/or"
// (ac-18). Start itself is refused by the server with the same lines; a refusal is shown
// as returned.

import { useState } from 'react';
import { startMilestone, type MilestoneDetail } from '../../../../../api/milestones';
import { Button } from '../../../../ui/Button';
import { messageOf } from '../../messageOf';

export interface StartBoxProps {
  milestone: MilestoneDetail;
  canWrite: boolean;
  onStarted: () => void;
}

export const START_EXPLAINER = 'Records the plan as it stands. Nothing is built or run.';

function readyLine(m: MilestoneDetail): string {
  const n = m.facts.specsDone.total;
  return [
    m.statusText,
    `${n} ${n === 1 ? 'Spec' : 'Specs'} to deliver`,
    m.targetLabel,
    m.facts.target.daysText,
  ]
    .filter((part): part is string => typeof part === 'string' && part.length > 0)
    .join(' · ');
}

export function StartBox({ milestone, canWrite, onStarted }: StartBoxProps) {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const blockers = milestone.startBlockers;
  const ready = blockers.length === 0;

  const start = async () => {
    if (starting) return;
    setStarting(true);
    setError(null);
    try {
      await startMilestone(milestone.handle);
      // Started: stay disabled until the page reloads into In progress, so a second
      // click can never send a second Start.
      onStarted();
    } catch (err) {
      setError(messageOf(err, 'Could not start the milestone.'));
      setStarting(false);
    }
  };

  return (
    <section
      aria-label="Start milestone"
      data-testid="milestone-start-box"
      className="space-y-2 rounded-lg border border-edge-subtle bg-overlay px-4 py-3"
    >
      {ready && (
        <p data-testid="milestone-start-ready" className="text-sm font-medium text-heading">
          {readyLine(milestone)}
        </p>
      )}
      {canWrite && (
        <Button
          type="button"
          size="sm"
          onClick={() => void start()}
          disabled={!ready || starting}
          aria-describedby={ready ? undefined : 'milestone-start-blockers'}
        >
          Start milestone
        </Button>
      )}
      {!ready && (
        <ul id="milestone-start-blockers" className="space-y-0.5">
          {blockers.map((line) => (
            <li key={line} data-testid="milestone-start-blocker" className="text-xs text-secondary">
              {line}
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted">{START_EXPLAINER}</p>
      {error && (
        <p role="alert" className="text-xs text-status-danger-text">
          {error}
        </p>
      )}
    </section>
  );
}
