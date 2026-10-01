import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';
import type { AcWithVerification } from '../api/acs';
import type { Decision, Issue, Task } from '../api/types';
import type { SpecViewModel } from './specViewModel';
import { acProgress, issueProgress, taskProgress } from '../components/progressMeters';
vi.mock('../components/ChatContext', () => ({ useChat: () => ({ addContextChip: vi.fn() }) }));
import { BuildMap } from './BuildMap';

// spec-578 t-5 — the build lens map.
const AC = 'mindset-prod/memex-building-itself/specs/spec-578/acs';

const dec = (id: string, seq: number, status = 'resolved') => ({ id, seq, title: `Decision ${seq}`, status }) as Decision;
const ac = (id: string, seq: number, state: string, tests = 0) =>
  ({
    ac: { id, seq, status: 'active', statement: `Criterion ${seq}` },
    verificationState: state,
    tests: Array.from({ length: tests }, () => ({})),
    parents: [],
    supersession: null,
  }) as unknown as AcWithVerification;
const task = (id: string, seq: number, status = 'not_started', blocked = false) =>
  ({ id, seq, title: `Task ${seq}`, status, blocked }) as Task;
const issue = (id: string, seq: number, status = 'open') => ({ id, seq, title: `Issue ${seq}`, status }) as Issue;

function model(): SpecViewModel {
  const acs = [ac('a1', 1, 'verified', 1), ac('a2', 2, 'failing', 1), ac('a3', 3, 'untested')];
  const tasks = [task('t1', 1, 'complete'), task('t2', 2, 'in_progress'), task('t3', 3, 'not_started', true)];
  const issues = [issue('i1', 1, 'open'), issue('i2', 2, 'resolved')];
  return {
    doc: {} as SpecViewModel['doc'],
    sections: [],
    qaReports: [],
    decisions: [dec('d1', 1, 'open'), dec('d2', 2), dec('d3', 3, 'rejected')],
    acs,
    tasks,
    issues,
    commentsByItemId: new Map(),
    links: [
      { kind: 'decision-ac', from: 'd2', to: 'a1' },
      { kind: 'decision-ac', from: 'd2', to: 'a2' },
      { kind: 'ac-task', from: 'a1', to: 't1' },
      { kind: 'task-issue', from: 't1', to: 'i1' },
      { kind: 'task-dependency', from: 't1', to: 't2' },
    ],
  };
}

const node = (handle: string) => screen.getByRole('button', { name: new RegExp(`^${handle}\\b`) });

describe('spec-578 ac-27: each column header carries the panel figure, and only there', () => {
  it('shows the same coverage, verification, completion and resolution numbers as the panels', () => {
    tagAc(`${AC}/ac-27`);
    const m = model();
    render(<BuildMap model={m} />);
    const a = acProgress(m.acs);
    const t = taskProgress(m.tasks);
    const i = issueProgress(m.issues);
    expect(screen.getByTestId('meter-ac')).toHaveTextContent(`${a.pctCovered}% covered · ${a.pctVerified}% verified`);
    expect(screen.getByTestId('meter-task')).toHaveTextContent(`${t.pctComplete}% complete`);
    expect(screen.getByTestId('meter-issue')).toHaveTextContent(`${i.pctResolved}% resolved`);
    // PR #755 review L1: decisions count the way the gate does — only `open` blocks;
    // a rejected decision is neither open nor resolved.
    expect(screen.getByTestId('meter-decision')).toHaveTextContent('1 open · 1 resolved');
    // "appear nowhere else": no item card repeats a percentage.
    for (const n of screen.getAllByTestId('map-node')) expect(n.textContent).not.toMatch(/%/);
  });
});

describe('spec-578 ac-4: what blocks the Spec is visible without reading', () => {
  it('each item carries its state as data and as a label, never colour alone', () => {
    tagAc(`${AC}/ac-4`);
    render(<BuildMap model={model()} />);
    const expectState = (handle: string, state: string, label: RegExp) => {
      expect(node(handle)).toHaveAttribute('data-state', state);
      expect(node(handle)).toHaveTextContent(label);
    };
    expectState('dec-1', 'blocking', /open/);
    expectState('dec-2', 'settled', /resolved/);
    expectState('ac-1', 'settled', /verified/);
    expectState('ac-2', 'blocking', /failing/);
    expectState('ac-3', 'active', /untested/);
    expectState('t-1', 'settled', /complete/);
    expectState('t-3', 'blocking', /blocked/);
    expectState('issue-1', 'blocking', /open/);
  });
});

