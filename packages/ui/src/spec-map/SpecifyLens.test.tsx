import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { tagAc } from '@memex-ai-ac/vitest';
import { countUnresolvedDecisions } from '@memex/shared';
import type { Comment, Decision, DocSection } from '../api/types';
import type { SpecViewModel } from './specViewModel';

// spec-578 t-7 — the specify lens: the narrative at full width, each section's comments
// beside that section, and a callout only while decisions are open.
const AC = 'mindset-prod/memex-building-itself/specs/spec-578/acs';

vi.mock('../components/ChatContext', () => ({ useChat: () => ({ addContextChip: vi.fn() }) }));
vi.mock('../components/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', name: 'Tester' } }) }));
const api = vi.hoisted(() => ({ resolveComment: vi.fn(async () => ({})), deleteComment: vi.fn(async () => ({})) }));
vi.mock('../api/client', async (orig) => ({ ...(await orig<typeof import('../api/client')>()), ...api }));

import { SpecifyLens } from './SpecifyLens';

const section = (id: string, seq: number, title: string, content: string) =>
  ({ id, seq, sectionType: `t-${seq}`, title, content }) as unknown as DocSection;
/** A section-level comment (no anchor): its indicator sits at the top of its section. */
const comment = (id: string, seq: number, content: string, extra: Partial<Comment> = {}) =>
  ({
    id, seq, content, authorName: 'A reviewer', source: 'human', type: 'discussion',
    createdAt: '2026-09-30T10:00:00Z', resolvedAt: null, anchorSnippet: null, ...extra,
  }) as unknown as Comment;
const decision = (id: string, seq: number, status: Decision['status'], title = `Decision ${seq}`) =>
  ({ id, seq, title, status, options: [] }) as unknown as Decision;

function model(extra: Partial<SpecViewModel> = {}): SpecViewModel {
  return {
    doc: { id: 'doc', handle: 'spec-7', title: 'A Spec', docType: 'spec', status: 'specify' } as unknown as SpecViewModel['doc'],
    sections: [section('s1', 1, 'Overview', 'Why we build it.'), section('s2', 2, 'Design', 'How it looks.')],
    qaReports: [], decisions: [], acs: [], tasks: [], issues: [], links: [],
    commentsByItemId: new Map(),
    ...extra,
  };
}

function show(m: SpecViewModel, onOpenOnMap = vi.fn()) {
  render(<SpecifyLens model={m} canWrite canEdit onCommentsChange={vi.fn()} onOpenOnMap={onOpenOnMap} />);
  return onOpenOnMap;
}

beforeEach(() => vi.clearAllMocks());

