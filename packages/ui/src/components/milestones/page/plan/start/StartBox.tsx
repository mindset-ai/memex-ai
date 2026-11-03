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
//
// t-30 item 21: the box sits at the top of the right column, in the prototype's layout:
// a bold lead and a sentence, the button below, then the explainer. Ready reads
// "**Ready to start.** N Specs to deliver · Due 30 Oct · 8 days to target" (the lead is
// the server's status text). With no Spec to deliver (the server's counted total, so
// Specs Done before the milestone started do not count, ac-14) the lead is "**No Specs yet.** A milestone
// needs at least one Spec before it can start."; with Specs but no target there is no
// lead of its own, and the blocker line says what is missing.
//
// spec-599 t-4 (std-34): an ARCHIVED milestone gets no Start box at all. Its lead ("Ready to
// start"), the days to target, the explainer and the blockers all speak of a Start that
// cannot happen until it is restored.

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

const NO_SPECS_LEAD = 'No Specs yet.';
const NO_SPECS_LINE = 'A milestone needs at least one Spec before it can start.';

/** The sentence after the bold lead: "N Specs to deliver · target · days to target". */
function readyDetail(m: MilestoneDetail): string {
  const n = m.facts.specsDone.total;
  return [`${n} ${n === 1 ? 'Spec' : 'Specs'} to deliver`, m.targetLabel, m.facts.target.daysText]
    .filter((part): part is string => typeof part === 'string' && part.length > 0)
    .join(' · ');
}

function Lead({ testId, lead, line }: { testId: string; lead: string; line: string }) {
  return (
    <p data-testid={testId} className="text-sm text-secondary">
      <strong className="font-semibold text-heading">{lead}</strong> {line}
    </p>
  );
}

export function StartBox({ milestone, canWrite, onStarted }: StartBoxProps) {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (milestone.archived) return null;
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
      className={`space-y-2.5 rounded-lg border bg-surface px-4 py-3.5 ${ready ? 'border-accent/50' : 'border-edge'}`}
    >
      {ready && <Lead testId="milestone-start-ready" lead={`${milestone.statusText}.`} line={readyDetail(milestone)} />}
      {!ready && milestone.facts.specsDone.total === 0 && (
        <Lead testId="milestone-start-blocked" lead={NO_SPECS_LEAD} line={NO_SPECS_LINE} />
      )}
      {canWrite && (
        <Button
          type="button"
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
