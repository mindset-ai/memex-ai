// spec-page review fixes — what the job panel counts, read from a Spec's state.
import { describe, expect, it } from 'vitest';
import type { AcWithVerification } from '../api/acs';
import type { Comment, Decision } from '../api/types';
import type { SpecViewModel } from '../spec-map/specViewModel';
import { attentionFor, discussionComments, jobFor } from './job';

const dec = (id: string, seq: number, status: Decision['status']): Decision =>
  ({ id, seq, status, title: `Decision ${seq}`, createdAt: '2026-11-01T00:00:00Z', resolvedAt: status === 'resolved' ? '2026-11-02T00:00:00Z' : null }) as unknown as Decision;

const ac = (id: string, seq: number, status: 'active' | 'superseded', state: AcWithVerification['verificationState'] = 'untested'): AcWithVerification =>
  ({ ac: { id, seq, status, statement: `Criterion ${seq}`, updatedAt: '2026-11-01T00:00:00Z', statementChangedAt: null }, verificationState: state }) as unknown as AcWithVerification;

const comment = (id: string, on: { decisionId?: string; acId?: string; sectionId?: string }): Comment =>
  ({ id, seq: 1, sectionId: on.sectionId ?? null, decisionId: on.decisionId ?? null, taskId: null, content: 'A thought', resolvedAt: null, createdAt: '2026-11-03T00:00:00Z' }) as unknown as Comment;

function model(over: Partial<SpecViewModel> & { status?: string } = {}): SpecViewModel {
  const { status = 'specify', ...rest } = over;
  return {
    doc: { id: 'doc', handle: 'spec-1', title: 'T', status, narrativeLastConsolidatedAt: '2026-12-01T00:00:00Z' } as unknown as SpecViewModel['doc'],
    sections: [{ id: 's1', seq: 1 }] as unknown as SpecViewModel['sections'],
    qaReports: [],
    decisions: [],
    acs: [],
    tasks: [],
    issues: [],
    commentsByItemId: new Map(),
    links: [],
    ...rest,
  };
}

describe('comments the page can show are the only ones that count (review item 3)', () => {
  it('a comment on a rejected decision or a superseded criterion is neither waiting nor blocking', () => {
    const m = model({
      decisions: [dec('d1', 1, 'resolved'), dec('d2', 2, 'rejected')],
      acs: [ac('a1', 1, 'active'), ac('a2', 2, 'superseded')],
      commentsByItemId: new Map([
        ['d2', [comment('c-on-rejected', { decisionId: 'd2' })]],
        ['a2', [comment('c-on-superseded', { acId: 'a2' })]],
      ]),
    });
    expect(discussionComments(m)).toEqual([]);
    const job = jobFor(m);
    expect(job.steps[1].state).toBe('done');
    expect(job.readyToMove).toBe(true);
  });

  it('a comment on a live section still waits on you', () => {
    const m = model({
      decisions: [dec('d1', 1, 'resolved')],
      acs: [ac('a1', 1, 'active')],
      commentsByItemId: new Map([['s1', [comment('c-on-section', { sectionId: 's1' })]]]),
    });
    expect(discussionComments(m).map((c) => c.id)).toEqual(['c-on-section']);
    expect(jobFor(m).readyToMove).toBe(false);
  });
});

describe('no sign-off without criteria (review item 5)', () => {
  it('a Verify Spec with no criteria and a QA report offers no sign-off, and says why', () => {
    const m = model({ status: 'verify', qaReports: [{ id: 'q1', seq: 9 }] as unknown as SpecViewModel['qaReports'] });
    const job = jobFor(m);
    expect(job.steps.some((s) => s.state === 'you')).toBe(false);
    expect(job.steps[0]).toMatchObject({ state: 'todo', title: 'Every criterion passing' });
    expect(job.steps[0].detail).not.toMatch(/All 0/);
    const chips = attentionFor(m).map((a) => a.text);
    expect(chips).not.toContain('Waiting for your sign-off');
    expect(chips).toContain('No acceptance criteria yet');
  });

  it('with every criterion passing and a QA report, sign-off is offered', () => {
    const m = model({ status: 'verify', acs: [ac('a1', 1, 'active', 'verified')], qaReports: [{ id: 'q1', seq: 9 }] as unknown as SpecViewModel['qaReports'] });
    expect(jobFor(m).steps.some((s) => s.state === 'you')).toBe(true);
    expect(attentionFor(m).map((a) => a.text)).toContain('Waiting for your sign-off');
  });
});

describe('rejected decisions are left out of the Specify steps, as everywhere else (review item 8)', () => {
  it('counts only decisions that are not rejected', () => {
    const m = model({ decisions: [dec('d1', 1, 'resolved'), dec('d2', 2, 'rejected'), dec('d3', 3, 'open')] });
    const [step1, step2] = jobFor(m).steps;
    expect(step1.detail).toMatch(/^2 decisions so far/);
    expect(step2.detail).toMatch(/1 of 2 decisions unresolved/);
  });
});