describe('spec-578 ac-24: the specify lens reads the narrative, with comments beside each section', () => {
  it('renders no map: the narrative sections, in order', () => {
    tagAc(`${AC}/ac-24`);
    show(model());
    expect(screen.queryAllByTestId('map-node')).toHaveLength(0);
    const cards = screen.getAllByTestId('section-card');
    expect(cards.map((c) => c.getAttribute('data-section-id'))).toEqual(['s1', 's2']);
    expect(cards[0]).toHaveTextContent('Why we build it.');
  });

  it("each section's comments sit beside that section, in its rail, not in a trailing list", () => {
    tagAc(`${AC}/ac-24`);
    show(model({
      commentsByItemId: new Map([
        ['s1', [comment('c1', 1, 'On the overview')]],
        ['s2', [comment('c2', 2, 'On the design')]],
      ]),
    }));
    const r1 = screen.getByRole('complementary', { name: 'Comments on Overview' });
    const r2 = screen.getByRole('complementary', { name: 'Comments on Design' });
    expect(r1).toHaveTextContent('On the overview');
    expect(r1).not.toHaveTextContent('On the design');
    expect(r2).toHaveTextContent('On the design');
  });

  it('shows no open-decisions callout when no decision is open (candidates and resolved do not count)', () => {
    tagAc(`${AC}/ac-24`);
    show(model({ decisions: [decision('d1', 1, 'resolved'), decision('d2', 2, 'candidate'), decision('d3', 3, 'rejected')] }));
    expect(screen.queryByTestId('open-decisions-callout')).toBeNull();
  });

  it('a single open decision is named in the singular', () => {
    tagAc(`${AC}/ac-24`);
    show(model({ decisions: [decision('d1', 1, 'open', 'Cache layer')] }));
    expect(screen.getByTestId('open-decisions-callout')).toHaveTextContent('1 decision to settle — resolving it is what closes this phase.');
  });

  it('names each open decision in a callout, and each opens on the map', () => {
    tagAc(`${AC}/ac-24`);
    const onOpenOnMap = show(model({
      decisions: [decision('d1', 1, 'open', 'Cache layer'), decision('d2', 2, 'resolved'), decision('d3', 3, 'open', 'Retention')],
    }));
    const callout = screen.getByTestId('open-decisions-callout');
    expect(callout).toHaveTextContent('2 decisions to settle — resolving them is what closes this phase.');
    const buttons = within(callout).getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual(['dec-1 · Cache layer', 'dec-3 · Retention']);
    for (const b of buttons) expect(b).toHaveClass('verify-chip');
    fireEvent.click(buttons[1]);
    expect(onOpenOnMap).toHaveBeenCalledWith('d3');
  });

  it("counts open decisions exactly as the gate line does, whatever the statuses", () => {
    tagAc(`${AC}/ac-24`);
    const decisions = [
      decision('d1', 1, 'open'), decision('d2', 2, 'candidate'), decision('d3', 3, 'open'),
      decision('d4', 4, 'rejected'), decision('d5', 5, 'resolved'),
    ];
    show(model({ decisions }));
    const shown = within(screen.getByTestId('open-decisions-callout')).getAllByRole('button').length;
    expect(shown).toBe(countUnresolvedDecisions(decisions.map((d) => ({ id: d.id, status: d.status, createdAt: '', resolvedAt: null }))));
  });
});

describe('spec-578 t-7: comments on other items stay reachable', () => {
  it('lists each decision and task with open comments, each opening the map at it', () => {
    const onOpenOnMap = show(model({
      decisions: [decision('d1', 1, 'resolved'), decision('d2', 2, 'resolved')],
      tasks: [{ id: 't1', seq: 4, title: 'Build it', status: 'in_progress' }] as unknown as SpecViewModel['tasks'],
      commentsByItemId: new Map([
        ['s1', [comment('c1', 1, 'section note')]],
        ['d1', [comment('c2', 2, 'decision note'), comment('c3', 3, 'done', { resolvedAt: '2026-09-30T11:00:00Z' })]],
        ['d2', [comment('c5', 5, 'all done', { resolvedAt: '2026-09-30T11:00:00Z' })]],
        ['t1', [comment('c4', 4, 'task note')]],
      ]),
    }));
    const entries = within(screen.getByTestId('other-item-comments')).getAllByRole('button');
    expect(entries.map((b) => b.textContent)).toEqual(['dec-1 (1)', 't-4 (1)']);
    fireEvent.click(entries[1]);
    expect(onOpenOnMap).toHaveBeenCalledWith('t1');
  });

  it('says nothing when there are none', () => {
    show(model({ commentsByItemId: new Map([['s1', [comment('c1', 1, 'section note')]]]) }));
    expect(screen.queryByTestId('other-item-comments')).toBeNull();
  });
});

