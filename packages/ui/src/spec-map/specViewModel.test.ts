import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';
import type { AcWithVerification } from '../api/acs';
import type { Decision, DocCommentsResult, DocSection, DocWithGraph, Issue, Task } from '../api/types';

// spec-578 t-3 — the Spec view model: one assembly of everything the new Spec page
// shows, and every link between items, read from data and never from prose.
const AC = 'mindset-prod/memex-building-itself/specs/spec-578/acs';

const api = vi.hoisted(() => ({
  fetchDoc: vi.fn(),
  fetchAcsForBrief: vi.fn(),
  fetchIssues: vi.fn(),
  fetchDocComments: vi.fn(),
  // spec-660: the assets read, a fifth part (empty unless a test says otherwise).
  fetchAssets: vi.fn(async () => [] as unknown[]),
}));
vi.mock('../api/assets', () => ({ fetchAssets: api.fetchAssets }));
vi.mock('../api/docs', () => ({ fetchDoc: api.fetchDoc }));
vi.mock('../api/acs', () => ({ fetchAcsForBrief: api.fetchAcsForBrief }));
vi.mock('../api/issues', () => ({ fetchIssues: api.fetchIssues }));
vi.mock('../api/comments', () => ({ fetchDocComments: api.fetchDocComments }));
// spec-578 t-11: the hook's live subscription, captured so a test can play the stream.
const stream = vi.hoisted(() => ({ docId: null as string | null, onEvent: null as null | ((c: { entity: string }[] | null) => void) }));
vi.mock('../hooks/useDocChangeStream', () => ({
  useDocChangeStream: (docId: string | null, onEvent: (c: { entity: string }[] | null) => void) => {
    stream.docId = docId;
    stream.onEvent = onEvent;
  },
}));

import { buildSpecViewModel, useSpecViewModel } from './specViewModel';

const section = (id: string, seq: number, sectionType = `s${seq}`): DocSection =>
  ({ id, seq, sectionType, title: sectionType, content: '', createdAt: '', updatedAt: '' });
const decision = (id: string, seq: number): Decision =>
  ({ id, seq, docId: 'doc', title: id, status: 'resolved' } as Decision);
const task = (id: string, seq: number, extra: Partial<Task> = {}): Task =>
  ({ id, seq, docId: 'doc', title: id, description: '', acceptanceCriteria: [], blockedByTasks: [],
     blockedByDecisions: [], status: 'not_started', blocked: false, servesAcIds: [], servesAcSeqs: [],
     dependsOnTaskIds: [], ...extra } as Task);
const ac = (
  id: string,
  seq: number,
  parents: AcWithVerification['parents'],
  extra: Partial<AcWithVerification> = {},
): AcWithVerification =>
  ({ ac: { id, seq, status: 'active', kind: 'implementation', statement: id }, canonicalRef: id,
     tests: [], verificationState: 'untested', daysSinceLastRun: null, parents,
     supersession: null, ...extra } as AcWithVerification);
const issue = (id: string, seq: number, satisfyingTaskId: string | null): Issue =>
  ({ id, seq, docId: 'doc', title: id, status: 'open', satisfyingTaskId } as Issue);

function fixture() {
  const doc = {
    id: 'doc', handle: 'spec-1', status: 'build',
    sections: [section('sec-2', 2), section('qa', 3, 'qa_report'), section('sec-1', 1)],
    decisions: [decision('d1', 1), decision('d2', 2)],
    // t2 depends on t1; t2's prose names ac-1 but no stored link exists.
    tasks: [
      task('t1', 1),
      task('t2', 2, { description: 'Verifies: ac-1', blockedByTasks: [task('t1', 1)], dependsOnTaskIds: ['t1'] }),
      // t3 depended on t1 and t1 is finished: blockedByTasks is empty, the dependency is not.
      task('t3', 3, { blockedByTasks: [], dependsOnTaskIds: ['t1'], servesAcIds: ['a3'] }),
    ],
  } as unknown as DocWithGraph;
  const acs = [
    ac('a1', 1, [{ kind: 'decision', id: 'd1' }]),
    ac('a2', 2, [{ kind: 'decision', id: 'd1' }, { kind: 'decision', id: 'd2' }], {
      ac: { id: 'a2', seq: 2, status: 'superseded' } as AcWithVerification['ac'],
      supersession: { byDecisionId: 'd2', successorAcId: 'a3' },
    }),
    ac('a3', 3, [{ kind: 'decision', id: 'd2' }]),
    ac('a4', 4, [{ kind: 'brief', id: 'doc' }]),
  ];
  const issues = [issue('i1', 1, 't2'), issue('i2', 2, null)];
  const comments: DocCommentsResult = {
    sections: [{ section: section('sec-1', 1), comments: [{ id: 'c1' } as never] }],
    decisions: [{ decision: decision('d1', 1), comments: [{ id: 'c2' } as never] }],
    tasks: [],
  };
  return { doc, acs, issues, comments };
}

