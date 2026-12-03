// spec-666 t-3 — the Decisions card, mounted as the Spec page renders it (std-45):
// status as a pill in a meta row above the title, a decided item leading with what
// was decided and ONE "Why", the context folded under "Background", and an open
// item's options as lettered cards with no "Recommended" marker.
import { describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { Decision } from '../api/types';
import type { SpecViewModel } from '../spec-map/specViewModel';
import { SpecPageCtx, type SpecPageContext } from './pageContext';
import { DecisionCard } from './SpecBlocks';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-666/acs/ac-${n}`;
const NOW = Date.parse('2026-12-02T12:00:00Z');
const DAY = 86_400_000;

function ctx(over: Partial<SpecPageContext> = {}): SpecPageContext {
  return {
    model: { doc: { id: 'doc', handle: 'spec-1', title: 'T' }, commentsByItemId: new Map() } as unknown as SpecViewModel,
    activity: [],
    now: NOW,
    canWrite: true,
    authorName: 'Tester',
    orgBlocks: [],
    agentConnected: true,
    composingOn: null,
    setComposingOn: vi.fn(),
    reload: vi.fn(),
    toast: vi.fn(),
    showPrompt: vi.fn(),
    openDetails: new Set(),
    toggleDetails: vi.fn(),
    openItem: vi.fn(),
    handleOf: () => undefined,
    linkedCommentId: null,
    mentions: {},
    ...over,
  };
}

function decision(over: Partial<Decision> = {}): Decision {
  return {
    id: 'd1',
    docId: 'doc',
    seq: 1,
    title: 'Queue substrate: Postgres table drained with SKIP LOCKED, or an external queue (Pub/Sub / Cloud Tasks)?',
    context: 'Recommendation in review: Postgres, which keeps the **zero-dependency** posture.',
    status: 'resolved',
    resolution:
      '**Postgres.** The queue is the `test_events` table itself. A worker drains it with `FOR UPDATE SKIP LOCKED`.\n\nWhy:\n\n- No new infrastructure, so int and prod stay identical.\n- The writes are batched, so DB load goes down.',
    resolvedAt: new Date(NOW - 3 * DAY).toISOString(),
    createdAt: new Date(NOW - 5 * DAY).toISOString(),
    options: null,
    chosenOptionIndex: null,
    ...over,
  };
}

function mount(d: Decision, page = ctx()) {
  render(
    <MemoryRouter>
      <SpecPageCtx.Provider value={page}>
        <DecisionCard decision={d} />
      </SpecPageCtx.Provider>
    </MemoryRouter>,
  );
  return screen.getByTestId('decision-card');
}

describe('DecisionCard header: status pill in a meta row (ac-2, ac-6)', () => {
  it('puts the status pill and handle in a meta row before the title, never inside the heading', () => {
    tagAc(AC(2));
    tagAc(AC(6));
    const card = mount(decision());
    const heading = within(card).getByRole('heading', { level: 3 });
    const pill = within(card).getByTestId('decision-status');
    const meta = within(card).getByTestId('decision-meta');

    expect(pill).toHaveTextContent('Decided');
    expect(meta).toContainElement(pill);
    expect(heading).not.toContainElement(pill);
    expect(heading.contains(meta)).toBe(false);
    // The meta row comes before the title in reading order.
    expect(meta.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The pill keeps its own line box: it cannot wrap into the title.
    expect(pill.className).toMatch(/\bwhitespace-nowrap\b/);
    expect(pill.className).toMatch(/\brounded-full\b/);
    // The heading is the title alone, in one type style.
    expect(heading).toHaveTextContent(/^Queue substrate/);
    expect(heading.querySelector('.font-mono')).toBeNull();
  });

  it('shows the handle in the body font with the age from the decision timestamps', () => {
    tagAc(AC(2));
    tagAc(AC(6));
    const card = mount(decision());
    const handle = within(card).getByTestId('decision-handle');
    expect(handle).toHaveTextContent('dec-1 · decided 3 days ago');
    expect(handle.className).not.toMatch(/font-mono/);
    // No monospace anywhere in the header: only code is mono.
    expect(within(card).getByTestId('decision-meta').querySelector('.font-mono')).toBeNull();
  });

  it('omits the age rather than inventing one when there is no timestamp', () => {
    tagAc(AC(6));
    const card = mount(decision({ resolvedAt: null }));
    expect(within(card).getByTestId('decision-handle')).toHaveTextContent(/^dec-1$/);
  });

  it('keeps candidate and rejected statuses, each with its own pill and rule', () => {
    tagAc(AC(2));
    tagAc(AC(6));
    const candidate = mount(decision({ status: 'candidate', resolution: null, resolvedAt: null }));
    expect(within(candidate).getByTestId('decision-status')).toHaveTextContent('Proposed');
    expect(within(candidate).getByTestId('decision-handle')).toHaveTextContent('dec-1 · raised 5 days ago');
    expect(within(candidate).getByTestId('decision-rule').className).toMatch(/bg-status-warning-border/);
    cleanup();

    const rejected = mount(decision({ status: 'rejected', resolution: 'Why: out of scope for this Spec.' }));
    expect(within(rejected).getByTestId('decision-status')).toHaveTextContent('Rejected');
    expect(within(rejected).getByTestId('decision-rule').className).toMatch(/bg-edge-strong/);
    expect(within(rejected).getAllByText(/^Why:?$/)).toHaveLength(1);
    expect(within(rejected).getByTestId('decision-why')).toHaveTextContent(/^out of scope for this Spec\.$/);
  });
});

describe('a decided item leads with its outcome, then one Why (ac-3, ac-7)', () => {
  it('renders Decision (the resolution lead), then a single Why without repeating the resolution\'s own "Why:"', () => {
    tagAc(AC(3));
    tagAc(AC(7));
    const card = mount(decision());
    expect(within(card).getByText('Decision')).toBeInTheDocument();
    expect(within(card).getByTestId('decision-outcome')).toHaveTextContent(/^Postgres$/);
    // "Why" appears exactly once: the card's label, never the resolution's heading too.
    expect(within(card).getAllByText(/^Why:?$/)).toHaveLength(1);
    const why = within(card).getByTestId('decision-why');
    expect(why).toHaveTextContent('No new infrastructure');
    expect(why).not.toHaveTextContent(/Why/);
    // The detail between the lead and the Why sits under the Decision, not under Why.
    expect(why).not.toHaveTextContent('test_events');
    expect(card).toHaveTextContent('The queue is the test_events table itself.');
    // Decision comes before Why.
    const outcome = within(card).getByTestId('decision-outcome');
    expect(outcome.compareDocumentPosition(why) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('handles an inline "**Why:**" label and a "## Why" heading the same way', () => {
    tagAc(AC(7));
    const inline = mount(decision({ resolution: '**Redis.**\n\n**Why:** it is already running.' }));
    expect(within(inline).getByTestId('decision-outcome')).toHaveTextContent(/^Redis$/);
    expect(within(inline).getAllByText(/^Why:?$/)).toHaveLength(1);
    expect(within(inline).getByTestId('decision-why')).toHaveTextContent(/^it is already running\.$/);
    cleanup();

    const heading = mount(decision({ resolution: 'Use Redis.\n\n## Why\n\nIt is already running.' }));
    expect(within(heading).getByTestId('decision-outcome')).toHaveTextContent(/^Use Redis\.$/);
    expect(within(heading).getAllByText(/^Why:?$/)).toHaveLength(1);
  });

  it('uses the chosen option as the Decision and the resolution as the Why', () => {
    tagAc(AC(3));
    tagAc(AC(7));
    const card = mount(
      decision({
        options: [{ label: 'CSV' }, { label: 'Parquet' }],
        chosenOptionIndex: 0,
        resolution: 'CSV first; Parquet behind a flag.',
      }),
    );
    expect(within(card).getByTestId('decision-outcome')).toHaveTextContent(/^CSV$/);
    expect(within(card).getByTestId('decision-why')).toHaveTextContent('CSV first; Parquet behind a flag.');
    const considered = within(card).getByRole('list', { name: 'Options considered' });
    expect(within(considered).getAllByRole('listitem')[0]).toHaveTextContent('Chosen');
    expect(within(considered).getAllByRole('listitem')[1]).not.toHaveTextContent('Chosen');
  });

  it('folds the pre-decision context under a collapsed, keyboard-operable Background', () => {
    tagAc(AC(3));
    tagAc(AC(7));
    const card = mount(decision());
    const background = within(card).getByTestId('decision-background');
    expect(background.tagName).toBe('DETAILS');
    expect(background).not.toHaveAttribute('open');
    const summary = background.querySelector('summary');
    expect(summary).toHaveTextContent('Background');
    expect(background).toHaveTextContent('Recommendation in review');
    // A native <summary> is focusable and toggles its <details> from the keyboard.
    summary!.focus();
    expect(document.activeElement).toBe(summary);
    fireEvent.click(summary!);
    expect(background).toHaveAttribute('open');
  });

  it('renders decision prose with the neutral card variant (calm code, plain spec-ref state)', () => {
    tagAc(AC(3));
    const card = mount(decision());
    const prose = card.querySelectorAll('[data-variant="card"]');
    expect(prose.length).toBeGreaterThan(0);
    for (const el of prose) {
      expect(el.className).toMatch(/\[&_:not\(pre\)>code\]:!text-heading/);
      expect(el.className).toMatch(/\[&_\[data-testid=spec-ref-pill\]>span\+span\]:!bg-transparent/);
    }
    expect(within(card).getByText('test_events').tagName).toBe('CODE');
  });

  it('keeps the anchor id and the Comment control', () => {
    tagAc(AC(7));
    const page = ctx();
    const card = mount(decision(), page);
    expect(card).toHaveAttribute('id', 'dec-1');
    fireEvent.click(within(card).getByRole('button', { name: 'Comment on dec-1' }));
    expect(page.setComposingOn).toHaveBeenCalledWith('d1');
  });
});

describe('an open decision lays out its options as lettered cards (ac-3, ac-8)', () => {
  const openDec = () =>
    decision({
      seq: 5,
      title: 'Drain batch size: a fixed 500 rows, or adaptive to queue lag?',
      status: 'open',
      context: 'The worker needs a chunk size. A large chunk holds row locks **longer**.',
      resolution: null,
      resolvedAt: null,
      createdAt: new Date(NOW - 30 * 60_000).toISOString(),
      options: [
        { label: 'Fixed 500 rows per chunk', trade_offs: 'Predictable lock time; slow to catch up after an outage.' },
        { label: 'Adaptive: 100 to 2,000 rows by lag', trade_offs: 'Catches up fast; one more thing to tune and test.' },
      ],
    });

  it('renders each option as a lettered card with its trade-offs, and no Recommended marker', () => {
    tagAc(AC(3));
    tagAc(AC(8));
    const card = mount(openDec());
    expect(within(card).getByTestId('decision-status')).toHaveTextContent('Needs a decision');
    expect(within(card).getByTestId('decision-handle')).toHaveTextContent('dec-5 · raised 30 min ago');
    // The context is shown openly on an open item, not folded.
    expect(within(card).queryByTestId('decision-background')).toBeNull();
    expect(card.querySelector('strong')).toHaveTextContent('longer');

    const opts = within(card).getAllByTestId('decision-option');
    expect(opts).toHaveLength(2);
    expect(opts[0]).toHaveTextContent(/^AFixed 500 rows per chunkPredictable lock time/);
    expect(opts[1]).toHaveTextContent(/^BAdaptive: 100 to 2,000 rows by lagCatches up fast/);
    expect(card).not.toHaveTextContent(/Recommended/i);
    // Open items have no Decision / Why yet.
    expect(within(card).queryByText('Decision')).toBeNull();
    expect(within(card).queryByText(/^Why:?$/)).toBeNull();
  });

  it('colours the card only with theme token classes: no hardcoded hex (std-49)', () => {
    tagAc(AC(8));
    const card = mount(openDec());
    expect(within(card).getByTestId('decision-rule').className).toMatch(/bg-status-warning-border/);
    expect(within(card).getByTestId('decision-status').className).toMatch(/text-status-warning-text/);
    for (const el of [card, ...card.querySelectorAll('*')]) {
      const cls = el.getAttribute('class') ?? '';
      expect(cls).not.toMatch(/#[0-9a-f]{3,8}\b/i);
      expect(el.getAttribute('style') ?? '').not.toMatch(/#[0-9a-f]{3,8}\b/i);
    }
  });
});
