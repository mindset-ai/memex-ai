import { describe, it, expect, vi, beforeEach } from 'vitest';
import { StrictMode, useEffect, useState } from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';
import type { AcWithVerification } from '../api/acs';
import type { Decision } from '../api/types';
import type { SpecViewModel } from './specViewModel';
const chat = vi.hoisted(() => ({ addContextChip: vi.fn() }));
vi.mock('../components/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', name: 'Tester' }, token: null }) }));
vi.mock('../components/ChatContext', () => ({ useChat: () => chat }));
const api = vi.hoisted(() => ({
  fetchAcTestMatrix: vi.fn(async () => []),
  fetchPlanReadiness: vi.fn(async (ids: string[] = []) =>
    ids.map((taskId) => ({ taskId, executionPlanDocId: 'plan-1', planStatus: 'approved', readinessContent: null }))),
}));
const left = vi.hoisted(() => ({ showTab: vi.fn() }));
vi.mock('../components/LeftColumn', async (orig) => {
  const real = await orig<typeof import('../components/LeftColumn')>();
  return { ...real, useLeftColumn: () => ({ ...real.useLeftColumn(), showTab: left.showTab }) };
});
vi.mock('../api/client', async (orig) => ({ ...(await orig<typeof import('../api/client')>()), ...api }));
import { ItemContent } from './ItemContent';
import { ItemActions, type ActionTarget } from './ItemActions';
import type { Task } from '../api/types';

// spec-578 t-15 (ac-47) — the Detail panel shows a decision's full content, as the tabbed
// DecisionPanel does: context, options with trade-offs (the chosen one marked), the
// resolution, the ACs it spawned with their state, and its facet pills.
const AC47 = 'mindset-prod/memex-building-itself/specs/spec-578/acs/ac-47';

const options = [
  { label: 'Redis', trade_offs: 'Fast, but *extra* infrastructure.' },
  { label: 'In-memory', trade_offs: 'Simple, lost on restart.\n\n- no extra service\n- cold on deploy' },
];
const dec = (id: string, seq: number, status: Decision['status'], extra: Partial<Decision> = {}) =>
  ({
    id, seq, status, title: `Decision ${seq}`, options, chosenOptionIndex: null, resolution: null,
    context: `Why we **need** a cache, ${id}.`, facetKeys: ['performance'], createdAt: '2026-09-01T00:00:00Z', resolvedAt: null,
    ...extra,
  }) as unknown as Decision;
const spawned = {
  ac: { id: 'a1', seq: 1, status: 'active', statement: 'Reads stay under 50ms' },
  verificationState: 'verified', tests: [{}], parents: [{ kind: 'decision', id: 'd2' }], supersession: null,
} as unknown as AcWithVerification;

function model(): SpecViewModel {
  return {
    doc: { id: 'doc', handle: 'spec-7', status: 'build', gateOverrides: 0, reopens: 0 } as unknown as SpecViewModel['doc'],
    sections: [], qaReports: [],
    decisions: [
      dec('d1', 1, 'open'),
      dec('d2', 2, 'resolved', { chosenOptionIndex: 1, resolution: 'Go **in-memory** for v1.', resolvedAt: '2026-09-05T00:00:00Z' }),
      dec('d3', 3, 'candidate'),
    ],
    acs: [spawned], tasks: [], issues: [],
    links: [{ kind: 'decision-ac', from: 'd2', to: 'a1' }],
    commentsByItemId: new Map(),
  };
}

/** An item's detail as the Spec page shows it (spec-page/ItemDetails): ItemContent and,
 *  for a writer, ItemActions, in a region named by the item's handle. A link to another
 *  item (a spawned AC, a blocker, an origin decision) opens that item's detail, as the
 *  page's openItem does. */