describe('spec-578 ac-52: the specify lens wears the prototype\'s reading layout (t-14)', () => {
  it('each section sits beside a rail of its open comments, counted', () => {
    tagAc(`${AC}/ac-52`);
    show(model({
      commentsByItemId: new Map([
        ['s1', [comment('c1', 1, 'On the overview'), comment('c9', 9, 'Settled', { resolvedAt: '2026-09-30T11:00:00Z' })]],
      ]),
    }));
    const rail = screen.getByRole('complementary', { name: 'Comments on Overview' });
    expect(within(rail).getByRole('heading', { name: 'Comments · 1' })).toBeInTheDocument();
    const cards = within(rail).getAllByTestId('rail-comment');
    expect(cards).toHaveLength(1);
    expect(cards[0]).toHaveTextContent('On the overview');
    expect(cards[0]).toHaveTextContent(/A reviewer/);
    const empty = screen.getByRole('complementary', { name: 'Comments on Design' });
    expect(empty).toHaveTextContent('No comments on this section.');
  });

  it('a section reads as a titled passage: its title in the display face, a "Focus chat" link, no number', () => {
    tagAc(`${AC}/ac-52`);
    show(model());
    const [s1] = screen.getAllByTestId('section-card');
    const title = within(s1).getByRole('heading', { level: 2 });
    expect(title).toHaveTextContent(/^Overview/);
    expect(title).toHaveClass('font-game');
    expect(within(s1).getByRole('button', { name: 'Focus chat' })).toBeVisible();
  });
});

describe('spec-578 t-14: the rail is the one place a section comment is read and acted on', () => {
  const withComments = () =>
    model({
      commentsByItemId: new Map([
        ['s1', [comment('c1', 1, 'Mine', { authorUserId: 'u1' } as Partial<Comment>), comment('c2', 2, 'Theirs', { authorUserId: 'u2' } as Partial<Comment>)]],
      ]),
    });

  it('no icon and no pop-up in the passage: the rail replaces them', () => {
    tagAc(`${AC}/ac-52`);
    show(withComments());
    const lens = screen.getByTestId('specify-lens');
    expect(lens.querySelector('[data-indicator-seq]')).toBeNull();
    expect(screen.queryByTestId('comment-popover')).toBeNull();
  });

  it('hovering a rail card marks its comment as the one highlighted in the passage', () => {
    tagAc(`${AC}/ac-24`);
    show(withComments());
    const [s1] = screen.getAllByTestId('section-card');
    const card = screen.getAllByTestId('rail-comment')[0];
    fireEvent.mouseEnter(card);
    expect(s1).toHaveAttribute('data-highlight-seq', '1');
    fireEvent.mouseLeave(card);
    expect(s1).not.toHaveAttribute('data-highlight-seq');
  });

  it('a writer resolves, copies a link to, and deletes their own comment from the rail', async () => {
    tagAc(`${AC}/ac-24`);
    const onCommentsChange = vi.fn();
    const writeText = vi.fn(async () => {});
    Object.assign(navigator, { clipboard: { writeText } });
    render(<SpecifyLens model={withComments()} canWrite canEdit onCommentsChange={onCommentsChange} onOpenOnMap={vi.fn()} />);
    const [mine, theirs] = screen.getAllByTestId('rail-comment');
    expect(within(theirs).queryByRole('button', { name: 'Delete' })).toBeNull();
    fireEvent.click(within(mine).getByRole('button', { name: 'Copy link to this comment' }));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('comment=c-1'));
    fireEvent.click(within(mine).getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(mine).getByRole('button', { name: 'Delete forever' }));
    await vi.waitFor(() => expect(api.deleteComment).toHaveBeenCalledWith('c1'));
    fireEvent.click(within(theirs).getByRole('button', { name: '✓ Done' }));
    await vi.waitFor(() => expect(api.resolveComment).toHaveBeenCalledWith('c2'));
    expect(onCommentsChange).toHaveBeenCalledTimes(2);
  });

  it('a reader without write access reads the rail, with no actions', () => {
    tagAc(`${AC}/ac-24`);
    render(<SpecifyLens model={withComments()} canWrite={false} canEdit={false} onCommentsChange={vi.fn()} onOpenOnMap={vi.fn()} />);
    for (const card of screen.getAllByTestId('rail-comment')) expect(within(card).queryAllByRole('button')).toHaveLength(0);
  });

  it('a comment link lands on its rail card: marked, scrolled to, its passage highlighted', () => {
    tagAc(`${AC}/ac-24`);
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    render(<SpecifyLens model={withComments()} canWrite canEdit onCommentsChange={vi.fn()} onOpenOnMap={vi.fn()} deepLinkCommentSeq={2} />);
    const [, theirs] = screen.getAllByTestId('rail-comment');
    expect(theirs).toHaveAttribute('aria-current', 'true');
    expect(scrollIntoView).toHaveBeenCalled();
    expect(screen.getAllByTestId('section-card')[0]).toHaveAttribute('data-highlight-seq', '2');
  });

  it('a long comment is clamped until "Show more"', () => {
    tagAc(`${AC}/ac-24`);
    const long = 'x'.repeat(400);
    show(model({ commentsByItemId: new Map([['s1', [comment('c1', 1, long)]]]) }));
    const card = screen.getByTestId('rail-comment');
    expect(card.textContent).not.toContain(long);
    fireEvent.click(within(card).getByRole('button', { name: 'Show more' }));
    expect(card.textContent).toContain(long);
  });
});

