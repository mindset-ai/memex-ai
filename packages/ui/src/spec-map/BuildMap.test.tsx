import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';
import type { AcWithVerification } from '../api/acs';
import type { Comment, Decision, Issue, Task } from '../api/types';
import type { SpecViewModel } from './specViewModel';
vi.mock('../components/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', name: 'Tester' }, token: null }) }));
vi.mock('../components/ChatContext', () => ({ useChat: () => ({ addContextChip: vi.fn() }) }));
import { BuildMap } from './BuildMap';

// spec-645 — the Build view: four grouped lists and a detail drawer (no map).
const AC645 = 'mindset-prod/memex-building-itself/specs/spec-645/acs';
const AC = 'mindset-prod/memex-building-itself/specs/spec-578/acs';

const dec = (id: string, seq: number, status = 'resolved') => ({ id, seq, title: `Decision ${seq}`, status }) as Decision;
const ac = (id: string, seq: number, state: string) =>
  ({ ac: { id, seq, status: 'active', statement: `Criterion ${seq}` }, verificationState: state, tests: [], parents: [], supersession: null }) as unknown as AcWithVerification;
const task = (id: string, seq: number, status = 'not_started', blocked = false) => ({ id, seq, title: `Task ${seq}`, status, blocked }) as Task;
const issue = (id: string, seq: number, status = 'open') => ({ id, seq, title: `Issue ${seq}`, status }) as Issue;

function model(): SpecViewModel {
  return {
    doc: {} as SpecViewModel['doc'],
    sections: [],
    qaReports: [],
    decisions: [dec('d1', 1, 'open'), dec('d2', 2), dec('d3', 3, 'rejected')],
    acs: [ac('a1', 1, 'verified'), ac('a2', 2, 'failing'), ac('a3', 3, 'untested')],
    tasks: [task('t1', 1, 'complete'), task('t2', 2, 'in_progress'), task('t3', 3, 'not_started', true)],
    issues: [issue('i1', 1, 'open'), issue('i2', 2, 'resolved')],
    commentsByItemId: new Map(),
    links: [
      { kind: 'decision-ac', from: 'd2', to: 'a1' },
      { kind: 'decision-ac', from: 'd2', to: 'a2' },
      { kind: 'ac-task', from: 'a2', to: 't2' },
      { kind: 'task-issue', from: 't2', to: 'i1' },
      { kind: 'task-dependency', from: 't1', to: 't2' },
    ],
  };
}

const node = (handle: string) => screen.getByRole('button', { name: new RegExp(`^${handle}\\b`) });
const handles = (group: string) =>
  within(document.querySelector(`[data-group="${group}"]`) as HTMLElement)
    .queryAllByTestId('map-node')
    .map((n) => n.getAttribute('data-handle'));