function handleOf(m: SpecViewModel, id: string): string | undefined {
  const d = m.decisions.find((x) => x.id === id);
  if (d) return `dec-${d.seq}`;
  const a = m.acs.find((x) => x.ac.id === id);
  if (a) return `ac-${a.ac.seq}`;
  const t = m.tasks.find((x) => x.id === id);
  if (t) return `t-${t.seq}`;
  const i = m.issues.find((x) => x.id === id);
  return i ? `issue-${i.seq}` : undefined;
}

function targetOf(m: SpecViewModel, handle: string): ActionTarget {
  const [kind, n] = [handle.replace(/-\d+$/, ''), Number(handle.replace(/^\D+-/, ''))];
  if (kind === 'dec') return { kind: 'decision', decision: m.decisions.find((x) => x.seq === n)! };
  if (kind === 'ac') return { kind: 'ac', row: m.acs.find((x) => x.ac.seq === n)! };
  if (kind === 't') return { kind: 'task', task: m.tasks.find((x) => x.seq === n)! };
  return { kind: 'issue', issue: m.issues.find((x) => x.seq === n)! };
}

function Detail({ model: m, start, canWrite = false }: { model: SpecViewModel; start: string; canWrite?: boolean }) {
  const [handle, setHandle] = useState(start);
  // A new `start` moves this same panel to another item, as a reused panel would.
  useEffect(() => setHandle(start), [start]);
  const target = targetOf(m, handle);
  return (
    // Keyed by item, as the page renders it: each item's detail is its own panel.
    <section key={handle} aria-label={handle}>
      <ItemContent
        target={target}
        acs={m.acs}
        canWrite={canWrite}
        onOpenItem={(id) => {
          const h = handleOf(m, id);
          if (h) setHandle(h);
        }}
        handleOf={(id) => handleOf(m, id)}
      />
      {canWrite && <ItemActions target={target} canWrite={canWrite} phase={m.doc.status} onChanged={() => {}} />}
    </section>
  );
}

const open = (handle: string, canWrite = false) => {
  render(<Detail model={model()} start={handle} canWrite={canWrite} />);
  return screen.getByRole('region', { name: handle });
};

describe('spec-578 ac-47: a decision opened in Detail shows its full content', () => {
  it('an open decision, to a reviewer: context (markdown), every option with its trade-offs, facet pills', () => {
    tagAc(AC47);
    const detail = open('dec-1');
    const context = within(detail).getByTestId('decision-context');
    expect(context).toHaveTextContent('Why we need a cache, d1.');
    expect(within(context).getByText('need').tagName).toBe('STRONG');
    const opts = within(detail).getAllByTestId('decision-option');
    expect(opts.map((o) => o.textContent)).toEqual([
      expect.stringMatching(/Redis.*Fast, but extra infrastructure\./),
      expect.stringMatching(/In-memory.*Simple, lost on restart\./),
    ]);
    // A trade-off's list reads as a list: its markdown styled with bullets (item-md).
    const list = within(opts[1]).getByRole('list');
    expect(list.closest('.item-md')).not.toBeNull();
    expect(within(detail).getByTestId('facet-pill')).toHaveTextContent('performance');
  });

  it('a resolved decision: the resolution, the chosen option marked, and the ACs it spawned with their state', () => {
    tagAc(AC47);
    const detail = open('dec-2');
    const resolution = within(detail).getByTestId('decision-resolution');
    expect(resolution).toHaveTextContent('Go in-memory for v1.');
    const opts = within(detail).getAllByTestId('decision-option');
    expect(opts[1]).toHaveAttribute('data-chosen', 'true');
    expect(opts[0]).not.toHaveAttribute('data-chosen');
    expect(within(detail).getAllByRole('button', { name: /^ac-1/ })[0]).toBeInTheDocument();
    expect(detail).toHaveTextContent(/1 verified/);
  });

  it('a candidate decision reads its context and options too (view-only on the web)', () => {
    tagAc(AC47);
    const detail = open('dec-3', true);
    expect(within(detail).getByTestId('decision-context')).toHaveTextContent('Why we need a cache, d3.');
    expect(within(detail).getAllByTestId('decision-option')).toHaveLength(2);
    expect(within(detail).queryAllByRole('radio')).toHaveLength(0);
  });

  it('an editor picks among the options with their trade-offs, each shown once', () => {
    tagAc(AC47);
    const detail = open('dec-1', true);
    expect(within(detail).getAllByRole('radio')).toHaveLength(2);
    expect(within(detail).getByRole('list').closest('.item-md')).not.toBeNull();
    expect(within(detail).getAllByText(/Simple, lost on restart\./)).toHaveLength(1);
    expect(within(detail).getAllByText('Redis')).toHaveLength(1);
  });

  it('a spawned AC opens its own detail', () => {
    tagAc(AC47);
    const detail = open('dec-2');
    fireEvent.click(within(detail).getAllByRole('button', { name: /^ac-1/ })[0]);
    expect(screen.getByRole('region', { name: 'ac-1' })).toBeInTheDocument();
  });
});