describe('spec-578 t-14 (#766 review M1): one highlight, owned by the lens, survives the other sections', () => {
  // jsdom has no CSS Custom Highlights: a stand-in registry records what is painted.
  class FakeHighlight { constructor(public range: Range) {} }
  const registry = new Map<string, FakeHighlight>();
  beforeEach(() => {
    registry.clear();
    vi.stubGlobal('CSS', { highlights: registry });
    vi.stubGlobal('Highlight', FakeHighlight);
  });
  afterEach(() => vi.unstubAllGlobals());

  const anchored = (id: string, seq: number, extra: Partial<Comment> = {}) =>
    comment(id, seq, `note ${seq}`, { anchorSnippet: 'x', ...extra } as Partial<Comment>);
  const threeSections = () =>
    model({
      sections: [
        section('s1', 1, 'Overview', 'Intro. [^c-1s]The first passage holds the answer.[^c-1e] Outro.'),
        section('s2', 2, 'Design', 'Intro. [^c-2s]The second passage is a detail.[^c-2e] Outro.'),
        section('s3', 3, 'Operations', 'Intro. [^c-3s]The third passage is a footnote.[^c-3e] Outro.'),
      ],
      commentsByItemId: new Map([
        ['s1', [anchored('c1', 1)]],
        ['s2', [anchored('c2', 2)]],
        ['s3', [anchored('c3', 3)]],
      ]),
    });
  const painted = () => registry.get('geo-anchor')?.range.toString() ?? '';

  it('a comment link into the FIRST of three sections keeps its passage painted', () => {
    tagAc(`${AC}/ac-24`);
    render(<SpecifyLens model={threeSections()} canWrite canEdit onCommentsChange={vi.fn()} onOpenOnMap={vi.fn()} deepLinkCommentSeq={1} />);
    expect(painted()).toContain('The first passage holds the answer.');
  });

  it('hovering then leaving a card in another section hands the highlight back to the linked passage', () => {
    tagAc(`${AC}/ac-24`);
    render(<SpecifyLens model={threeSections()} canWrite canEdit onCommentsChange={vi.fn()} onOpenOnMap={vi.fn()} deepLinkCommentSeq={1} />);
    const cards = screen.getAllByTestId('rail-comment');
    fireEvent.mouseEnter(cards[2]);
    expect(painted()).toContain('The third passage is a footnote.');
    fireEvent.mouseLeave(cards[2]);
    expect(painted()).toContain('The first passage holds the answer.');
  });

  it('with no link and no hover, nothing is painted', () => {
    tagAc(`${AC}/ac-24`);
    show(threeSections());
    const cards = screen.getAllByTestId('rail-comment');
    fireEvent.mouseEnter(cards[1]);
    fireEvent.mouseLeave(cards[1]);
    expect(registry.has('geo-anchor')).toBe(false);
  });
});