describe('spec-578 ac-16: decision→AC links come from data', () => {
  it('links every AC to each decision parent it records, and nothing from prose', () => {
    tagAc(`${AC}/ac-16`);
    const vm = buildSpecViewModel(fixture());
    const decisionAc = vm.links.filter((l) => l.kind === 'decision-ac');
    expect(decisionAc).toEqual([
      { kind: 'decision-ac', from: 'd1', to: 'a1' },
      { kind: 'decision-ac', from: 'd1', to: 'a2' },
      { kind: 'decision-ac', from: 'd2', to: 'a2' },
      { kind: 'decision-ac', from: 'd2', to: 'a3' },
    ]);
    // A Spec-level parent is not a decision link.
    expect(decisionAc.some((l) => l.to === 'a4')).toBe(false);
  });
});

describe('spec-578 ac-40: AC→task links come from the stored link, never from prose', () => {
  it('only the recorded servesAcIds link is drawn; "Verifies: ac-1" in t2 is ignored', () => {
    tagAc(`${AC}/ac-40`);
    const vm = buildSpecViewModel(fixture());
    expect(vm.links.filter((l) => l.kind === 'ac-task')).toEqual([{ kind: 'ac-task', from: 'a3', to: 't3' }]);
  });
});

describe('spec-578 t-3: the other links the map draws', () => {
  it('draws supersession from the read field, dependency from blockers, issue→task from the issue', () => {
    const vm = buildSpecViewModel(fixture());
    expect(vm.links.filter((l) => l.kind !== 'decision-ac' && l.kind !== 'ac-task')).toEqual([
      { kind: 'ac-supersession', from: 'a2', to: 'a3' },
      { kind: 'task-dependency', from: 't1', to: 't2' },
      // A finished dependency is still a relationship (spec-578 c-8).
      { kind: 'task-dependency', from: 't1', to: 't3' },
      { kind: 'task-issue', from: 't2', to: 'i1' },
    ]);
  });

  it('a link whose end is not on this Spec is dropped rather than drawn to nowhere', () => {
    const f = fixture();
    f.issues = [issue('i9', 9, 'task-from-another-spec')];
    expect(buildSpecViewModel(f).links.some((l) => l.kind === 'task-issue')).toBe(false);
  });
});

describe('spec-578 t-3: sections, QA reports and comments', () => {
  it('orders narrative sections, separates QA reports, and indexes comments by item', () => {
    const vm = buildSpecViewModel(fixture());
    expect(vm.sections.map((s) => s.id)).toEqual(['sec-1', 'sec-2']);
    expect(vm.qaReports.map((s) => s.id)).toEqual(['qa']);
    expect(vm.commentsByItemId.get('sec-1')?.map((c) => c.id)).toEqual(['c1']);
    expect(vm.commentsByItemId.get('d1')?.map((c) => c.id)).toEqual(['c2']);
    expect(vm.commentsByItemId.get('t1')).toBeUndefined();
  });
});