// spec-578 t-16 (ac-48) — the Detail panel shows a task's full content, as the tabbed
// TaskPanel does: description (in full), checklist, facets, served ACs, blockers,
// section ref, and the execution-plan badge when a plan exists.
const AC48 = 'mindset-prod/memex-building-itself/specs/spec-578/acs/ac-48';

const task = (id: string, seq: number, extra: Partial<Task> = {}) =>
  ({
    id, seq, title: `Task ${seq}`, status: 'not_started', blocked: false,
    description: `Move the memory **into the seat**.\n\n1. Build the seen-set\n2. Pass it to toNudge\n\nLong tail that a clamp would hide: ${'detail '.repeat(30)}end.`,
    acceptanceCriteria: [{ description: 'Seen-set passed', done: true }, { description: 'Pointer names the block', done: false }],
    facetKeys: ['architecture', 'test-coverage'], sectionRef: 'design-ux', servesAcIds: ['a1'], servesAcSeqs: [1],
    blockedByDecisions: [], blockedByTasks: [], dependsOnTaskIds: [], executionPlanDocId: null,
    ...extra,
  }) as unknown as Task;

function taskModel(): SpecViewModel {
  const m = model();
  const t1 = task('t1', 1);
  const t2 = task('t2', 2, {
    blocked: true,
    blockedByDecisions: [m.decisions[0]],
    blockedByTasks: [t1],
    dependsOnTaskIds: ['t1'],
    executionPlanDocId: 'plan-1',
  });
  return { ...m, tasks: [t1, t2], links: [...m.links, { kind: 'ac-task', from: 'a1', to: 't1' }, { kind: 'task-dependency', from: 't1', to: 't2' }] };
}

const openTask = (handle: string) => {
  render(<Detail model={taskModel()} start={handle} />);
  return screen.getByRole('region', { name: handle });
};

