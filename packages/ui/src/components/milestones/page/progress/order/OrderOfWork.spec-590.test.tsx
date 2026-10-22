// spec-590 t-17 — the In progress view's Order of work.
//
//   ac-5   the milestone's not-Done Specs in board order, reorderable from the milestone
//          page: a drag sends the milestone's FULL new list to milestone order.
//   ac-45  every row's ⋯ menu (Move to top / Move up / Move down) is keyboard-reachable
//          and makes the same write as the drag.
// Plus: the move shows at once and rolls back on a refusal, whose message (it carries the
// current list, ac-34) is shown as sent and re-syncs the page; focus comes back to the
// moved row's ⋯ button; a live region announces the move; milestone.order_drag is
// tracked for both paths with no props; a read-only visitor gets no drag and no menu.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { memberSpec, milestoneDetail } from '../../../../../test/milestoneFixtures';
import type { MilestoneDetail, MilestoneOrdered, MilestoneSpecView } from '../../../../../api/milestones';
import { ApiError } from '../../../../../api/errors';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

const api = vi.hoisted(() => ({ orderMilestoneSpecs: vi.fn() }));
vi.mock('../../../../../api/milestones', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../../api/milestones')>();
  return { ...actual, ...api };
});

const track = vi.hoisted(() => vi.fn());
vi.mock('../../../../../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track }) }));

import { OrderOfWork } from './OrderOfWork';

// Board order: spec-21 (done) sits between the not-Done ones, as the board can show it.
const SPECS: MilestoneSpecView[] = [
  memberSpec(11, 'build', { title: 'Quarry search' }),
  memberSpec(21, 'done', { title: 'Lantern export' }),
  memberSpec(12, 'specify', { title: 'Harbour billing' }),
  memberSpec(13, 'draft', { title: 'Northwind sync' }),
];

function inProgress(specs: MilestoneSpecView[] = SPECS): MilestoneDetail {
  return milestoneDetail({ stage: 'in_progress', startedAt: '2026-10-10T09:00:00.000Z', specs });
}

const noHold = () => () => undefined;

function renderOrder(milestone = inProgress(), canWrite = true) {
  const onChanged = vi.fn();
  const view = render(
    <MemoryRouter>
      <OrderOfWork milestone={milestone} canWrite={canWrite} onChanged={onChanged} hold={noHold} />
    </MemoryRouter>,
  );
  const rerender = (next: MilestoneDetail) =>
    view.rerender(
      <MemoryRouter>
        <OrderOfWork milestone={next} canWrite={canWrite} onChanged={onChanged} hold={noHold} />
      </MemoryRouter>,
    );
  return { onChanged, rerender };
}

const rows = () => screen.getAllByTestId('milestone-order-row');
const rowHandles = () => rows().map((r) => r.getAttribute('data-handle'));
const menuButton = (title: string) => screen.getByRole('button', { name: `Re-order ${title}` });
const ordered = (order: string[]): MilestoneOrdered => ({ id: 'id-4', handle: 'ms-4', order, moved: [] });

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function dataTransfer() {
  const store = new Map<string, string>();
  return {
    effectAllowed: 'all',
    dropEffect: 'none',
    setData: (k: string, v: string) => store.set(k, v),
    getData: (k: string) => store.get(k) ?? '',
  };
}

/** Drag row `from` onto the upper or lower half of row `on` (jsdom rects are zeros). */
function dragOnto(from: number, on: number, half: 'upper' | 'lower') {
  const dt = dataTransfer();
  fireEvent.dragStart(rows()[from]!, { dataTransfer: dt });
  for (const type of ['dragOver', 'drop'] as const) {
    const target = rows()[on]!;
    const ev = createEvent[type](target, { dataTransfer: dt });
    Object.defineProperty(ev, 'clientY', { value: half === 'upper' ? -1 : 1 });
    fireEvent(target, ev);
  }
}

async function focusMenuOf(user: ReturnType<typeof userEvent.setup>, title: string) {
  const button = menuButton(title);
  while (document.activeElement !== button) await user.tab();
}

beforeEach(() => {
  api.orderMilestoneSpecs.mockReset();
  track.mockReset();
});

describe('spec-590 t-17: what Order of work lists', () => {
  it('lists only the not-Done Specs, in board order, with no order numbers', () => {
    tagAc(AC(5));
    renderOrder();
    const list = screen.getByRole('list', { name: 'Order of work' });
    expect(list).toHaveAttribute('data-testid', 'milestone-order-of-work');
    expect(rowHandles()).toEqual(['spec-11', 'spec-12', 'spec-13']);
    expect(rows()[0]).toHaveTextContent('spec-11');
    expect(rows()[0]).toHaveTextContent('Quarry search');
    expect(rows()[0]).toHaveTextContent('Build');
    expect(rows()[0]).not.toHaveTextContent(/^\s*1\b/);
  });

  it('says so when nothing is left to order', () => {
    tagAc(AC(5));
    renderOrder(inProgress([memberSpec(21, 'done')]));
    expect(screen.queryAllByTestId('milestone-order-row')).toHaveLength(0);
    expect(screen.getByTestId('milestone-order-empty')).toHaveTextContent('Every Spec in this milestone is Done.');
  });
});

describe('spec-590 t-31: Order of work as in the prototype (item 28)', () => {
  it('is headed in the section-label style with the prototype helper line', () => {
    tagAc(AC(5));
    renderOrder();
    const heading = screen.getByRole('heading', { name: 'Order of work' });
    expect(heading.className).toContain('uppercase');
    expect(screen.getByTestId('milestone-order-helper')).toHaveTextContent(
      'The same order as every board. Drag to reorder.',
    );
  });

  it('shows each row as a Spec row: phase glyph, handle above title, phase pill, with the grip and ⋯ menu kept', () => {
    tagAc(AC(5));
    tagAc(AC(45));
    renderOrder();
    const row = rows()[0]!;
    const glyph = row.querySelector('svg[data-glyph]');
    expect(glyph).toHaveAttribute('data-shape', 'square');
    expect(glyph?.querySelector('[data-fill]')).toHaveAttribute('data-fill', 'active'); // Build
    expect(within(row).getByTestId('spec-row-handle')).toHaveTextContent('spec-11');
    expect(within(row).getByTestId('spec-row-title')).toHaveTextContent('Quarry search');
    expect(within(row).getByRole('link', { name: 'Quarry search' })).toHaveAttribute('href', '/specs/spec-11');
    expect(within(row).getByTestId('spec-row-phase')).toHaveTextContent('Build');
    // The whole row drags, as on the board and the Milestones page; the grip is a visual
    // cue, and the title link does not start a link drag of its own.
    expect(row).toHaveAttribute('draggable', 'true');
    const grip = within(row).getByTestId('milestone-order-drag-handle');
    expect(grip).not.toHaveAttribute('draggable');
    expect(within(row).getByRole('link', { name: 'Quarry search' })).toHaveAttribute('draggable', 'false');
    // The grip leads, then the glyph and the phase pill, and the ⋯ menu trails.
    const order = [grip, glyph!, within(row).getByTestId('spec-row-phase'), menuButton('Quarry search')];
    order.slice(1).forEach((el, i) =>
      expect(order[i]!.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(),
    );
  });

  it('a whole-row drag shows the drop line where it would land, over any part of a row', () => {
    tagAc(AC(5));
    api.orderMilestoneSpecs.mockResolvedValueOnce(ordered([]));
    renderOrder();
    const dt = dataTransfer();
    fireEvent.dragStart(rows()[2]!, { dataTransfer: dt });
    expect(rows()[2]).toHaveClass('opacity-40');

    // dragover lands on whatever is under the pointer: here the first row's title.
    const title = within(rows()[0]!).getByTestId('spec-row-title');
    const over = createEvent.dragOver(title, { dataTransfer: dt });
    Object.defineProperty(over, 'clientY', { value: -1 });
    fireEvent(title, over);
    expect(screen.getAllByTestId('milestone-order-drop-line')).toHaveLength(1);
    expect(within(rows()[0]!).getByTestId('milestone-order-drop-line')).toBeInTheDocument();

    const drop = createEvent.drop(title, { dataTransfer: dt });
    Object.defineProperty(drop, 'clientY', { value: -1 });
    fireEvent(title, drop);
    expect(api.orderMilestoneSpecs).toHaveBeenCalledWith('ms-4', ['spec-13', 'spec-11', 'spec-12']);
    expect(screen.queryByTestId('milestone-order-drop-line')).toBeNull();
  });

  it('a drag that starts on the title link moves the row too (the row is the drag source)', () => {
    tagAc(AC(5));
    api.orderMilestoneSpecs.mockResolvedValueOnce(ordered([]));
    renderOrder();
    const dt = dataTransfer();
    fireEvent.dragStart(within(rows()[2]!).getByRole('link', { name: 'Northwind sync' }), { dataTransfer: dt });
    const drop = createEvent.drop(rows()[0]!, { dataTransfer: dt });
    Object.defineProperty(drop, 'clientY', { value: -1 });
    fireEvent(rows()[0]!, drop);
    expect(api.orderMilestoneSpecs).toHaveBeenCalledWith('ms-4', ['spec-13', 'spec-11', 'spec-12']);
  });

  it('a dragover or drop with no drag of a row in progress is not accepted', () => {
    tagAc(AC(5));
    renderOrder();
    const dt = dataTransfer();
    dt.setData('text/plain', 'spec-13');
    const over = createEvent.dragOver(rows()[0]!, { dataTransfer: dt });
    fireEvent(rows()[0]!, over);
    expect(over.defaultPrevented).toBe(false);
    expect(screen.queryByTestId('milestone-order-drop-line')).toBeNull();
    const drop = createEvent.drop(rows()[0]!, { dataTransfer: dt });
    fireEvent(rows()[0]!, drop);
    expect(drop.defaultPrevented).toBe(false);
    expect(api.orderMilestoneSpecs).not.toHaveBeenCalled();
  });
});

describe('spec-590 t-31: the gaps between cards are drop zones too', () => {
  // Rows 40px tall, 10px apart: row i spans [50i, 50i + 40]; the gaps are at 40–50, 90–100.
  function layOut() {
    rows().forEach((li, i) => {
      li.getBoundingClientRect = () =>
        ({ top: 50 * i, bottom: 50 * i + 40, height: 40, left: 0, right: 400, width: 400, x: 0, y: 50 * i }) as DOMRect;
    });
  }

  function onList(type: 'dragOver' | 'drop' | 'dragLeave', clientY: number, dt: ReturnType<typeof dataTransfer>) {
    const list = screen.getByTestId('milestone-order-of-work');
    const ev = createEvent[type](list, { dataTransfer: dt, relatedTarget: null });
    Object.defineProperty(ev, 'clientY', { value: clientY });
    fireEvent(list, ev);
    return ev;
  }

  it('a drop on the list between two cards lands in that gap', () => {
    tagAc(AC(5));
    api.orderMilestoneSpecs.mockResolvedValueOnce(ordered([]));
    renderOrder();
    layOut();
    const dt = dataTransfer();
    fireEvent.dragStart(rows()[0]!, { dataTransfer: dt });
    const overRow = createEvent.dragOver(rows()[1]!, { dataTransfer: dt });
    Object.defineProperty(overRow, 'clientY', { value: 55 }); // upper half of spec-12: gap 1, where spec-11 sits
    fireEvent(rows()[1]!, overRow);

    const over = onList('dragOver', 95, dt); // between spec-12 and spec-13: gap 2
    expect(over.defaultPrevented).toBe(true);
    expect(within(rows()[2]!).getByTestId('milestone-order-drop-line')).toBeInTheDocument();
    onList('drop', 95, dt);
    expect(api.orderMilestoneSpecs).toHaveBeenCalledWith('ms-4', ['spec-12', 'spec-11', 'spec-13']);
  });

  it('re-entering the list through a gap after leaving it still finds the gap', () => {
    tagAc(AC(5));
    api.orderMilestoneSpecs.mockResolvedValueOnce(ordered([]));
    renderOrder();
    layOut();
    const dt = dataTransfer();
    fireEvent.dragStart(rows()[2]!, { dataTransfer: dt });
    const overRow = createEvent.dragOver(rows()[0]!, { dataTransfer: dt });
    Object.defineProperty(overRow, 'clientY', { value: 5 });
    fireEvent(rows()[0]!, overRow);
    onList('dragLeave', -20, dt);
    expect(screen.queryByTestId('milestone-order-drop-line')).toBeNull();

    onList('dragOver', 45, dt); // back in, between spec-11 and spec-12: gap 1
    expect(within(rows()[1]!).getByTestId('milestone-order-drop-line')).toBeInTheDocument();
    onList('drop', 45, dt);
    expect(api.orderMilestoneSpecs).toHaveBeenCalledWith('ms-4', ['spec-11', 'spec-13', 'spec-12']);
  });
});

describe('spec-590 t-17: reorder by drag (ac-5)', () => {
  it('a drop sends the full new list of not-Done Specs to milestone order, and shows it at once', async () => {
    tagAc(AC(5));
    const write = deferred<MilestoneOrdered>();
    api.orderMilestoneSpecs.mockReturnValueOnce(write.promise);
    const { onChanged } = renderOrder();

    dragOnto(2, 0, 'upper'); // spec-13 above spec-11
    expect(api.orderMilestoneSpecs).toHaveBeenCalledWith('ms-4', ['spec-13', 'spec-11', 'spec-12']);
    expect(rowHandles()).toEqual(['spec-13', 'spec-11', 'spec-12']);
    expect(track).toHaveBeenCalledWith('milestone.order_drag');
    expect(track.mock.calls[0]).toHaveLength(1); // no props (std-35)

    await act(async () => write.resolve(ordered(['spec-13', 'spec-11', 'spec-12'])));
    expect(onChanged).toHaveBeenCalled();
  });

  it('a drop on the lower half of a row lands after it', () => {
    tagAc(AC(5));
    api.orderMilestoneSpecs.mockResolvedValueOnce(ordered([]));
    renderOrder();
    dragOnto(0, 1, 'lower'); // spec-11 below spec-12
    expect(api.orderMilestoneSpecs).toHaveBeenCalledWith('ms-4', ['spec-12', 'spec-11', 'spec-13']);
  });

  it('a drop where the row already sits writes nothing and tracks nothing', () => {
    tagAc(AC(5));
    renderOrder();
    dragOnto(1, 0, 'lower'); // the gap just above spec-12 itself
    dragOnto(1, 2, 'upper'); // the gap just below it
    expect(api.orderMilestoneSpecs).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
  });

  it('keeps the optimistic order until the server\'s reply after the write, not a stale one before it', async () => {
    tagAc(AC(5));
    const write = deferred<MilestoneOrdered>();
    api.orderMilestoneSpecs.mockReturnValueOnce(write.promise);
    const { rerender } = renderOrder();
    dragOnto(2, 0, 'upper');

    // A live reload lands mid-write with the old board order: the move still shows.
    rerender(inProgress());
    expect(rowHandles()).toEqual(['spec-13', 'spec-11', 'spec-12']);

    await act(async () => write.resolve(ordered(['spec-13', 'spec-11', 'spec-12'])));
    // The read after the write is the truth, even where it differs from what was asked
    // (another write landed too, or tied keys, t-9).
    rerender(inProgress([SPECS[2]!, SPECS[3]!, SPECS[1]!, SPECS[0]!]));
    expect(rowHandles()).toEqual(['spec-12', 'spec-13', 'spec-11']);
  });

  it('sends a second move only after the first settles, built on the first', async () => {
    tagAc(AC(5));
    tagAc(AC(45));
    const first = deferred<MilestoneOrdered>();
    api.orderMilestoneSpecs.mockReturnValueOnce(first.promise).mockResolvedValueOnce(ordered([]));
    renderOrder();

    dragOnto(2, 0, 'upper'); // spec-13 to the top
    dragOnto(2, 1, 'upper'); // then spec-12 above spec-11
    expect(rowHandles()).toEqual(['spec-13', 'spec-12', 'spec-11']);
    expect(api.orderMilestoneSpecs).toHaveBeenCalledTimes(1);
    expect(api.orderMilestoneSpecs).toHaveBeenLastCalledWith('ms-4', ['spec-13', 'spec-11', 'spec-12']);

    await act(async () => first.resolve(ordered([])));
    await waitFor(() => expect(api.orderMilestoneSpecs).toHaveBeenCalledTimes(2));
    expect(api.orderMilestoneSpecs).toHaveBeenLastCalledWith('ms-4', ['spec-13', 'spec-12', 'spec-11']);
    expect(track).toHaveBeenCalledTimes(2);
  });
});

describe('spec-590 t-17: reorder with the keyboard (ac-45)', () => {
  it("each row's ⋯ menu is reached with Tab and Move down sends the same full-list write", async () => {
    tagAc(AC(45));
    tagAc(AC(5));
    const user = userEvent.setup();
    api.orderMilestoneSpecs.mockResolvedValueOnce(ordered([]));
    renderOrder();

    await focusMenuOf(user, 'Quarry search');
    await user.keyboard('{Enter}');
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual(['Move down']); // the first row cannot move up
    await user.keyboard('{Enter}');
    expect(api.orderMilestoneSpecs).toHaveBeenCalledWith('ms-4', ['spec-12', 'spec-11', 'spec-13']);
    expect(track).toHaveBeenCalledWith('milestone.order_drag');
  });

  it('Move to top and Move up send the full list too', async () => {
    tagAc(AC(45));
    const user = userEvent.setup();
    api.orderMilestoneSpecs.mockResolvedValue(ordered([]));
    renderOrder();

    await focusMenuOf(user, 'Northwind sync');
    await user.keyboard('{Enter}');
    expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      'Move to top',
      'Move up',
    ]);
    await user.keyboard('{Enter}'); // Move to top
    expect(api.orderMilestoneSpecs).toHaveBeenLastCalledWith('ms-4', ['spec-13', 'spec-11', 'spec-12']);

    await focusMenuOf(user, 'Harbour billing');
    await user.keyboard('{Enter}{ArrowDown}{Enter}'); // Move up
    expect(api.orderMilestoneSpecs).toHaveBeenLastCalledWith('ms-4', ['spec-13', 'spec-12', 'spec-11']);
  });

  it("focus comes back to the moved row's ⋯ button and the move is announced", async () => {
    tagAc(AC(45));
    const user = userEvent.setup();
    const write = deferred<MilestoneOrdered>();
    api.orderMilestoneSpecs.mockReturnValueOnce(write.promise);
    const { rerender } = renderOrder();

    await focusMenuOf(user, 'Quarry search');
    await user.keyboard('{Enter}{Enter}'); // Move down
    // A real browser drops focus when the row is re-inserted; jsdom does not.
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await act(async () => write.resolve(ordered(['spec-12', 'spec-11', 'spec-13'])));
    rerender(inProgress([SPECS[2]!, SPECS[1]!, SPECS[0]!, SPECS[3]!]));
    await waitFor(() => expect(menuButton('Quarry search')).toHaveFocus());
    expect(screen.getByTestId('milestone-order-announcer')).toHaveTextContent(
      'spec-11 moved below spec-12 in the order of work.',
    );
  });

  it('announces where a move landed by its neighbour, never by a position number', async () => {
    tagAc(AC(45));
    const user = userEvent.setup();
    api.orderMilestoneSpecs.mockResolvedValue(ordered([]));
    renderOrder();
    const announcer = () => screen.getByTestId('milestone-order-announcer');

    await focusMenuOf(user, 'Northwind sync');
    await user.keyboard('{Enter}{Enter}'); // Move to top
    await waitFor(() => expect(announcer()).toHaveTextContent('spec-13 moved to the top of the order of work.'));

    await focusMenuOf(user, 'Harbour billing');
    await user.keyboard('{Enter}{ArrowDown}{Enter}'); // Move up: above spec-11
    await waitFor(() => expect(announcer()).toHaveTextContent('spec-12 moved above spec-11 in the order of work.'));
    expect(announcer().textContent).not.toMatch(/\d+ of \d+|position/);
  });
});