describe('spec-578 t-3: the hook loads a Spec in a bounded number of requests', () => {
  beforeEach(() => {
    const f = fixture();
    api.fetchDoc.mockReset().mockResolvedValue(f.doc);
    api.fetchAcsForBrief.mockReset().mockResolvedValue(f.acs);
    api.fetchIssues.mockReset().mockResolvedValue(f.issues);
    api.fetchDocComments.mockReset().mockResolvedValue(f.comments);
  });

  it('makes exactly four reads, whatever the size of the Spec, and assembles them', async () => {
    const { result } = renderHook(() => useSpecViewModel('spec-1'));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(api.fetchDoc).toHaveBeenCalledTimes(1);
    expect(api.fetchAcsForBrief).toHaveBeenCalledTimes(1);
    expect(api.fetchIssues).toHaveBeenCalledTimes(1);
    expect(api.fetchDocComments).toHaveBeenCalledTimes(1);
    if (result.current.status !== 'ready') throw new Error('not ready');
    expect(result.current.model.links.length).toBeGreaterThan(0);
  });

  it('keeps the first read\'s catch-up when React StrictMode discards that read (spec-448)', async () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-448/acs/ac-40');
    const base = (await api.fetchDoc()) as DocWithGraph;
    api.fetchDoc
      .mockReset()
      .mockResolvedValueOnce({ ...base, catchUp: { hasCatchUp: true, fromVersion: 1 } })
      .mockResolvedValue({ ...base, catchUp: { hasCatchUp: false } });
    const { result } = renderHook(() => useSpecViewModel('spec-1'), { reactStrictMode: true });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(api.fetchDoc).toHaveBeenCalledTimes(2);
    if (result.current.status !== 'ready') throw new Error('not ready');
    expect(result.current.model.doc.catchUp).toEqual({ hasCatchUp: true, fromVersion: 1 });
  });

  it('asks for all five parts at once, by the handle, without waiting for the doc', async () => {
    // A doc read that has not answered yet: the page used to wait for it to learn the
    // Spec's UUID, a whole extra request round on every load.
    api.fetchDoc.mockReset().mockReturnValue(new Promise(() => {}));
    renderHook(() => useSpecViewModel('spec-1'));
    await waitFor(() => expect(api.fetchDocComments).toHaveBeenCalledTimes(1));
    expect(api.fetchDoc).toHaveBeenCalledWith('spec-1');
    expect(api.fetchAcsForBrief).toHaveBeenCalledWith('spec-1');
    expect(api.fetchIssues).toHaveBeenCalledWith('spec-1');
    expect(api.fetchAssets).toHaveBeenCalledWith('spec-1');
    expect(api.fetchDocComments).toHaveBeenCalledWith('spec-1');
  });

  it("reports an unknown Spec as the doc read's not-found, even when another read fails first", async () => {
    const { NotFoundError } = await import('../api/errors');
    api.fetchAcsForBrief.mockRejectedValue(new Error('Failed to fetch ACs: 404'));
    api.fetchDoc.mockReset().mockImplementation(
      () => new Promise((_, reject) => setTimeout(() => reject(new NotFoundError('Document spec-1 not found')), 20)),
    );
    const { result } = renderHook(() => useSpecViewModel('spec-1'));
    await waitFor(() => expect(result.current.status).toBe('error'));
    if (result.current.status !== 'error') throw new Error('not an error');
    expect(result.current.error).toBeInstanceOf(NotFoundError);
  });

  it('reports a failed read as an error instead of rendering a half-built Spec', async () => {
    api.fetchIssues.mockRejectedValue(new Error('boom'));
    const { result } = renderHook(() => useSpecViewModel('spec-1'));
    await waitFor(() => expect(result.current.status).toBe('error'));
  });
});

