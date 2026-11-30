// spec-590 t-16 — a milestone detail as the REST read returns it, for the milestone
// page's tests. Made-up people and teams only (std-31).

import type {
  MilestoneDetail,
  MilestoneDoneView,
  MilestonePerson,
  MilestoneSignOffView,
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
    // spec-592: not paused.
    pausedAt: null,
    // spec-591 t-22: no pause of its own to show.
    pause: null,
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
    // spec-599: live.
    archived: null,
    owner: person('u-ada', 'Ada Quill'),
    assignees: [person('u-bo', 'Bo Tamsin')],
    tag: { id: 'tag-4', scope: 'milestone', value: 'spring-launch' },
    statusText: 'Ready to start',
    sections: [],
    references: [],
    revision: 0,
    acs: [],
    // spec-608: no removed milestone ACs.
    removedAcs: [],
    specs: [memberSpec(11, 'specify'), memberSpec(12, 'specify')],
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
    // spec-592 / spec-593 (the joint build's t-1): not paused, nothing needs a reason.
    paused: null,
    unpausedSpecs: [],
    pendingReasonCount: 0,
    ...overrides,
  };
}

/** spec-591: a Sign off view with everything settled, as the REST read returns it. */
export function milestoneSignOff(overrides: Partial<MilestoneSignOffView> = {}): MilestoneSignOffView {
  return {
    leftovers: [],
    outOfScope: [],
    issues: [],
    nothingLeftText: 'All Specs are Done.',
    markDone: { ready: true, specsNotDone: 0, acsNotAccepted: 0, openIssues: 0, blockers: [] },
    deliveredText: "Delivered 0 · 0 won't do · 0 moved",
    callout: { title: 'Ready.', body: 'Every Spec is Done and every milestone AC is accepted.', advisory: null },
    ...overrides,
  };
}

/** spec-591: a Done view (the frozen record and its words), as the REST read returns it. */
export function milestoneDone(overrides: Partial<MilestoneDoneView> = {}): MilestoneDoneView {
  const doneAt = '2026-10-24T09:00:00.000Z';
  return {
    doneAt,
    record: {
      doneAt,
      originalPlan: { targetDate: '2026-10-30', specs: [{ id: 'spec-id-11', handle: 'spec-11' }], acs: [] },
      delivered: [],
      doneBeforeStart: [],
      wontDo: [],
      moved: [],
      removed: [],
      archivedElsewhere: [],
      issues: { settled: [], open: [] },
      acs: [],
      owner: 'Ada Quill',
      assignees: ['Bo Tamsin'],
      targetDate: '2026-10-30',
      time: { elapsedDays: 14, activeDays: 14, reopenCount: 0 },
    },
    headline: 'Spring launch delivered 24 Oct 2026, 6 days before target',
    subline: "Original plan 1 · added 0 · delivered 1 · 0 won't do · 0 moved",
    rows: { timeline: [], scope: [], descoped: [], issues: [], acceptance: [], people: [] },
    whatHappensNow:
      'This milestone is on the Done tab of the Milestones page. Its tag stays on its Specs, so the board filter and this record keep working.',
    sinceDone: { reopened: [], raised: [], total: 0, text: null },
    ...overrides,
  };
}
