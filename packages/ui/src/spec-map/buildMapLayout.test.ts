// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import type { AcWithVerification } from '../api/acs';
import type { Decision, Issue, Task } from '../api/types';
import type { SpecLink } from './specViewModel';
import { layoutBuildMap, COLLAPSE_THRESHOLD } from './buildMapLayout';

// spec-578 t-5 — where every item of the build map sits.
const AC = 'mindset-prod/memex-building-itself/specs/spec-578/acs';

const dec = (id: string, seq: number, status = 'resolved') => ({ id, seq, title: id, status }) as Decision;
const ac = (id: string, seq: number, status = 'active', state = 'untested') =>
  ({ ac: { id, seq, status, statement: id }, verificationState: state, tests: [], parents: [] }) as unknown as AcWithVerification;
const task = (id: string, seq: number, status = 'not_started') => ({ id, seq, title: id, status }) as Task;
const issue = (id: string, seq: number, status = 'open') => ({ id, seq, title: id, status }) as Issue;

function input() {
  const decisions = [dec('d2', 2), dec('d1', 1, 'open')];
  const acs = [ac('a3', 3), ac('a1', 1), ac('a2', 2), ac('a4', 4)];
  const tasks = [task('t2', 2), task('t1', 1), task('t3', 3)];
  const issues = [issue('i2', 2), issue('i1', 1)];
  const links: SpecLink[] = [
    { kind: 'decision-ac', from: 'd2', to: 'a1' },
    { kind: 'decision-ac', from: 'd1', to: 'a3' },
    { kind: 'ac-task', from: 'a3', to: 't2' },
    { kind: 'ac-task', from: 'a1', to: 't3' },
    { kind: 'task-issue', from: 't3', to: 'i2' },
  ];
  return { decisions, acs, tasks, issues, links };
}

const ids = (l: ReturnType<typeof layoutBuildMap>) => l.columns.map((c) => c.items.map((i) => i.id));

describe('spec-578 ac-14: every item sits in its kind column, deterministically', () => {
  it('orders decisions by seq, ACs under their decision, tasks by the ACs they serve, issues by their task', () => {
    tagAc(`${AC}/ac-14`);
    expect(ids(layoutBuildMap(input()))).toEqual([
      ['d1', 'd2'],
      // a3 under d1, a1 under d2, then ACs with no decision by seq.
      ['a3', 'a1', 'a2', 'a4'],
      // t2 serves a3 (first), t3 serves a1, t1 serves nothing.
      ['t2', 't3', 't1'],
      // i2 sits with t3; i1 has no task.
      ['i2', 'i1'],
    ]);
  });

  it('the same data in any order gives the same positions', () => {
    tagAc(`${AC}/ac-14`);
    const a = layoutBuildMap(input());
    const shuffled = input();
    shuffled.decisions.reverse();
    shuffled.acs.reverse();
    shuffled.tasks.reverse();
    shuffled.issues.reverse();
    shuffled.links.reverse();
    expect(layoutBuildMap(shuffled)).toEqual(a);
  });
});

describe('spec-578 ac-5: a large Spec stays readable', () => {
  it('folds finished tasks and dealt-with issues into a group once a column is long', () => {
    tagAc(`${AC}/ac-5`);
    const big = input();
    big.tasks = Array.from({ length: 72 }, (_, i) => task(`t${i + 1}`, i + 1, i < 60 ? 'complete' : 'in_progress'));
    big.links = [];
    const layout = layoutBuildMap(big);
    const tasks = layout.columns[2];
    expect(tasks.items.map((i) => i.id)).toEqual(Array.from({ length: 12 }, (_, i) => `t${i + 61}`));
    expect(tasks.folded.map((i) => i.id)).toHaveLength(60);
    expect(tasks.items.length + tasks.folded.length).toBe(72);
  });

  it('a short column folds nothing', () => {
    tagAc(`${AC}/ac-5`);
    const small = input();
    small.tasks = [task('t1', 1, 'complete'), task('t2', 2)];
    const layout = layoutBuildMap(small);
    expect(layout.columns[2].folded).toEqual([]);
    expect(COLLAPSE_THRESHOLD).toBeGreaterThan(2);
  });
});

describe('spec-578 ac-44: an open issue blocks when its severity is high or worse (#765 review M1)', () => {
  // Severity is free text on the record ("low/medium/high/critical"), so the rule reads
  // it case-insensitively and ranks it: critical is never painted milder than high.
  const stateOf = (severity: string | null) => {
    const issues = [{ ...issue('i1', 1), severity } as Issue];
    return layoutBuildMap({ decisions: [], acs: [], tasks: [], issues, links: [] }).columns[3].items[0].state;
  };

  it('high and critical block, whatever their case or padding', () => {
    tagAc(`${AC}/ac-44`);
    for (const s of ['high', 'critical', 'High', ' CRITICAL ']) expect(stateOf(s), s).toBe('blocking');
  });

  it('medium, low, an unknown word and no severity stay in progress', () => {
    tagAc(`${AC}/ac-44`);
    for (const s of ['medium', 'low', 'Low', 'whatever', null]) expect(stateOf(s), String(s)).toBe('active');
  });
});