describe('spec-578 ac-9: the page follows changes made elsewhere, refetching only what changed', () => {
  const calls = () => [api.fetchDoc, api.fetchAcsForBrief, api.fetchIssues, api.fetchDocComments].map((f) => f.mock.calls.length);
  beforeEach(() => {
    const f = fixture();
    api.fetchDoc.mockReset().mockResolvedValue(f.doc);
    api.fetchAcsForBrief.mockReset().mockResolvedValue(f.acs);
    api.fetchIssues.mockReset().mockResolvedValue(f.issues);
    api.fetchDocComments.mockReset().mockResolvedValue(f.comments);
    stream.docId = null;
    stream.onEvent = null;
  });

  async function loaded() {
    const view = renderHook(() => useSpecViewModel('spec-1'));
    await waitFor(() => expect(view.result.current.status).toBe('ready'));
    return view;
  }
  async function play(changes: { entity: string }[] | null) {
    await act(async () => {
      stream.onEvent!(changes);
    });
  }

  it('spec-660: an asset change re-reads the assets only', async () => {
    tagAc('mindset-prod/memex-building-itself/specs/spec-660/acs/ac-15');
    await loaded();
    const before = calls();
    const assetReads = api.fetchAssets.mock.calls.length;
    await play([{ entity: 'asset' }]);
    await waitFor(() => expect(api.fetchAssets.mock.calls.length).toBe(assetReads + 1));
    expect(calls()).toEqual(before);
  });

  it("subscribes to the Spec's own change stream once it is loaded", async () => {
    tagAc(`${AC}/ac-9`);
    await loaded();
    expect(stream.docId).toBe(fixture().doc.id);
  });

  it('an issue change re-reads the issues only, and the model shows the new one', async () => {
    tagAc(`${AC}/ac-9`);
    const { result } = await loaded();
    const added = { id: 'i-new', seq: 99, title: 'From MCP', status: 'open' } as Issue;
    api.fetchIssues.mockResolvedValue([...fixture().issues, added]);
    await play([{ entity: 'issue' }]);
    await waitFor(() => {
      if (result.current.status !== 'ready') throw new Error('not ready');
      expect(result.current.model.issues.map((i) => i.id)).toContain('i-new');
    });
    expect(calls()).toEqual([1, 1, 2, 1]);
  });

  it.each([
    [['section'], [2, 1, 1, 1]],
    [['decision', 'dependency'], [2, 1, 1, 1]],
    [['task'], [2, 2, 1, 1]],
    [['ac'], [2, 2, 1, 1]],
    [['test_event', 'ac_parent_link'], [1, 2, 1, 1]],
    [['comment'], [1, 2, 1, 2]],
  ])('%j re-reads exactly the parts it feeds', async (entities, expected) => {
    tagAc(`${AC}/ac-9`);
    await loaded();
    await play(entities.map((entity) => ({ entity })));
    await waitFor(() => expect(calls()).toEqual(expected));
  });

  it('a supersession accepted elsewhere drops the AC→task link it retired (#760 review M1)', async () => {
    tagAc(`${AC}/ac-9`);
    const { result } = await loaded();
    const hasLink = () =>
      result.current.status === 'ready' &&
      result.current.model.links.some((l) => l.kind === 'ac-task' && l.from === 'a3' && l.to === 't3');
    expect(hasLink()).toBe(true);
    // The server's view after the accept: a3 superseded, and t3's served ACs (active
    // only, read with the doc) no longer list it.
    const f = fixture();
    api.fetchDoc.mockResolvedValue({
      ...f.doc,
      tasks: f.doc.tasks.map((t) => (t.id === 't3' ? { ...t, servesAcIds: [] } : t)),
    });
    api.fetchAcsForBrief.mockResolvedValue(
      f.acs.map((a) => (a.ac.id === 'a3' ? { ...a, ac: { ...a.ac, status: 'superseded' } } : a)),
    );
    // Exactly what accepting a supersession emits (ac-supersession.ts): ac + comment.
    await play([{ entity: 'ac' }, { entity: 'comment' }]);
    await waitFor(() => expect(hasLink()).toBe(false));
  });

  it('an unknown change, or a reconnect, re-reads everything', async () => {
    tagAc(`${AC}/ac-9`);
    await loaded();
    await play(null);
    await waitFor(() => expect(calls()).toEqual([2, 2, 2, 2]));
    await play([{ entity: 'something_new' }]);
    await waitFor(() => expect(calls()).toEqual([3, 3, 3, 3]));
  });

  it('a failed refresh keeps the Spec on screen instead of an error', async () => {
    tagAc(`${AC}/ac-9`);
    const { result } = await loaded();
    api.fetchIssues.mockRejectedValue(new Error('network'));
    await play([{ entity: 'issue' }]);
    await waitFor(() => expect(api.fetchIssues).toHaveBeenCalledTimes(2));
    expect(result.current.status).toBe('ready');
  });
});

