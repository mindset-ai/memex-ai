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
    const [covered, verified] = within(screen.getByTestId('meter-ac')).getAllByRole('img');
    expect(covered).toHaveTextContent(`${a.pctCovered}% covered`);
    expect(verified).toHaveTextContent(`${a.pctVerified}% verified`);
    expect(screen.getByTestId('meter-task')).toHaveTextContent(`${t.pctComplete}% complete`);
    expect(screen.getByTestId('meter-issue')).toHaveTextContent(`${i.pctResolved}% resolved`);
    // PR #755 review L1: decisions count the way the gate does — only `open` blocks;
    // a rejected decision is neither open nor resolved, so 1 of (1 + 1) is resolved.
    expect(screen.getByTestId('meter-decision')).toHaveTextContent('50% resolved');
    // "appear nowhere else": no item card repeats a percentage.
    for (const n of screen.getAllByTestId('map-node')) expect(n.textContent).not.toMatch(/%/);
  });
});

describe('spec-578 ac-52: the column heads are the prototype\'s — count, line, meters with bars', () => {
  it('each head names its column with its item count and the prototype\'s line', () => {
    tagAc(`${AC}/ac-52`);
    render(<BuildMap model={model()} />);
    const head = (kind: string) => screen.getByRole('heading', { name: new RegExp(`^${kind} · \\d+$`, 'i') });
    expect(head('Decisions')).toHaveTextContent(/· 3$/);
    expect(head('Acceptance criteria')).toHaveTextContent(/· 3$/);
    expect(head('Tasks')).toHaveTextContent(/· 3$/);
    expect(head('Issues')).toHaveTextContent(/· 2$/);
    for (const line of ['how it will be built', 'what proves it', 'the work', 'what came up']) {
      expect(screen.getByText(line)).toBeInTheDocument();
    }
  });

  it('each figure is a meter whose bar is as wide as its percentage, and says the whole sentence', () => {
    tagAc(`${AC}/ac-52`);
    const m = model();
    render(<BuildMap model={m} />);
    const t = taskProgress(m.tasks);
    const taskMeter = within(screen.getByTestId('meter-task')).getByRole('img');
    expect(taskMeter).toHaveAccessibleName(`${t.complete} of ${t.total} tasks complete`);
    expect(taskMeter.querySelector('[data-meter-fill]')).toHaveStyle({ width: `${t.pctComplete}%` });
    // The AC column carries two meters side by side: covered, then verified.
    const acMeters = within(screen.getByTestId('meter-ac')).getAllByRole('img');
    expect(acMeters.map((e) => e.getAttribute('data-meter'))).toEqual(['covered', 'verified']);
    expect(within(screen.getByTestId('meter-decision')).getByRole('img')).toHaveAccessibleName('1 of 2 decisions resolved');
    expect(within(screen.getByTestId('meter-issue')).getByRole('img')).toHaveAccessibleName('1 of 2 issues resolved — 1 open');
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
    // spec-578 t-14 (ac-44): the prototype's state rules.
    expectState('dec-1', 'active', /Open/);
    expectState('dec-2', 'settled', /Resolved/);
    expectState('ac-1', 'settled', /Verified/);
    expectState('ac-2', 'blocking', /Failing/);
    expectState('ac-3', 'pending', /Untested/);
    expectState('t-1', 'settled', /Complete/);
    expectState('t-3', 'blocking', /Blocked/);
    expectState('issue-1', 'active', /Open/);
  });
});

