// spec-590 t-16 — a milestone detail as the REST read returns it, for the milestone
// page's tests. Made-up people and teams only (std-31).

import type {
  MilestoneDetail,
  MilestonePerson,
  MilestoneSpecView,
} from '../api/milestones';

export const person = (userId: string, name: string): MilestonePerson => ({
  userId,
  name,
  avatarLabel: null,
  avatarColor: null,
});

export function memberSpec(
  n: number,
  phase: MilestoneSpecView['phase'],
  overrides: Partial<MilestoneSpecView> = {},
): MilestoneSpecView {
  return {
    id: `spec-id-${n}`,
    handle: `spec-${n}`,
    title: `Spec title ${n}`,
    phase,
    boardKey: `a${n}`,
    doneBeforeStart: false,
    note: null,
    ...overrides,
  };
}

export function milestoneDetail(overrides: Partial<MilestoneDetail> = {}): MilestoneDetail {
  return {
    id: 'id-4',
    handle: 'ms-4',
    title: 'Spring launch',
    rankKey: 'a4',
    stage: 'plan',
    targetDate: '2026-10-30',
    targetLabel: 'Due 30 Oct',
    startedAt: null,
    archivedAt: null,
    owner: person('u-ada', 'Ada Quill'),
    assignees: [person('u-bo', 'Bo Tamsin')],
    tag: { id: 'tag-4', scope: 'milestone', value: 'spring-launch' },
    statusText: 'Ready to start',
    sections: [],
    references: [],
    acs: [],
    specs: [memberSpec(11, 'draft'), memberSpec(12, 'specify')],
    originalPlan: null,
    facts: {
      specsDone: {
        done: 0,
        total: 2,
        doneEarlier: 0,
        inVerify: 0,
        inBuild: 0,
        notStarted: 2,
        text: '0/2',
        breakdown: '2 not started',
      },
      acsAccepted: { accepted: 0, total: 0, text: '0/0' },
      scope: null,
      target: { targetDate: '2026-10-30', daysToTarget: 9, daysText: '9 days to target', label: 'Due 30 Oct' },
    },
    planWarning: null,
    startBlockers: [],
    history: { events: [], total: 0, remaining: 0 },
    // spec-591: the Done date and the Sign off / Done views, unset before Sign off.
    doneAt: null,
    time: null,
    signOff: null,
    done: null,
    ...overrides,
  };
}