describe('spec-645 ac-3: the Build view is four grouped lists', () => {
  it('groups Tasks, Acceptance criteria, Decisions, Issues in that order, each with its count', () => {
    tagAc(`${AC645}/ac-3`);
    render(<BuildMap model={model()} />);
    const heads = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(heads).toEqual(['Tasks · 3', 'Acceptance criteria · 3', 'Decisions · 3', 'Issues · 2']);
  });

  it('lists open items first and folds the settled ones until asked', () => {
    tagAc(`${AC645}/ac-3`);
    render(<BuildMap model={model()} />);
    expect(handles('task')).toEqual(['t-3', 't-2']);
    expect(handles('ac')).toEqual(['ac-2', 'ac-3']);
    expect(handles('decision')).toEqual(['dec-1']);
    expect(handles('issue')).toEqual(['issue-1']);
    const show = within(document.querySelector('[data-group="decision"]') as HTMLElement).getByRole('button', { name: 'Show 2 settled' });
    expect(show).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(show);
    expect(handles('decision')).toEqual(['dec-1', 'dec-2', 'dec-3']);
    fireEvent.click(within(document.querySelector('[data-group="decision"]') as HTMLElement).getByRole('button', { name: 'Hide settled' }));
    expect(handles('decision')).toEqual(['dec-1']);
  });

  it('draws no connector lines, no legend and no map/list toggle', () => {
    tagAc(`${AC645}/ac-3`);
    const { container } = render(<BuildMap model={model()} />);
    expect(container.querySelector('svg path[data-link-kind]')).toBeNull();
    expect(screen.queryByRole('list', { name: /legend/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /list view|map view/i })).toBeNull();
  });

  it('selecting an item opens the detail drawer, which lists what it links to; each link opens', () => {
    tagAc(`${AC645}/ac-3`);
    render(<BuildMap model={model()} />);
    fireEvent.click(node('t-2'));
    const detail = screen.getByRole('region', { name: 't-2' });
    const links = within(within(detail).getByTestId('item-links')).getAllByRole('button').map((b) => b.querySelector('.font-mono')?.textContent);
    expect(links.sort()).toEqual(['ac-2', 'issue-1', 't-1'].sort());
    fireEvent.click(within(detail).getByRole('button', { name: /^Open t-1\b/ }));
    // t-1 is settled: opening it unfolds its group and selects it.
    expect(screen.getByRole('region', { name: 't-1' })).toBeInTheDocument();
    expect(node('t-1')).toHaveAttribute('aria-pressed', 'true');
  });

  it('Escape, or clicking the selected item again, closes the drawer — but not Escape in a field', () => {
    tagAc(`${AC645}/ac-3`);
    render(
      <>
        <input aria-label="composer" />
        <BuildMap model={model()} />
      </>,
    );
    fireEvent.click(node('t-2'));
    fireEvent.keyDown(screen.getByLabelText('composer'), { key: 'Escape' });
    expect(screen.getByRole('region', { name: 't-2' })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('region', { name: 't-2' })).toBeNull();
    fireEvent.click(node('t-2'));
    fireEvent.click(node('t-2'));
    expect(screen.queryByRole('region', { name: 't-2' })).toBeNull();
  });

  it('opened at a settled item from elsewhere, its group unfolds and the item is selected', () => {
    tagAc(`${AC645}/ac-3`);
    render(<BuildMap model={model()} focusId="d2" />);
    expect(screen.getByRole('region', { name: 'dec-2' })).toBeInTheDocument();
    expect(node('dec-2')).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('spec-578 ac-44: each item wears its glyph, handle and state in words', () => {
  const glyph = (handle: string) => node(handle).querySelector('[data-glyph]')!;

  it('shape gives the kind, colour and symbol the state; the handle is mono beside the state text', () => {
    tagAc(`${AC}/ac-44`);
    render(<BuildMap model={model()} />);
    expect(glyph('dec-1')).toHaveAttribute('data-shape', 'diamond');
    expect(glyph('ac-2')).toHaveAttribute('data-shape', 'circle');
    expect(glyph('t-2')).toHaveAttribute('data-shape', 'square');
    expect(glyph('issue-1')).toHaveAttribute('data-shape', 'triangle');
    expect(glyph('ac-2')).toHaveTextContent('!');
    expect(glyph('ac-3')).toHaveTextContent('○');
    const head = node('ac-2').querySelector('[data-node-head]')!;
    expect(head).toHaveClass('font-mono');
    expect(head).toHaveTextContent(/ac-2\s*·\s*Failing/);
    expect(node('ac-2')).toHaveAttribute('data-state', 'blocking');
    expect(node('ac-2').querySelector('[data-pulse]')).not.toBeNull();
  });
});

describe('spec-578 t-7: an item\'s open comments are read in its detail', () => {
  const c = (id: string, seq: number, content: string, resolvedAt: string | null = null) =>
    ({ id, seq, content, authorName: 'A reviewer', createdAt: '2026-09-30T10:00:00Z', resolvedAt, anchorSnippet: null }) as unknown as Comment;

  it('shows open comments, not resolved ones; a decision or task can be commented on', () => {
    const m = { ...model(), commentsByItemId: new Map([['d1', [c('c1', 1, 'Why not Redis?'), c('c2', 2, 'Settled.', '2026-09-30T11:00:00Z')]]]) };
    render(<BuildMap model={m} />);
    fireEvent.click(node('dec-1'));
    const detail = screen.getByRole('region', { name: 'dec-1' });
    expect(within(detail).getByTestId('item-comments')).toHaveTextContent('Why not Redis?');
    expect(detail).not.toHaveTextContent('Settled.');
    // spec-645: decisions and tasks are discussed in the drawer (the comment tray).
    fireEvent.click(node('t-2'));
    expect(within(screen.getByRole('region', { name: 't-2' })).getByTestId('comment-tray')).toBeInTheDocument();
    // An issue, with no comments, shows none.
    fireEvent.click(node('issue-1'));
    expect(within(screen.getByRole('region', { name: 'issue-1' })).queryByTestId('item-comments')).toBeNull();
  });
});

describe('spec-578 ac-52: the detail\'s actions sit in the grey box', () => {
  it('"What you can do here" heads a boxed section in the display face', () => {
    tagAc(`${AC}/ac-52`);
    render(<BuildMap model={model()} />);
    fireEvent.click(node('t-2'));
    const box = screen.getByRole('region', { name: 'What you can do here' });
    expect(box).toHaveClass('item-actions-box');
    expect(within(box).getByRole('heading', { name: 'What you can do here' })).toHaveClass('font-game');
    expect(box).toContainElement(screen.getByTestId('item-actions'));
  });
});
