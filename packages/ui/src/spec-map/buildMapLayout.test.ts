// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import type { AcWithVerification } from '../api/acs';
import type { Decision, Issue, Task } from '../api/types';
import { groupBuildItems } from './buildMapLayout';

// spec-645 — the Build view's four groups: Tasks, ACs, Decisions, Issues; open items
// first (most urgent first), settled ones kept apart to fold.
const AC = 'mindset-prod/memex-building-itself/specs/spec-645/acs';

const dec = (id: string, seq: number, status = 'resolved') => ({ id, seq, title: id, status }) as Decision;
const ac = (id: string, seq: number, state = 'untested', status = 'active') =>
  ({ ac: { id, seq, status, statement: id }, verificationState: state, tests: [], parents: [] }) as unknown as AcWithVerification;
const task = (id: string, seq: number, status = 'not_started', blocked = false) => ({ id, seq, title: id, status, blocked }) as Task;
const issue = (id: string, seq: number, status = 'open', severity?: string) => ({ id, seq, title: id, status, severity }) as Issue;

function input() {
  return {
    decisions: [dec('d2', 2), dec('d1', 1, 'open'), dec('d3', 3, 'rejected'), dec('d4', 4, 'candidate')],
    acs: [ac('a3', 3, 'verified'), ac('a1', 1), ac('a2', 2, 'failing'), ac('a4', 4, 'untested', 'superseded'), ac('a5', 5, 'stale')],
    tasks: [task('t2', 2, 'in_progress'), task('t1', 1, 'complete'), task('t3', 3, 'not_started', true), task('t4', 4)],
    issues: [issue('i2', 2, 'resolved'), issue('i1', 1, 'open'), issue('i3', 3, 'open', 'High'), issue('i4', 4, 'wont_fix')],
  };
}

const shape = (groups: ReturnType<typeof groupBuildItems>) =>
  groups.map((g) => ({ kind: g.kind, open: g.open.map((i) => i.id), settled: g.settled.map((i) => i.id) }));

describe('spec-645 ac-3: four groups, open first, settled folded', () => {
  it('lists Tasks, Acceptance criteria, Decisions, Issues — open items most urgent first, settled apart', () => {
    tagAc(`${AC}/ac-3`);
    expect(shape(groupBuildItems(input()))).toEqual([
      // blocked (blocking) → in progress (active) → not started (pending); complete settled.
      { kind: 'task', open: ['t3', 't2', 't4'], settled: ['t1'] },
      // failing (blocking) → stale (active) → untested (pending); verified and superseded settled.
      { kind: 'ac', open: ['a2', 'a5', 'a1'], settled: ['a3', 'a4'] },
      // open (active) → candidate (pending); resolved and rejected settled.
      { kind: 'decision', open: ['d1', 'd4'], settled: ['d2', 'd3'] },
      // high-severity open (blocking) → open (active); resolved and won't fix settled.
      { kind: 'issue', open: ['i3', 'i1'], settled: ['i2', 'i4'] },
    ]);
  });

  it('the same data in any order gives the same groups', () => {
    tagAc(`${AC}/ac-3`);
    const a = input();
    const b = { decisions: [...a.decisions].reverse(), acs: [...a.acs].reverse(), tasks: [...a.tasks].reverse(), issues: [...a.issues].reverse() };
    expect(shape(groupBuildItems(b))).toEqual(shape(groupBuildItems(a)));
  });

  it('every item carries its state in words beside its state, never colour alone', () => {
    tagAc(`${AC}/ac-3`);
    const all = groupBuildItems(input()).flatMap((g) => [...g.open, ...g.settled]);
    const label = (id: string) => all.find((i) => i.id === id)!.stateLabel;
    expect(label('t3')).toBe('Blocked');
    expect(label('a2')).toBe('Failing');
    expect(label('a4')).toBe('Superseded');
    expect(label('d4')).toBe('Candidate');
    expect(label('i3')).toBe('Open · High');
    expect(label('i4')).toBe("Won't fix");
  });
});
