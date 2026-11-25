// spec-643: what blocks a Spec from its next phase, as one pure rule every surface reads.
//
// Moved verbatim from the UI's PhaseDirective (spec-578 t-4, ac-29), where the Spec pages
// draw it, so the server can give Getting Started the SAME verdict the spec page shows: an
// onboarding step that says "ready to move to build" while the spec page refuses is the
// drift this module exists to prevent. The UI keeps the input mapping (it owns the AC
// verification view) and the rendering; the facts and the gate live here.

export interface PhaseGateFacts {
  /** The Spec's current phase. Phases outside specify/build/verify have no gate. */
  phase: string;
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

export interface PhaseGate {
  target: 'build' | 'verify' | 'done';
  /** Entities sharing one requirement, in order: "4 Decisions" + "must be resolved". */
  groups: { ems: string[]; rest: string }[];
  tail: string;
}

const pluralise = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** The gate out of the Spec's CURRENT phase, or null when nothing blocks it (or no gate applies). */
export function phaseGate(f: PhaseGateFacts): PhaseGate | null {
  const hasAcs = f.activeAcCount > 0;
  let target: PhaseGate['target'];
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