describe('spec-578 ac-48: a task opened in Detail shows its full content', () => {
  beforeEach(() => api.fetchPlanReadiness.mockClear());

  it('description in full (markdown), the checklist with done items marked, facets, section, served ACs', () => {
    tagAc(AC48);
    const detail = openTask('t-1');
    const description = within(detail).getByTestId('task-description');
    expect(within(description).getByText('into the seat').tagName).toBe('STRONG');
    expect(description).toHaveTextContent('end.');
    expect(description.className).not.toMatch(/line-clamp/);
    const items = within(detail).getAllByTestId('task-checklist-item');
    expect(items.map((i) => [i.textContent, i.getAttribute('data-done')])).toEqual([
      [expect.stringContaining('Seen-set passed'), 'true'],
      [expect.stringContaining('Pointer names the block'), 'false'],
    ]);
    expect(within(detail).getAllByTestId('facet-pill').map((p) => p.textContent)).toEqual(['architecture', 'test-coverage']);
    expect(detail).toHaveTextContent('design-ux');
    expect(within(detail).getByTestId('task-serves')).toHaveTextContent('ac-1');
    expect(api.fetchPlanReadiness).not.toHaveBeenCalled();
  });

  it('what blocks it — decisions and tasks — each opening on the map', () => {
    tagAc(AC48);
    const detail = openTask('t-2');
    const blockers = within(detail).getByTestId('task-blockers');
    expect(within(blockers).getAllByRole('button').map((b) => b.textContent)).toEqual(['dec-1', 't-1']);
    fireEvent.click(within(blockers).getByRole('button', { name: 'dec-1' }));
    expect(screen.getByRole('region', { name: 'dec-1' })).toBeInTheDocument();
  });

  it('a task with an execution plan shows its plan badge, reading readiness for that task only', async () => {
    tagAc(AC48);
    const detail = openTask('t-2');
    // The readiness read is APPLIED: the default before any answer is a different state.
    await vi.waitFor(() => expect(within(detail).getByTestId('plan-trigger')).toHaveAttribute('data-plan-state', 'approved'));
    expect(api.fetchPlanReadiness).toHaveBeenCalledWith(['t2']);
  });

  it('under React StrictMode (every dev session) the plan badge still shows its readiness (#768 review round 2)', async () => {
    tagAc(AC48);
    render(
      <StrictMode>
        <Detail model={taskModel()} start="t-2" />
      </StrictMode>,
    );
    const detail = screen.getByRole('region', { name: 't-2' });
    await vi.waitFor(() => expect(within(detail).getByTestId('plan-trigger')).toHaveAttribute('data-plan-state', 'approved'));
  });
});

// spec-578 t-17 (ac-49) — the Detail panel shows an issue's full content, as the tabbed
// IssuePanel does: body (markdown), type badge (red only while open), status, severity,
// and when it was raised.
const AC49 = 'mindset-prod/memex-building-itself/specs/spec-578/acs/ac-49';

function issueModel(): SpecViewModel {
  const m = model();
  const issue = (id: string, seq: number, status: string, extra: Record<string, unknown> = {}) =>
    ({
      id, seq, status, type: 'bug', severity: 'high', title: `Issue ${seq}`, createdAt: '2026-09-20T10:00:00Z',
      body: '**Steps**\n\n1. Export\n2. Delete a row\n\nThe row is still there.', ...extra,
    }) as never;
  return { ...m, issues: [issue('i1', 1, 'open'), issue('i2', 2, 'resolved', { type: 'todo', severity: null })] };
}

const openIssue = (handle: string) => {
  render(<Detail model={issueModel()} start={handle} />);
  return screen.getByRole('region', { name: handle });
};

describe('spec-578 ac-49: an issue opened in Detail shows its full content', () => {
  it('an open bug: its body as markdown, a red type badge, status, severity, and when it was raised', () => {
    tagAc(AC49);
    const detail = openIssue('issue-1');
    const body = within(detail).getByTestId('issue-body');
    expect(within(body).getByText('Steps').tagName).toBe('STRONG');
    expect(within(body).getByRole('list')).toBeInTheDocument();
    expect(within(detail).getByTestId('issue-type')).toHaveAttribute('data-tone', 'blocked');
    expect(within(detail).getByTestId('issue-type')).toHaveTextContent('bug');
    expect(within(detail).getByTestId('issue-meta')).toHaveTextContent(/issue-1 · bug · open · severity high · raised/);
  });

  it('once resolved, the type badge recedes to neutral', () => {
    tagAc(AC49);
    const detail = openIssue('issue-2');
    expect(within(detail).getByTestId('issue-type')).toHaveAttribute('data-tone', 'archived');
    expect(within(detail).getByTestId('issue-meta')).toHaveTextContent(/issue-2 · todo · resolved · raised/);
  });
});

// spec-578 t-18 (ac-50) — the Detail panel shows an AC's full content, as the tabbed
// AcPanel row does: kind, statement (markdown), served by, test meta, acceptance
// provenance, origin (parent decision, supersession), and its test history on demand.
const AC50 = 'mindset-prod/memex-building-itself/specs/spec-578/acs/ac-50';

