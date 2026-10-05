// spec-578 t-4 (ac-29) — what blocks a Spec from its next phase, computed once.
//
// Extracted verbatim from DocDocument's in-situ directives (spec-159 dec-4, spec-196
// dec-2/dec-3), so the tabbed page, the new Spec page's level bar and (t-10) the
// assistant's opening "next step" all read ONE function: changing what blocks a
// phase changes every surface identically. The copy is spec-159's "Rubicon line":
// emphasised entity + "must be …", consecutive same-requirement fragments merged.
import { countUnresolvedDecisions, isSpecNarrativeStale } from '@memex/shared';
import type { Decision, DocStatus, Task } from '../api/types';
import type { AcWithVerification } from '../api/acs';
import { phaseDisplayName } from '../utils/phaseDisplay';

export interface PhaseGateFacts {
  phase: DocStatus;
  decisionCount: number;
  openDecisionCount: number;
  /** Decisions-only narrative staleness (spec-569 t-7 keeps criteria out of this sentence). */
  narrativeStaleFromDecisions: boolean;
  /** Active ACs only. */
  activeAcCount: number;
  unverifiedAcCount: number;
  taskCount: number;
  openTaskCount: number;
}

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

export interface PhaseGate {
  target: DocStatus;
  /** Entities sharing one requirement, in order: "4 Decisions" + "must be resolved". */
  groups: { ems: string[]; rest: string }[];
  tail: string;
}

const pluralise = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** The gate out of the Spec's CURRENT phase, or null when nothing blocks it (or no gate applies). */
export function phaseGate(f: PhaseGateFacts): PhaseGate | null {
  const hasAcs = f.activeAcCount > 0;
  let target: DocStatus;
  let parts: { em: string; rest: string }[];
  let tail = '';
  if (f.phase === 'specify') {
    // spec-196 dec-2: narrative staleness joins only once every decision is resolved.
    const narrativeStale = f.decisionCount > 0 && f.openDecisionCount === 0 && f.narrativeStaleFromDecisions;
    target = 'build';
    parts = [
      ...(f.decisionCount === 0
        ? [{ em: 'Decisions', rest: 'must be created' }]
        : f.openDecisionCount > 0
          ? [{ em: pluralise(f.openDecisionCount, 'Decision'), rest: 'must be resolved' }]
          : []),
      ...(narrativeStale
        ? [{ em: 'The spec narrative', rest: 'must be updated to reflect the resolved decisions' }]
        : []),
      ...(!hasAcs ? [{ em: 'Acceptance Criteria (ACs)', rest: 'must be created' }] : []),
    ];
    if (narrativeStale) tail = ' — use the refresh action to generate the update prompt';
  } else if (f.phase === 'build') {
    target = 'verify';
    parts =
      f.taskCount === 0
        ? [{ em: 'Tasks', rest: 'must be created and completed' }]
        : f.openTaskCount > 0
          ? [{ em: pluralise(f.openTaskCount, 'Task'), rest: 'must be completed (or kicked to Issues)' }]
          : [];
  } else if (f.phase === 'verify') {
    target = 'done';
    parts = !hasAcs
      ? [{ em: 'Acceptance Criteria (ACs)', rest: 'must be created and verified' }]
      : f.unverifiedAcCount > 0
        ? [
            {
              em:
                f.unverifiedAcCount === 1
                  ? '1 Acceptance Criterion (AC)'
                  : `${f.unverifiedAcCount} Acceptance Criteria (ACs)`,
              rest: 'must be verified',
            },
          ]
        : [];
  } else {
    return null;
  }
  if (parts.length === 0) return null;
  const groups: PhaseGate['groups'] = [];
  for (const p of parts) {
    const last = groups[groups.length - 1];
    if (last && last.rest === p.rest) last.ems.push(p.em);
    else groups.push({ ems: [p.em], rest: p.rest });
  }
  return { target, groups, tail };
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