// spec-578 t-14 — the node looks like the prototype's: kind by shape, state by colour,
// symbol and label, the handle in the mono face (ac-44); hover lights a neighbourhood
// and dims the rest (ac-46); a legend names the shapes and states.
describe('spec-578 ac-44: each node is the prototype\'s node', () => {
  const glyph = (handle: string) => node(handle).querySelector('[data-glyph]')!;

  it('the glyph shape gives the kind, its colour and symbol the state', () => {
    tagAc(`${AC}/ac-44`);
    render(<BuildMap model={model()} />);
    expect(glyph('dec-2')).toHaveAttribute('data-shape', 'diamond');
    expect(glyph('ac-1')).toHaveAttribute('data-shape', 'circle');
    expect(glyph('t-1')).toHaveAttribute('data-shape', 'square');
    expect(glyph('issue-1')).toHaveAttribute('data-shape', 'triangle');
    expect(glyph('dec-2')).toHaveTextContent('✓');
    expect(glyph('dec-1')).toHaveTextContent('●');
    expect(glyph('ac-2')).toHaveTextContent('!');
    expect(glyph('ac-3')).toHaveTextContent('○');
    expect(glyph('ac-2').querySelector('[data-fill]')).toHaveAttribute('data-fill', 'blocking');
  });

  it('the handle sits in the mono face beside its state text', () => {
    tagAc(`${AC}/ac-44`);
    render(<BuildMap model={model()} />);
    const head = node('ac-2').querySelector('[data-node-head]')!;
    expect(head).toHaveClass('font-mono');
    expect(head).toHaveTextContent(/ac-2\s*·\s*Failing/);
  });

  it("a decision with no AC on record carries a '?'; one with an AC does not", () => {
    tagAc(`${AC}/ac-44`);
    render(<BuildMap model={model()} />);
    expect(node('dec-1').querySelector('[data-no-ac]')).not.toBeNull();
    expect(node('dec-2').querySelector('[data-no-ac]')).toBeNull();
  });

  it('a superseded AC is a ghost; a blocking item pulses', () => {
    tagAc(`${AC}/ac-44`);
    const m = model();
    const retired = { ...m.acs[0], ac: { ...m.acs[0].ac, id: 'a9', seq: 9, status: 'superseded' } } as typeof m.acs[number];
    render(<BuildMap model={{ ...m, acs: [...m.acs, retired] }} />);
    expect(node('ac-9')).toHaveAttribute('data-state', 'ghost');
    expect(glyph('ac-9')).toHaveTextContent('–');
    expect(node('ac-2').querySelector('[data-pulse]')).not.toBeNull();
    expect(node('ac-1').querySelector('[data-pulse]')).toBeNull();
  });
});