function acModel(): SpecViewModel {
  const m = model();
  const row = (id: string, seq: number, extra: Record<string, unknown>) =>
    ({
      ac: { id, seq, kind: 'implementation', status: 'active', statement: `Reads stay **fast**, ac ${seq}.`, acceptedAt: null, acceptedBy: null },
      verificationState: 'verified', tests: [], parents: [], supersession: null, supersessionProposed: false,
      daysSinceLastRun: 0, servedByTaskIds: [], servedByTaskSeqs: [], ...extra,
    }) as unknown as AcWithVerification;
  const now = new Date().toISOString();
  const acs = [
    row('a1', 1, {
      tests: [{ testIdentifier: 'a', latestStatus: 'pass', latestRunAt: now, runCount: 3 }, { testIdentifier: 'b', latestStatus: 'pass', latestRunAt: now, runCount: 1 }],
      parents: [{ kind: 'decision', id: 'd2' }], servedByTaskIds: ['t1'], servedByTaskSeqs: [1],
    }),
    row('a2', 2, {
      verificationState: 'failing', daysSinceLastRun: 9,
      tests: [{ testIdentifier: 'c', latestStatus: 'fail', latestRunAt: '2026-09-01T00:00:00Z', runCount: 2 }],
      ac: { id: 'a2', seq: 2, kind: 'scope', status: 'active', statement: 'Exports round-trip.', acceptedAt: '2026-09-02T00:00:00Z', acceptedBy: 'A reviewer' },
    }),
    row('a3', 3, {
      ac: { id: 'a3', seq: 3, kind: 'implementation', status: 'superseded', statement: 'Old bound.', acceptedAt: null, acceptedBy: null },
      supersession: { byDecisionId: 'd1', successorAcId: 'a1' }, verificationState: 'untested',
    }),
  ];
  return { ...m, acs, links: [{ kind: 'decision-ac', from: 'd2', to: 'a1' }] };
}

const openAc = (handle: string) => {
  render(<Detail model={acModel()} start={handle} />);
  return screen.getByRole('region', { name: handle });
};

describe('spec-578 ac-50: an AC opened in Detail shows its full content', () => {
  beforeEach(() => {
    api.fetchAcTestMatrix.mockClear();
    chat.addContextChip.mockClear();
  });

  it('kind, statement as markdown, served-by tasks, test meta, and where it came from', () => {
    tagAc(AC50);
    const detail = openAc('ac-1');
    expect(within(detail).getByTestId('ac-kind')).toHaveAttribute('data-ac-kind', 'implementation');
    const statement = within(detail).getByTestId('ac-statement');
    expect(within(statement).getByText('fast').tagName).toBe('STRONG');
    // The statement reads once: as markdown, not also as the panel's plain-text title.
    expect(within(detail).queryByRole('heading', { level: 3 })).toBeNull();
    expect(detail).toHaveTextContent(/Served by\s*t-1/);
    const meta = within(detail).getByTestId('ac-meta');
    expect(meta).toHaveTextContent(/2 tests/);
    expect(meta).toHaveTextContent(/2 passing/);
    expect(meta).toHaveTextContent(/last run/);
    fireEvent.click(within(detail).getByTestId('ac-origin').querySelector('button')!);
    expect(screen.getByRole('region', { name: 'dec-2' })).toBeInTheDocument();
  });

  it('a failing AC: its acceptance provenance says the tests suppress it, stale past 7 days, and investigate focuses the chat', () => {
    tagAc(AC50);
    const detail = openAc('ac-2');
    expect(within(detail).getByTestId('ac-kind')).toHaveAttribute('data-ac-kind', 'scope');
    expect(within(detail).getByTestId('ac-accepted-provenance')).toHaveTextContent(/accepted by A reviewer.*\(suppressed by failing tests\)/);
    expect(within(detail).getByTestId('ac-meta')).toHaveTextContent(/stale: 9d since last run/);
    fireEvent.click(within(detail).getByRole('button', { name: /investigate/ }));
    expect(chat.addContextChip).toHaveBeenCalledWith({ type: 'ac', id: 'a2', label: 'ac-2' });
    // …and brings the assistant forward, as Focus chat does (#768 review round 2).
    expect(left.showTab).toHaveBeenCalledWith('assistant');
  });

  it('a superseded AC names the decision that superseded it and its successor', () => {
    tagAc(AC50);
    const detail = openAc('ac-3');
    const origin = within(detail).getByTestId('ac-origin');
    expect(within(origin).getAllByRole('button').map((b) => b.textContent)).toEqual(['dec-1', 'ac-1']);
  });

  it('the test history fetches only when unfolded', async () => {
    tagAc(AC50);
    const detail = openAc('ac-1');
    expect(api.fetchAcTestMatrix).not.toHaveBeenCalled();
    fireEvent.click(within(within(detail).getByTestId('ac-matrix-collapsible')).getByRole('button'));
    await vi.waitFor(() => expect(api.fetchAcTestMatrix).toHaveBeenCalledWith('a1'));
  });
});

