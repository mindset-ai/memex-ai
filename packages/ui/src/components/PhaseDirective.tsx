// spec-578 t-4 (ac-29) — what blocks a Spec from its next phase, computed once.
//
// Extracted verbatim from DocDocument's in-situ directives (spec-159 dec-4, spec-196
// dec-2/dec-3), so the tabbed page, the new Spec page's level bar and (t-10) the
// assistant's opening "next step" all read ONE function: changing what blocks a
// phase changes every surface identically. The copy is spec-159's "Rubicon line":
// emphasised entity + "must be …", consecutive same-requirement fragments merged.
import { countUnresolvedDecisions, isSpecNarrativeStale, type PhaseGate, type PhaseGateFacts } from '@memex/shared';
import type { Decision, DocStatus, Task } from '../api/types';
import type { AcWithVerification } from '../api/acs';
import { phaseDisplayName } from '../utils/phaseDisplay';

export type { PhaseGateFacts, PhaseGate } from '@memex/shared';
export { phaseGate } from '@memex/shared';

export interface PhaseGateInput {
  phase: DocStatus;
  narrativeLastConsolidatedAt: string | null;
  decisions: Pick<Decision, 'id' | 'createdAt' | 'resolvedAt' | 'status'>[];
  acs: Array<Pick<AcWithVerification, 'verificationState'> & { ac: Pick<AcWithVerification['ac'], 'status'> }>;
  tasks: Pick<Task, 'status'>[];
}

/**
 * The ACs the gate line says "must be verified": active ones that are untested or
 * failing. A manually accepted AC is a verification (spec-188 dec-1), and a stale one —
 * its tests pass, the oldest pass is over 7 days old — does not block done (spec-578
 * issue-5, decided by the PO on 2026-10-05; ac-55). One predicate, read by every gate
 * surface and the new page's verify callout, so they never disagree (PR #758 review M2).
 */
export function isUnverifiedAc(a: PhaseGateInput['acs'][number]): boolean {
  if (a.ac.status !== 'active') return false;
  // Exhaustive (#785 review): a state added later must be classified here, or tsc fails —
  // it can never slip through the gate unclassified.
  switch (a.verificationState) {
    case 'untested':
    case 'failing':
      return true;
    case 'verified':
    case 'accepted':
    case 'stale':
      return false;
    default: {
      const unclassified: never = a.verificationState;
      return unclassified;
    }
  }
}

/**
 * The counts the gate reads, derived from the Spec's own data the same way on every
 * surface. Only active ACs count; narrative staleness is decisions-only (spec-569 t-7:
 * the empty criteria array is a statement, not a default — no criterion may reach the
 * "must be updated to reflect the resolved decisions" sentence).
 */
export function phaseGateFacts(input: PhaseGateInput): PhaseGateFacts {
  const decisions = input.decisions.map((d) => ({
    id: d.id,
    createdAt: d.createdAt,
    resolvedAt: d.resolvedAt,
    status: d.status,
  }));
  const activeAcs = input.acs.filter((a) => a.ac.status === 'active');
  return {
    phase: input.phase,
    decisionCount: decisions.length,
    openDecisionCount: countUnresolvedDecisions(decisions),
    narrativeStaleFromDecisions: isSpecNarrativeStale(input.narrativeLastConsolidatedAt, decisions, []),
    activeAcCount: activeAcs.length,
    unverifiedAcCount: activeAcs.filter(isUnverifiedAc).length,
    taskCount: input.tasks.length,
    openTaskCount: input.tasks.filter((t) => t.status !== 'complete').length,
  };
}

/** The gate rendered as the warning line both Spec pages show. */
export function PhaseDirective({ gate }: { gate: PhaseGate | null }) {
  if (!gate) return null;
  return (
    <p data-testid="phase-directive" className="mb-3 text-sm text-status-warning-text flex items-start gap-1.5">
      <span aria-hidden="true">⚠</span>
      <span>
        {gate.groups.map((g, gi) => (
          <span key={gi}>
            {gi > 0 && ' and '}
            {g.ems.map((em, ei) => (
              <span key={ei}>
                {ei > 0 && ' and '}
                <strong className="font-semibold">{em}</strong>
              </span>
            ))}{' '}
            {g.rest}
          </span>
        ))}{' '}
        before this spec can move to {phaseDisplayName(gate.target)}
        {gate.tail}.
      </span>
    </p>
  );
}