describe('spec-578 ac-46: hover lights the neighbourhood, dims the rest', () => {
  it('a focused item dims every other node and link, and its own links go hot', () => {
    tagAc(`${AC}/ac-46`);
    const { container } = render(<BuildMap model={model()} />);
    fireEvent.focus(node('t-1'));
    expect(node('dec-1')).toHaveClass('map-node-dim');
    expect(node('ac-1')).not.toHaveClass('map-node-dim');
    const edges = [...container.querySelectorAll('path[data-link-kind]')];
    const hot = edges.filter((e) => e.classList.contains('map-edge-hot'));
    const dim = edges.filter((e) => e.classList.contains('map-edge-dim'));
    expect(hot.length).toBeGreaterThan(0);
    expect(dim.length).toBeGreaterThan(0);
    expect(hot.every((e) => !e.classList.contains('map-edge-dim'))).toBe(true);
    // Dependencies and supersessions keep their own dash.
    const dep = edges.find((e) => e.getAttribute('data-link-kind') === 'task-dependency')!;
    expect(dep).toHaveClass('map-edge-dep');
  });

  it('a selected item keeps its neighbourhood lit once the pointer leaves it (t-14)', () => {
    tagAc(`${AC}/ac-46`);
    render(<BuildMap model={model()} />);
    fireEvent.click(node('t-1'));
    fireEvent.mouseLeave(node('t-1'));
    fireEvent.blur(node('t-1'));
    expect(node('dec-1')).toHaveClass('map-node-dim');
    expect(node('ac-1')).not.toHaveClass('map-node-dim');
    expect(node('ac-1')).toHaveAttribute('data-linked', 'true');
  });

  it('opened at an item from another lens, the map shows that item\'s neighbourhood lit (t-14)', () => {
    tagAc(`${AC}/ac-46`);
    render(<BuildMap model={model()} focusId="i1" />);
    // issue-1 hangs off t-1: t-1 is lit, everything else dims.
    expect(node('t-1')).not.toHaveClass('map-node-dim');
    expect(node('issue-1')).not.toHaveClass('map-node-dim');
    for (const h of ['dec-1', 'dec-2', 'ac-1', 'ac-2', 't-2']) expect(node(h)).toHaveClass('map-node-dim');
  });

  it('Escape, or clicking the selected item again, clears the selection and the dim', () => {
    tagAc(`${AC}/ac-46`);
    render(<BuildMap model={model()} focusId="i1" />);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(node('dec-1')).not.toHaveClass('map-node-dim');
    expect(node('issue-1')).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(node('t-1'));
    fireEvent.mouseLeave(node('t-1'));
    fireEvent.blur(node('t-1'));
    expect(node('dec-1')).toHaveClass('map-node-dim');
    fireEvent.click(node('t-1'));
    fireEvent.mouseLeave(node('t-1'));
    fireEvent.blur(node('t-1'));
    expect(node('dec-1')).not.toHaveClass('map-node-dim');
  });

  it('arriving at an item, a node that slides under a still pointer does not steal the highlight', () => {
    tagAc(`${AC}/ac-46`);
    render(<BuildMap model={model()} focusId="i1" />);
    // The page scrolled to issue-1 under a pointer that has not moved: the browser fires
    // mouseenter on whatever node is now beneath it. That is not the reader hovering.
    fireEvent.mouseEnter(node('dec-2'));
    expect(node('issue-1')).not.toHaveClass('map-node-dim');
    expect(node('dec-2')).toHaveClass('map-node-dim');
  });

  it('Escape typed in a text field (the assistant composer) leaves the selection alone (#766 review L1)', () => {
    tagAc(`${AC}/ac-46`);
    render(
      <>
        <textarea aria-label="composer" />
        <BuildMap model={model()} focusId="i1" />
      </>,
    );
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'composer' }), { key: 'Escape' });
    expect(node('issue-1')).toHaveAttribute('aria-pressed', 'true');
    expect(node('dec-1')).toHaveClass('map-node-dim');
  });

  it('hovering another item while one is selected shows the hovered one\'s neighbourhood', () => {
    tagAc(`${AC}/ac-46`);
    render(<BuildMap model={model()} focusId="i1" />);
    fireEvent.mouseMove(document, { movementX: 4, movementY: 1 });
    fireEvent.mouseEnter(node('dec-2'));
    expect(node('ac-1')).not.toHaveClass('map-node-dim');
    expect(node('issue-1')).toHaveClass('map-node-dim');
    fireEvent.mouseLeave(node('dec-2'));
    expect(node('issue-1')).not.toHaveClass('map-node-dim');
  });

  it('a legend names the four shapes and the states', () => {
    tagAc(`${AC}/ac-46`);
    tagAc(`${AC}/ac-52`);
    render(<BuildMap model={model()} />);
    const legend = screen.getByRole('list', { name: 'Legend' });
    for (const label of ['Decision', 'AC', 'Task', 'Issue', 'Settled', 'In progress', 'Blocking', 'Not verified yet', 'No AC on record']) {
      expect(legend).toHaveTextContent(label);
    }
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
    expect(container.querySelector('path[data-link-kind="task-dependency"]')).toHaveClass('map-edge-dep');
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


describe('spec-578 ac-52: the item detail\'s actions sit in the prototype\'s grey box (t-14)', () => {
  it('"What you can do here" heads a boxed section in the display face', () => {
    tagAc(`${AC}/ac-52`);
    render(<BuildMap model={model()} />);
    fireEvent.click(node('t-1'));
    const box = screen.getByRole('region', { name: 'What you can do here' });
    expect(box).toHaveClass('item-actions-box');
    expect(within(box).getByRole('heading', { name: 'What you can do here' })).toHaveClass('font-game');
    expect(box).toContainElement(screen.getByTestId('item-actions'));
  });
});