describe('spec-590 t-17: live refetches are held while a move is in flight', () => {
  it('holds when the move starts and releases once it settles, refused or not', async () => {
    tagAc(AC(5));
    const write = deferred<MilestoneOrdered>();
    api.orderMilestoneSpecs.mockReturnValueOnce(write.promise);
    api.orderMilestoneSpecs.mockRejectedValueOnce(new ApiError(400, 'Refused for the test'));
    const release = vi.fn();
    const hold = vi.fn(() => release);
    render(
      <MemoryRouter>
        <OrderOfWork milestone={inProgress()} canWrite onChanged={vi.fn()} hold={hold} />
      </MemoryRouter>,
    );

    dragOnto(2, 0, 'upper');
    expect(hold).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();
    await act(async () => write.resolve(ordered([])));
    expect(release).toHaveBeenCalledTimes(1);

    dragOnto(2, 0, 'upper');
    await screen.findByTestId('milestone-order-error');
    expect(hold).toHaveBeenCalledTimes(2);
    expect(release).toHaveBeenCalledTimes(2);
  });
});

describe('spec-590 t-17: a refused move', () => {
  it('rolls back, shows the server\'s message with its current list, and re-syncs', async () => {
    tagAc(AC(5));
    const write = deferred<MilestoneOrdered>();
    api.orderMilestoneSpecs.mockReturnValueOnce(write.promise);
    const { onChanged } = renderOrder();
    dragOnto(2, 0, 'upper');
    expect(rowHandles()).toEqual(['spec-13', 'spec-11', 'spec-12']);

    const message =
      'The order for ms-4 must name each of its 4 Specs that are not Done, exactly once.\nMissing: spec-14\nCurrent order: spec-11, spec-12, spec-13, spec-14';
    await act(async () => write.reject(new ApiError(400, message)));
    expect(rowHandles()).toEqual(['spec-11', 'spec-12', 'spec-13']);
    const error = screen.getByTestId('milestone-order-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error.textContent).toBe(message);
    expect(onChanged).toHaveBeenCalled();
  });

  it('the next move clears the old refusal', async () => {
    tagAc(AC(5));
    api.orderMilestoneSpecs.mockRejectedValueOnce(new ApiError(400, 'Refused for the test'));
    api.orderMilestoneSpecs.mockResolvedValueOnce(ordered([]));
    renderOrder();
    dragOnto(2, 0, 'upper');
    await screen.findByTestId('milestone-order-error');
    dragOnto(2, 0, 'upper');
    expect(screen.queryByTestId('milestone-order-error')).toBeNull();
  });
});

describe('spec-590 t-17: a read-only visitor', () => {
  it('sees the order with no drag and no ⋯ menu', () => {
    tagAc(AC(45));
    renderOrder(inProgress(), false);
    expect(rowHandles()).toEqual(['spec-11', 'spec-12', 'spec-13']);
    rows().forEach((r) => expect(r).not.toHaveAttribute('draggable'));
    expect(screen.queryAllByRole('button', { name: /^Re-order / })).toHaveLength(0);
    expect(screen.queryAllByTestId('milestone-order-drag-handle')).toHaveLength(0);
    dragOnto(2, 0, 'upper');
    expect(api.orderMilestoneSpecs).not.toHaveBeenCalled();
  });
});
