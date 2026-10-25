// spec-590 t-17 — the In progress view as the milestone page's shell renders it: the
// facts, the original plan line, Order of work and Scope changes, kept live from the
// stream without polling.
//
//   ac-6   the page shows the progress facts while in progress (spec-592 t-7 adds the
//          burn-up below them; its own suite is MilestoneProgressView.spec-592).
//   ac-12  with the original plan line, never bare.
//   ac-5   Order of work is the not-Done Specs in board order, reorderable here; a
//          placement elsewhere (the board, `spec place`) refetches the milestone, throttled
//          to about once a second: one read per burst, never a poll (std-39 cl-6). A move
//          here holds the page's live refetches until it settles. Member Specs' document
//          events are the shell's (useMilestoneDetail), not this view's.
//   ac-8   Scope changes are shown.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, createEvent, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { memberSpec, milestoneDetail } from '../../../../test/milestoneFixtures';
import type { MilestoneDetail } from '../../../../api/milestones';
import type { DocChange } from '../../../../hooks/useDocChangeStream';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

const stream = vi.hoisted(() => ({
  onEvent: null as null | ((changes: DocChange[] | null) => void),
  docIds: [] as unknown[],
}));
vi.mock('../../../../hooks/useDocChangeStream', () => ({
  useDocChangeStream: (docId: unknown, onEvent: (changes: DocChange[] | null) => void) => {
    stream.docIds.push(docId);
    stream.onEvent = onEvent;
  },
}));
vi.mock('../../../../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn() }) }));
// spec-591 t-12: the view's Milestone acceptance reads the signed-in person.
vi.mock('../../../AuthContext', () => ({ useAuth: () => ({ token: 't', user: { id: 'u-ada', name: 'Ada Quill' } }) }));

// spec-592 t-7: the burn-up's read stays pending here; its suite is MilestoneProgressView.spec-592.
const api = vi.hoisted(() => ({ orderMilestoneSpecs: vi.fn(), fetchMilestoneBurnup: vi.fn(() => new Promise(() => undefined)) }));
vi.mock('../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../api/milestones')>();
  return { ...actual, ...api };
});

import { MilestoneProgressView } from './MilestoneProgressView';

const PLAN_TEXT = 'Original plan · recorded 10 Oct 2026, when the milestone started · 2 Specs · 1 AC · target 30 Oct 2026';

function inProgress(): MilestoneDetail {
  return milestoneDetail({
    stage: 'in_progress',
    startedAt: '2026-10-10T09:00:00.000Z',
    statusText: '9 days to target',
    specs: [memberSpec(11, 'build'), memberSpec(12, 'done'), memberSpec(13, 'specify')],
    originalPlan: {
      targetDate: '2026-10-30',
      specs: [],
      acs: [],
      recordedAt: '2026-10-10T09:00:00.000Z',
      specCount: 2,
      acCount: 1,
      text: PLAN_TEXT,
    },
    facts: {
      specsDone: {
        done: 1,
        total: 3,
        doneEarlier: 0,
        inVerify: 0,
        inBuild: 1,
        notStarted: 1,
        text: '1/3',
        breakdown: '1 in Build · 1 not started',
      },
      acsAccepted: { accepted: 0, total: 1, text: '0/1' },
      scope: { specCount: 3, joined: 1, left: 0, text: '+1 / −0 against the original plan' },
      target: { targetDate: '2026-10-30', daysToTarget: 9, daysText: '9 days to target', label: 'Due 30 Oct' },
    },
  });
}

function renderView(canWrite = true, hold: () => () => void = () => () => undefined) {
  const onChanged = vi.fn();
  render(
    <MemoryRouter>
      <MilestoneProgressView milestone={inProgress()} canWrite={canWrite} onChanged={onChanged} hold={hold} />
    </MemoryRouter>,
  );
  return { onChanged };
}

const emit = (changes: DocChange[] | null) => act(() => stream.onEvent?.(changes));

beforeEach(() => {
  api.orderMilestoneSpecs.mockReset();
  stream.onEvent = null;
  stream.docIds = [];
});
afterEach(() => {
  vi.useRealTimers();
});

describe('spec-590 t-17: the In progress view', () => {
  it('shows the facts, the original plan line, Order of work and Scope changes', () => {
    tagAc(AC(6));
    tagAc(AC(12));
    tagAc(AC(5));
    tagAc(AC(8));
    renderView();
    const view = screen.getByTestId('milestone-progress-view');
    expect(screen.getByTestId('milestone-fact-specs')).toHaveTextContent('1/3');
    expect(screen.getByTestId('milestone-fact-acs')).toHaveTextContent('0/1');
    expect(screen.getByTestId('milestone-fact-scope')).toHaveTextContent('+1 / −0 against the original plan');
    expect(screen.getByTestId('milestone-fact-target')).toHaveTextContent('9 days to target');
    expect(screen.getByTestId('milestone-original-plan')).toHaveTextContent(PLAN_TEXT);
    expect(screen.getByRole('heading', { name: 'Order of work' })).toBeInTheDocument();
    expect(screen.getAllByTestId('milestone-order-row').map((r) => r.getAttribute('data-handle'))).toEqual([
      'spec-11',
      'spec-13',
    ]);
    expect(screen.getByRole('heading', { name: 'Scope changes' })).toBeInTheDocument();
    // spec-592 t-7: the burn-up now sits in the view too.
    expect(within(view).getByTestId('milestone-burnup')).toBeInTheDocument();
  });
});

