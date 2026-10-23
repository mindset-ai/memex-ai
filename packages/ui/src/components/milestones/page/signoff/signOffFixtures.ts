// spec-591 t-11 — Sign off rows as the REST read returns them, for the Sign off view's
// tests: a leftover Spec, an Out of scope Spec and an issue. Made-up names only (std-31).
// Every word is the server's (services/milestones/text.ts), copied here as it sends them.

import type {
  MilestoneLeftoverSpec,
  MilestoneOutOfScopeSpec,
  MilestoneSignOffIssue,
} from '../../../../api/milestones';

export function leftover(n: number, phase: MilestoneLeftoverSpec['phase'], overrides: Partial<MilestoneLeftoverSpec> = {}): MilestoneLeftoverSpec {
  return {
    id: `spec-id-${n}`,
    handle: `spec-${n}`,
    title: `Spec title ${n}`,
    phase,
    boardKey: `a${n}`,
    paused: null,
    detail: phase === 'verify' ? 'Waiting on verify' : null,
    ...overrides,
  };
}

export const PAUSE = {
  byName: 'Bo Tamsin',
  at: '2026-10-20T09:00:00.000Z',
  reason: 'Waiting on the partner sandbox',
  text: 'paused by Bo Tamsin, 20 Oct: Waiting on the partner sandbox',
};

export function outOfScope(n: number, kind: MilestoneOutOfScopeSpec['kind'], overrides: Partial<MilestoneOutOfScopeSpec> = {}): MilestoneOutOfScopeSpec {
  const text = {
    wont_do: "Won't do: Not needed for launch",
    archived: 'Archived by Ada Quill: Folded into spec-3',
    moved: 'Moved to ms-7: Follows launch',
    removed: 'Removed: Not this release',
  }[kind];
  return {
    id: `spec-id-${n}`,
    handle: `spec-${n}`,
    title: `Spec title ${n}`,
    kind,
    reason: 'a reason',
    by: kind === 'archived' || kind === 'removed' ? 'Ada Quill' : null,
    toMilestone: kind === 'moved' ? 'ms-7' : null,
    text,
    ...overrides,
  };
}

export function signOffIssue(
  n: number,
  onSpec: string,
  phase: MilestoneSignOffIssue['onSpecPhase'],
  overrides: Partial<MilestoneSignOffIssue> = {},
): MilestoneSignOffIssue {
  return {
    id: `issue-id-${onSpec}-${n}`,
    issue: `issue-${n}`,
    title: `Issue title ${n}`,
    type: 'bug',
    onSpec,
    onSpecPhase: phase,
    state: 'open',
    reason: null,
    task: null,
    spec: null,
    toMilestone: null,
    detail: `on ${onSpec} · bug`,
    stateText: 'Open',
    ...overrides,
  };
}