describe('spec-578 t-15…t-18 (#768 review): moving from one item to another never shows the previous one\'s data', () => {
  beforeEach(() => {
    api.fetchAcTestMatrix.mockClear();
    api.fetchPlanReadiness.mockClear();
  });

  it('AC → AC with the history open: the next AC starts folded, never with the previous AC\'s tests (M1)', async () => {
    tagAc(AC50);
    const { rerender } = render(<Detail model={acModel()} start="ac-1" />);
    const first = screen.getByRole('region', { name: 'ac-1' });
    fireEvent.click(within(within(first).getByTestId('ac-matrix-collapsible')).getByRole('button'));
    await vi.waitFor(() => expect(api.fetchAcTestMatrix).toHaveBeenCalledWith('a1'));
    rerender(<Detail model={acModel()} start="ac-2" />);
    const second = screen.getByRole('region', { name: 'ac-2' });
    expect(within(second).getByTestId('ac-matrix-collapsible')).toHaveAttribute('data-open', 'false');
  });

  it('task → task with a plan read in flight: the late answer for the first never paints the second (L1)', async () => {
    tagAc(AC48);
    let resolveFirst: (v: unknown) => void = () => undefined;
    api.fetchPlanReadiness
      .mockImplementationOnce(() => new Promise((r) => { resolveFirst = r; }))
      .mockImplementationOnce(async (ids: string[] = []) =>
        ids.map((taskId) => ({ taskId, executionPlanDocId: 'plan-2', planStatus: null, readinessContent: null })));
    const m = taskModel();
    m.tasks = m.tasks.map((t) => ({ ...t, executionPlanDocId: `plan-${t.seq}` }));
    const { rerender } = render(<Detail model={m} start="t-1" />);
    rerender(<Detail model={m} start="t-2" />);
    const second = screen.getByRole('region', { name: 't-2' });
    await vi.waitFor(() => expect(api.fetchPlanReadiness).toHaveBeenCalledWith(['t2']));
    const before = within(second).getByTestId('plan-trigger').getAttribute('data-plan-state');
    resolveFirst([{ taskId: 't1', executionPlanDocId: 'plan-1', planStatus: 'approved', readinessContent: null }]);
    await new Promise((r) => setTimeout(r, 0));
    expect(within(screen.getByRole('region', { name: 't-2' })).getByTestId('plan-trigger')).toHaveAttribute('data-plan-state', before!);
  });

  it('a superseded AC whose superseding decision is not on the map shows no empty "Superseded" block', () => {
    tagAc(AC50);
    const m = acModel();
    m.acs = m.acs.map((r) => (r.ac.id === 'a3' ? { ...r, supersession: { byDecisionId: 'elsewhere', successorAcId: null } } : r));
    render(<Detail model={m} start="ac-3" />);
    expect(within(screen.getByRole('region', { name: 'ac-3' })).queryByTestId('ac-origin')).toBeNull();
  });
});