describe('spec-578 ac-15 / ac-3: hovering or focusing an item highlights exactly its links', () => {
  it('focusing t-1 lights ac-1, issue-1 and t-2, and nothing else', () => {
    tagAc(`${AC}/ac-15`);
    tagAc(`${AC}/ac-3`);
    render(<BuildMap model={model()} />);
    fireEvent.focus(node('t-1'));
    const lit = screen.getAllByTestId('map-node').filter((n) => n.getAttribute('data-linked') === 'true');
    expect(lit.map((n) => n.getAttribute('data-handle')).sort()).toEqual(['ac-1', 'issue-1', 't-2']);
    expect(node('dec-1')).toHaveAttribute('data-dimmed', 'true');
    fireEvent.blur(node('t-1'));
    expect(screen.getAllByTestId('map-node').some((n) => n.getAttribute('data-dimmed') === 'true')).toBe(false);
  });

  it('draws one path per link, dependencies and supersessions dashed', () => {
    tagAc(`${AC}/ac-15`);
    const { container } = render(<BuildMap model={model()} />);
    const paths = [...container.querySelectorAll('path[data-link-kind]')];
    expect(paths.map((p) => p.getAttribute('data-link-kind')).sort()).toEqual([
      'ac-task',
      'decision-ac',
      'decision-ac',
      'task-dependency',
      'task-issue',
    ]);
    expect(container.querySelector('path[data-link-kind="task-dependency"]')).toHaveAttribute('stroke-dasharray');
  });
});

describe('spec-578 ac-5 / ac-2: reachable by keyboard, as a list, and opened in full', () => {
  it('every item is a focusable button', () => {
    tagAc(`${AC}/ac-5`);
    render(<BuildMap model={model()} />);
    for (const n of screen.getAllByTestId('map-node')) expect(n.tagName).toBe('BUTTON');
  });

  it('the list view shows the same items and each one\'s links', () => {
    tagAc(`${AC}/ac-5`);
    render(<BuildMap model={model()} />);
    fireEvent.click(screen.getByRole('button', { name: /list view/i }));
    const list = screen.getByRole('list', { name: /spec items/i });
    const t1 = within(list).getByText(/^t-1\b/).closest('li')!;
    expect(t1).toHaveTextContent(/ac-1/);
    expect(t1).toHaveTextContent(/issue-1/);
    expect(t1).toHaveTextContent(/t-2/);
    expect(within(list).getAllByRole('listitem')).toHaveLength(11);
  });

  it('selecting an item opens it in full beside the map', () => {
    tagAc(`${AC}/ac-2`);
    render(<BuildMap model={model()} />);
    fireEvent.click(node('ac-2'));
    const detail = screen.getByRole('region', { name: /ac-2/ });
    expect(detail).toHaveTextContent('Criterion 2');
    expect(detail).toHaveTextContent(/dec-2/);
  });
});

describe('spec-578 t-7: an item\'s comments are read in its detail (#757 review M1)', () => {
  const c = (id: string, seq: number, content: string, resolvedAt: string | null = null) =>
    ({ id, seq, content, authorName: 'A reviewer', createdAt: '2026-09-30T10:00:00Z', resolvedAt, anchorSnippet: null }) as unknown as import('../api/types').Comment;

  it('a selected decision shows its open comments, not its resolved ones', () => {
    const m = { ...model(), commentsByItemId: new Map([['d2', [c('c1', 1, 'Why not Redis?'), c('c2', 2, 'Settled.', '2026-09-30T11:00:00Z')]]]) };
    render(<BuildMap model={m} />);
    fireEvent.click(node('dec-2'));
    const detail = screen.getByRole('region', { name: 'dec-2' });
    expect(within(detail).getByTestId('item-comments')).toHaveTextContent('Why not Redis?');
    expect(detail).not.toHaveTextContent('Settled.');
  });

  it('an item without open comments shows no comment list', () => {
    render(<BuildMap model={model()} />);
    fireEvent.click(node('dec-2'));
    expect(within(screen.getByRole('region', { name: 'dec-2' })).queryByTestId('item-comments')).toBeNull();
  });
});

describe('spec-578 t-7: another lens can open the map at an item, even a folded one (#757 review L2)', () => {
  it('a focused item in a folded column is unfolded and selected', () => {
    const many = Array.from({ length: 14 }, (_, i) => task(`t${i + 1}`, i + 1, i === 0 ? 'complete' : 'in_progress'));
    const m = { ...model(), tasks: many, links: [] };
    render(<BuildMap model={m} focusId="t1" />);
    expect(screen.getByRole('region', { name: 't-1' })).toBeInTheDocument();
    expect(node('t-1')).toBeInTheDocument();
  });
});