describe('spec-590 t-17: live, from the Memex stream (std-8, std-39)', () => {
  it('listens to the whole Memex stream', () => {
    tagAc(AC(5));
    renderView();
    expect(stream.docIds).toContain(null);
  });

  it('a placement elsewhere refetches the milestone, once per burst, at most about once a second', () => {
    tagAc(AC(5));
    vi.useFakeTimers();
    const { onChanged } = renderView();

    emit([{ entity: 'spec_placement', action: 'updated' }]);
    act(() => vi.advanceTimersByTime(0));
    expect(onChanged).toHaveBeenCalledTimes(1);

    emit([{ entity: 'spec_placement', action: 'updated' }]);
    emit([{ entity: 'spec_placement', action: 'updated' }]);
    act(() => vi.advanceTimersByTime(500));
    expect(onChanged).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(600));
    expect(onChanged).toHaveBeenCalledTimes(2);

    act(() => vi.advanceTimersByTime(5_000));
    expect(onChanged).toHaveBeenCalledTimes(2); // never a poll
  });

  it('a reconnect (what changed is unknown) refetches too', () => {
    tagAc(AC(5));
    vi.useFakeTimers();
    const { onChanged } = renderView();
    emit(null);
    act(() => vi.advanceTimersByTime(1_000));
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("leaves documents and the milestone's own events to the shell's stream", () => {
    tagAc(AC(5));
    vi.useFakeTimers();
    const { onChanged } = renderView();
    emit([{ entity: 'document', action: 'updated' }]);
    emit([{ entity: 'comment', action: 'created' }]);
    emit([{ entity: 'milestone', action: 'spec_joined' }]);
    act(() => vi.advanceTimersByTime(2_000));
    expect(onChanged).not.toHaveBeenCalled();
  });
});

describe('spec-590 t-17: an Order of work move holds live refetches', () => {
  function dataTransfer() {
    const store = new Map<string, string>();
    return {
      effectAllowed: 'all',
      dropEffect: 'none',
      setData: (k: string, v: string) => store.set(k, v),
      getData: (k: string) => store.get(k) ?? '',
    };
  }

  function dragLastToTop() {
    const rows = () => screen.getAllByTestId('milestone-order-row');
    const dt = dataTransfer();
    // Pressed on the grip, as journey-103 does; the drag source is the whole row around it.
    fireEvent.dragStart(within(rows()[rows().length - 1]!).getByTestId('milestone-order-drag-handle'), {
      dataTransfer: dt,
    });
    for (const type of ['dragOver', 'drop'] as const) {
      const ev = createEvent[type](rows()[0]!, { dataTransfer: dt });
      Object.defineProperty(ev, 'clientY', { value: -1 });
      fireEvent(rows()[0]!, ev);
    }
  }

  it("takes the shell's hold while the move is in flight, and reads the milestone once when it settles", async () => {
    tagAc(AC(5));
    let settle!: () => void;
    api.orderMilestoneSpecs.mockReturnValueOnce(
      new Promise((resolve) => {
        settle = () => resolve({ id: 'id-4', handle: 'ms-4', order: ['spec-13', 'spec-11'], moved: ['spec-13'] });
      }),
    );
    const release = vi.fn();
    const hold = vi.fn(() => release);
    const { onChanged } = renderView(true, hold);

    dragLastToTop();
    expect(api.orderMilestoneSpecs).toHaveBeenCalledWith('ms-4', ['spec-13', 'spec-11']);
    expect(hold).toHaveBeenCalledTimes(1);

    // Its own placement event arrives mid-write: held, not read.
    emit([{ entity: 'spec_placement', action: 'updated' }]);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(onChanged).not.toHaveBeenCalled();

    await act(async () => settle());
    expect(release).toHaveBeenCalledTimes(1);
    expect(onChanged).toHaveBeenCalledTimes(1); // the settle's read covers what was held
  });

  function orderWrite() {
    let settle!: () => void;
    api.orderMilestoneSpecs.mockReturnValueOnce(
      new Promise((resolve) => {
        settle = () => resolve({ id: 'id-4', handle: 'ms-4', order: ['spec-13', 'spec-11'], moved: ['spec-13'] });
      }),
    );
    return { settle: () => settle() };
  }

  it("a move cancels a placement refetch already scheduled; the move's own read covers it", async () => {
    tagAc(AC(5));
    vi.useFakeTimers();
    const write = orderWrite();
    const { onChanged } = renderView();

    emit([{ entity: 'spec_placement', action: 'updated' }]); // a refetch is now scheduled
    dragLastToTop(); // the hold cancels it
    act(() => vi.advanceTimersByTime(2_000));
    expect(onChanged).not.toHaveBeenCalled();

    await act(async () => write.settle());
    expect(onChanged).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(2_000));
    expect(onChanged).toHaveBeenCalledTimes(1); // nothing read twice
  });

  it("ignores its own move's placement echo for a moment after it settles, then listens again", async () => {
    tagAc(AC(5));
    vi.useFakeTimers();
    const write = orderWrite();
    const { onChanged } = renderView();

    dragLastToTop();
    await act(async () => write.settle());
    expect(onChanged).toHaveBeenCalledTimes(1);

    act(() => vi.advanceTimersByTime(300));
    emit([{ entity: 'spec_placement', action: 'updated' }]); // the move's own SSE echo
    act(() => vi.advanceTimersByTime(3_000));
    expect(onChanged).toHaveBeenCalledTimes(1);

    emit([{ entity: 'spec_placement', action: 'updated' }]); // a placement elsewhere, later
    act(() => vi.advanceTimersByTime(1_000));
    expect(onChanged).toHaveBeenCalledTimes(2);
  });
});
