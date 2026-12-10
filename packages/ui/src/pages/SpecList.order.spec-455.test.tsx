// spec-455 t-6 — the board shows one order, and a drag places a card in it.
//
// Rendered through the real SpecList + KanbanColumn + useSpecBoard, with only the
// network mocked, so the assertions read what a person sees and what the board
// sends:
//
//   ac-2  phase columns list in board order (key, then id), not creation order
//   ac-6  Done lists by completion date, most recent first, whatever the key
//   ac-3  a tag-filtered board is the same order, and a drag there sends the
//         same anchor as the unfiltered board for the same visible neighbours
//   ac-1  an in-column drop places the card (top of the column included); a
//         read-only viewer makes no call
//   ac-5  a cross-column slot drop is a phase move then a placement; into Done,
//         or onto a column with no cards, it is a phase move only; the space
//         below a column's last card is the slot after it
//   ac-8  no card shows its board position: the number on a card is its own
//         Spec number, wherever the card sits
//   ac-9  a refetch after someone else's placement re-sorts the board

import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';

import { SpecList } from './SpecList';
import type { DocSummary } from '../api/types';

const AC = 'mindset-prod/memex-building-itself/specs/spec-455/acs';

const fetchDocsMock = vi.fn();
const updateDocStatusMock = vi.fn();
const placeSpecsMock = vi.fn();
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client');
  return {
    ...actual,
    fetchDocs: (...a: unknown[]) => fetchDocsMock(...a),
    fetchMemexTags: () => Promise.resolve([]),
    updateDocStatus: (...a: unknown[]) => updateDocStatusMock(...a),
    placeSpecs: (...a: unknown[]) => placeSpecsMock(...a),
  };
});

// The live stream: capture the board's refetch so a test can play "someone else
// placed a Spec" (ac-9) without a server.
const { stream } = vi.hoisted(() => ({ stream: { onChange: null as null | (() => void) } }));
vi.mock('../hooks/useDocChangeStream', () => ({
  useDocChangeStream: (_docId: unknown, cb: () => void) => {
    stream.onChange = cb;
  },
}));

const { access } = vi.hoisted(() => ({ access: { canWrite: true } }));
vi.mock('../hooks/useMemexAccess', () => ({
  useMemexAccess: () => ({
    isAuthenticated: true,
    membership: null,
    canWrite: access.canWrite,
    isReadOnly: !access.canWrite,
    isVisitedReadOnly: false,
  }),
}));
vi.mock('../hooks/useTelemetry', () => ({ useTelemetry: () => ({ track: vi.fn() }) }));
vi.mock('../components/AuthContext', () => ({ useAuth: () => ({ session: null, user: null }) }));
vi.mock('../components/CreateOrgBanner', () => ({ CreateOrgBanner: () => null }));
vi.mock('../components/NewSpecModal', () => ({ NewSpecModal: () => null }));
vi.mock('../components/ShareModal', () => ({ ShareModal: () => null }));
vi.mock('../components/RenameSpecDialog', () => ({ RenameSpecDialog: () => null }));
vi.mock('../components/MoveSpecDialog', () => ({ MoveSpecDialog: () => null }));

function spec(id: string, seq: number, over: Partial<DocSummary>): DocSummary {
  return {
    id,
    handle: `spec-${seq}`,
    title: `Title ${id}`,
    docType: 'spec',
    status: 'specify',
    parentDocId: null,
    createdAt: '2026-01-01T00:00:00Z',
    statusChangedAt: '2026-01-01T00:00:00Z',
    sectionCount: 0,
    archivedAt: null,
    ...over,
  };
}

// Keys deliberately run AGAINST creation order: the old newest-created sort
// would show draft as d1, d3, d2.
const d1 = spec('d1', 11, { boardKey: 'V005V', createdAt: '2026-03-01T00:00:00Z' });
const d2 = spec('d2', 12, { boardKey: 'V003V', createdAt: '2026-01-01T00:00:00Z' });
const d3 = spec('d3', 13, { boardKey: 'V004V', createdAt: '2026-02-01T00:00:00Z', tags: [] });
const v1 = spec('v1', 21, { status: 'verify', boardKey: 'V001V' });
const v2 = spec('v2', 22, { status: 'verify', boardKey: 'V002V' });
// Done: key order is x1, x2; completion order is x2 (Aug), x1 (Jun).
const x1 = spec('x1', 31, { status: 'done', boardKey: 'V000V', statusChangedAt: '2026-06-01T00:00:00Z' });
const x2 = spec('x2', 32, { status: 'done', boardKey: 'V00AV', statusChangedAt: '2026-08-01T00:00:00Z' });
const BOARD = [d1, d2, d3, v1, v2, x1, x2];

async function renderBoard(entry = '/') {
  render(
    <MemoryRouter initialEntries={[entry]}>
      <SpecList />
    </MemoryRouter>,
  );
  await screen.findByTestId('kanban-board');
}

const column = (status: string) => screen.getByTestId(`kanban-column-${status}`);
const titlesIn = (status: string) =>
  within(column(status))
    .queryAllByRole('heading', { level: 3 })
    .map((h) => h.textContent?.replace(/^\d+\.\s*/, ''));
const cardOf = (title: string) => screen.getByText(title).closest('[data-testid="spec-card"]') as HTMLElement;

/** Drag the card titled `from`, then drop it on the upper or lower half of `on`. */
function dragOnto(from: DocSummary, on: HTMLElement, half: 'upper' | 'lower' | null) {
  const dataTransfer = { getData: () => from.id, setData: () => {}, effectAllowed: '', dropEffect: '' };
  fireEvent.dragStart(screen.getByText(from.title).closest('a')!, { dataTransfer });
  // jsdom drag events carry no pointer position; the card's rect is all zeros, so
  // a negative clientY is its upper half and a positive one its lower half.
  for (const type of ['dragOver', 'drop'] as const) {
    const ev = createEvent[type](on, { dataTransfer });
    if (half) Object.defineProperty(ev, 'clientY', { value: half === 'upper' ? -1 : 1 });
    fireEvent(on, ev);
  }
}

beforeEach(() => {
  // spec-647: the list is the default; these tests drive the board, the remembered toggle.
  localStorage.setItem('memex:specs:view', 'board');
  vi.clearAllMocks();
  access.canWrite = true;
  stream.onChange = null;
  fetchDocsMock.mockResolvedValue(BOARD);
  updateDocStatusMock.mockResolvedValue(undefined);
  // The server's answer carries no key here, so the card keeps its provisional
  // key: what the board shows is the client's own placement.
  placeSpecsMock.mockResolvedValue({ placed: [] });
});

describe('ac-2 — every phase column lists in the one board order', () => {
  it('draft shows key order, not newest-created first', async () => {
    tagAc(`${AC}/ac-2`);
    await renderBoard();
    expect(titlesIn('specify')).toEqual(['Title d2', 'Title d3', 'Title d1']);
    expect(titlesIn('verify')).toEqual(['Title v1', 'Title v2']);
  });
});

describe('ac-6 — Done lists by completion date, most recent first', () => {
  it('ignores the board key', async () => {
    tagAc(`${AC}/ac-6`);
    await renderBoard();
    fireEvent.click(screen.getByRole('button', { name: /Expand Done column/ }));
    expect(titlesIn('done')).toEqual(['Title x2', 'Title x1']);
  });
});

describe('ac-8 — no board position appears on any card', () => {
  /** The number shown on each card of a column, in display order, keyed by title. */
  const numbersIn = (status: string) =>
    within(column(status))
      .getAllByTestId('spec-card')
      .map((c) => {
        const h = within(c).getByRole('heading', { level: 3 });
        return [h.textContent?.replace(/^\d+\.\s*/, ''), h.firstElementChild?.textContent] as const;
      });

  it("each card shows its own Spec number, whatever its place, and never a position or key", async () => {
    tagAc(`${AC}/ac-8`);
    await renderBoard();
    // Draft shows d2 (spec-12), d3 (spec-13), d1 (spec-11): positions 1, 2, 3.
    expect(numbersIn('specify')).toEqual([
      ['Title d2', '12.'],
      ['Title d3', '13.'],
      ['Title d1', '11.'],
    ]);

    // Someone reorders the column: d1 to the top. Every card moves position and
    // every card keeps showing its OWN number.
    fetchDocsMock.mockResolvedValue([{ ...d1, boardKey: 'U000V' }, d2, d3, v1, v2, x1, x2]);
    await act(async () => {
      stream.onChange?.();
    });
    await waitFor(() =>
      expect(numbersIn('specify')).toEqual([
        ['Title d1', '11.'],
        ['Title d2', '12.'],
        ['Title d3', '13.'],
      ]),
    );

    fireEvent.click(screen.getByRole('button', { name: /Expand Done column/ }));
    const byTitle = new Map(BOARD.map((d) => [d.title, d]));
    for (const status of ['specify', 'verify', 'done']) {
      const cards = within(column(status)).getAllByTestId('spec-card');
      cards.forEach((c, position) => {
        const d = byTitle.get(within(c).getByRole('heading', { level: 3 }).textContent!.replace(/^\d+\.\s*/, ''))!;
        const own = d.handle.replace('spec-', '');
        const text = c.textContent ?? '';
        // The only bare number on the card is the Spec's own, as `N.`.
        const bare = Array.from(c.querySelectorAll('*'))
          .filter((el) => el.children.length === 0)
          .map((el) => el.textContent?.trim() ?? '')
          .filter((t) => /^#?\d+\.?$/.test(t));
        expect(bare).toEqual([`${own}.`]);
        // No position (1-based or 0-based) unless it IS the Spec number, which
        // the fixture's numbering (11+) rules out, and never the board key.
        expect(bare).not.toContain(`${position + 1}.`);
        expect(bare).not.toContain(`${position}.`);
        expect(text).not.toContain(d.boardKey!);
      });
    }
  });
});

describe('ac-1 — a drop within a column places the card', () => {
  it('dropping the last card above the first sends it to the top of the column', async () => {
    tagAc(`${AC}/ac-1`);
    await renderBoard();
    dragOnto(d1, cardOf('Title d2'), 'upper');
    await waitFor(() => expect(placeSpecsMock).toHaveBeenCalledWith(['spec-11'], { before: 'spec-12' }));
    expect(updateDocStatusMock).not.toHaveBeenCalled();
    await waitFor(() => expect(titlesIn('specify')).toEqual(['Title d1', 'Title d2', 'Title d3']));
  });

  it('dropping between two cards places it after the card above', async () => {
    tagAc(`${AC}/ac-1`);
    await renderBoard();
    dragOnto(d2, cardOf('Title d3'), 'lower');
    await waitFor(() => expect(placeSpecsMock).toHaveBeenCalledWith(['spec-12'], { after: 'spec-13' }));
  });

  it('shows an insertion line while hovering a slot', async () => {
    tagAc(`${AC}/ac-1`);
    await renderBoard();
    const dataTransfer = { getData: () => d1.id, setData: () => {}, effectAllowed: '', dropEffect: '' };
    fireEvent.dragStart(screen.getByText(d1.title).closest('a')!, { dataTransfer });
    const ev = createEvent.dragOver(cardOf('Title d2'), { dataTransfer });
    Object.defineProperty(ev, 'clientY', { value: -1 });
    fireEvent(cardOf('Title d2'), ev);
    expect(within(cardOf('Title d2')).getByTestId('drop-indicator')).toBeInTheDocument();
  });

  it('a read-only viewer gets no drag and makes no placement call', async () => {
    tagAc(`${AC}/ac-1`);
    access.canWrite = false;
    await renderBoard();
    expect(screen.getByText('Title d1').closest('a')).toHaveAttribute('draggable', 'false');
    dragOnto(d1, cardOf('Title d2'), 'upper');
    await new Promise((r) => setTimeout(r, 0));
    expect(placeSpecsMock).not.toHaveBeenCalled();
    expect(updateDocStatusMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('drop-indicator')).not.toBeInTheDocument();
  });
});

describe('ac-5 — a drop onto a slot in another column moves phase, then places', () => {
  it('calls updateDocStatus, then placeSpecs with the slot anchor', async () => {
    tagAc(`${AC}/ac-5`);
    await renderBoard();
    dragOnto(v1, cardOf('Title d3'), 'upper');
    await waitFor(() => expect(placeSpecsMock).toHaveBeenCalledWith(['spec-21'], { after: 'spec-12' }));
    expect(updateDocStatusMock).toHaveBeenCalledWith('v1', 'specify');
    expect(updateDocStatusMock.mock.invocationCallOrder[0]!).toBeLessThan(placeSpecsMock.mock.invocationCallOrder[0]!);
    await waitFor(() => expect(titlesIn('specify')).toEqual(['Title d2', 'Title v1', 'Title d3', 'Title d1']));
  });

  it('a gate-refused move places nothing and the card goes home', async () => {
    tagAc(`${AC}/ac-5`);
    const { ApiError } = await import('../api/errors');
    updateDocStatusMock.mockRejectedValue(new ApiError(409, 'Cannot close', 'DONE_GATE_BLOCKED'));
    await renderBoard();
    dragOnto(v1, cardOf('Title d3'), 'upper');
    await waitFor(() => expect(updateDocStatusMock).toHaveBeenCalled());
    await waitFor(() => expect(titlesIn('verify')).toEqual(['Title v1', 'Title v2']));
    expect(placeSpecsMock).not.toHaveBeenCalled();
  });

  it('a drop into Done is a phase move only', async () => {
    tagAc(`${AC}/ac-5`);
    await renderBoard();
    fireEvent.click(screen.getByRole('button', { name: /Expand Done column/ }));
    dragOnto(v1, cardOf('Title x2'), 'upper');
    await waitFor(() => expect(updateDocStatusMock).toHaveBeenCalledWith('v1', 'done'));
    expect(placeSpecsMock).not.toHaveBeenCalled();
  });

  it('a drop on a column with no cards is a phase move only, so the card keeps its place', async () => {
    tagAc(`${AC}/ac-5`);
    await renderBoard();
    // Build has no cards: nothing to place against.
    dragOnto(d1, column('build'), null);
    await waitFor(() => expect(updateDocStatusMock).toHaveBeenCalledWith('d1', 'build'));
    expect(placeSpecsMock).not.toHaveBeenCalled();
    await waitFor(() => expect(titlesIn('build')).toEqual(['Title d1']));
  });

  it('a drop in the space below the last card lands at the bottom of that column (L5)', async () => {
    tagAc(`${AC}/ac-5`);
    await renderBoard();
    // d2 holds the lowest draft key, so without a slot it would sort above v1/v2.
    dragOnto(d2, within(column('verify')).getByTestId('column-tail'), null);
    await waitFor(() => expect(placeSpecsMock).toHaveBeenCalledWith(['spec-12'], { after: 'spec-22' }));
    expect(updateDocStatusMock).toHaveBeenCalledWith('d2', 'verify');
    await waitFor(() => expect(titlesIn('verify')).toEqual(['Title v1', 'Title v2', 'Title d2']));
  });
});

describe('M2 — the card menu reorders without a drag (WCAG 2.2 SC 2.5.7)', () => {
  // Not "Move to another memex", which is a different action.
  const MOVES = ['Move to top', 'Move up', 'Move down'];
  const menuOf = (title: string) =>
    within(cardOf(title)).getByRole('button', { name: `Actions for ${title}` });
  const itemsOf = (title: string) => {
    fireEvent.click(menuOf(title));
    const labels = screen.getAllByRole('menuitem').map((m) => m.textContent?.trim());
    fireEvent.keyDown(document, { key: 'Escape' });
    return labels;
  };

  it('offers Move to top / Move up / Move down, hidden at the edge a card cannot pass', async () => {
    tagAc(`${AC}/ac-1`);
    await renderBoard();
    // draft shows d2, d3, d1.
    expect(itemsOf('Title d2').filter((l) => MOVES.includes(l ?? ''))).toEqual(['Move down']);
    expect(itemsOf('Title d3').filter((l) => MOVES.includes(l ?? ''))).toEqual(['Move to top', 'Move up', 'Move down']);
    expect(itemsOf('Title d1').filter((l) => MOVES.includes(l ?? ''))).toEqual(['Move to top', 'Move up']);
  });

  it('Move up places the card before the visible card above, and announces it politely', async () => {
    tagAc(`${AC}/ac-1`);
    await renderBoard();
    fireEvent.click(menuOf('Title d1'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move up' }));
    await waitFor(() => expect(placeSpecsMock).toHaveBeenCalledWith(['spec-11'], { before: 'spec-13' }));
    await waitFor(() => expect(titlesIn('specify')).toEqual(['Title d2', 'Title d1', 'Title d3']));
    const announcer = screen.getByTestId('board-announcer');
    expect(announcer).toHaveAttribute('aria-live', 'polite');
    await waitFor(() => expect(announcer).toHaveTextContent('spec-11 moved up'));
  });

  it('Move to top sends top, and Move down sends after the visible card below', async () => {
    tagAc(`${AC}/ac-1`);
    await renderBoard();
    fireEvent.click(menuOf('Title d3'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to top' }));
    await waitFor(() => expect(placeSpecsMock).toHaveBeenCalledWith(['spec-13'], { top: true }));
    fireEvent.click(menuOf('Title d2'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move down' }));
    await waitFor(() => expect(placeSpecsMock).toHaveBeenCalledWith(['spec-12'], { after: 'spec-11' }));
  });

  it('a failed move shows a notice and the card goes back', async () => {
    tagAc(`${AC}/ac-1`);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    placeSpecsMock.mockRejectedValue(new Error('boom'));
    await renderBoard();
    fireEvent.click(menuOf('Title d1'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move up' }));
    expect(await screen.findByTestId('board-notice')).toHaveTextContent('spec-11');
    await waitFor(() => expect(titlesIn('specify')).toEqual(['Title d2', 'Title d3', 'Title d1']));
    err.mockRestore();
  });

  it('Done cards get no Move items', async () => {
    tagAc(`${AC}/ac-1`);
    await renderBoard();
    fireEvent.click(screen.getByRole('button', { name: /Expand Done column/ }));
    expect(itemsOf('Title x1').filter((l) => MOVES.includes(l ?? ''))).toEqual([]);
  });

  it('the drop-only elements stay out of the accessibility tree', async () => {
    tagAc(`${AC}/ac-1`);
    await renderBoard();
    for (const tail of screen.getAllByTestId('column-tail')) expect(tail).toHaveAttribute('aria-hidden', 'true');
  });
});

describe('ac-3 — a tag-filtered board is the same order, and drags the same', () => {
  it('shows the filtered cards in board order and sends the anchor the full board would', async () => {
    tagAc(`${AC}/ac-3`);
    // Unfiltered: below d2 in draft.
    await renderBoard();
    dragOnto(v1, cardOf('Title d2'), 'lower');
    await waitFor(() => expect(placeSpecsMock).toHaveBeenCalledTimes(1));
    const unfiltered = placeSpecsMock.mock.calls[0];
    cleanup();
    vi.clearAllMocks();
    updateDocStatusMock.mockResolvedValue(undefined);
    placeSpecsMock.mockResolvedValue({ placed: [] });

    // Filtered: the server returns the tagged subset; d3 is hidden.
    fetchDocsMock.mockResolvedValue([d1, d2, v1]);
    await renderBoard('/?tags=reorder');
    expect(fetchDocsMock).toHaveBeenCalledWith('spec', expect.objectContaining({ tags: ['reorder'] }));
    expect(titlesIn('specify')).toEqual(['Title d2', 'Title d1']);
    dragOnto(v1, cardOf('Title d2'), 'lower');
    await waitFor(() => expect(placeSpecsMock).toHaveBeenCalledTimes(1));
    expect(placeSpecsMock.mock.calls[0]).toEqual(unfiltered);
    expect(unfiltered).toEqual([['spec-21'], { after: 'spec-12' }]);
  });
});

describe('ac-9 — a placement made elsewhere re-sorts the open board', () => {
  it('the live refetch re-sorts by the new keys', async () => {
    tagAc(`${AC}/ac-9`);
    await renderBoard();
    expect(titlesIn('specify')).toEqual(['Title d2', 'Title d3', 'Title d1']);
    // Someone else put d1 at the top of the board.
    fetchDocsMock.mockResolvedValue([{ ...d1, boardKey: 'U000V' }, d2, d3, v1, v2, x1, x2]);
    await act(async () => {
      stream.onChange?.();
    });
    await waitFor(() => expect(titlesIn('specify')).toEqual(['Title d1', 'Title d2', 'Title d3']));
  });
});

describe('ac-1 — a failed drag never takes the board down', () => {
  it('placement fails AND the refetch fails: the board still shows, the card back where it was', async () => {
    tagAc(`${AC}/ac-1`);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await renderBoard();
    placeSpecsMock.mockRejectedValue(new Error('placement failed'));
    fetchDocsMock.mockRejectedValue(new Error('network down'));
    dragOnto(d1, cardOf('Title d2'), 'upper');
    await waitFor(() => expect(placeSpecsMock).toHaveBeenCalled());
    await waitFor(() => expect(fetchDocsMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(titlesIn('specify')).toEqual(['Title d2', 'Title d3', 'Title d1']));
    expect(screen.getByTestId('kanban-board')).toBeInTheDocument();
    expect(screen.queryByText(/having trouble loading your Specs/)).not.toBeInTheDocument();
    err.mockRestore();
  });

  it('a later successful load clears an earlier load error', async () => {
    tagAc(`${AC}/ac-9`);
    await renderBoard();
    // A live refetch fails: the error shows.
    fetchDocsMock.mockRejectedValue(new Error('network down'));
    await act(async () => {
      stream.onChange?.();
    });
    await screen.findByText(/having trouble loading your Specs/);
    // The next one succeeds: the board is back. spec-676 dec-3: after a failed load
    // an automatic reload waits 5 s (plus up to 20% jitter) before it is sent.
    fetchDocsMock.mockResolvedValue(BOARD);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await act(async () => {
        stream.onChange?.();
      });
      expect(fetchDocsMock).toHaveBeenCalledTimes(2);
      await act(async () => {
        vi.advanceTimersByTime(6_100);
      });
    } finally {
      vi.useRealTimers();
    }
    await screen.findByTestId('kanban-board');
    expect(screen.queryByText(/having trouble loading your Specs/)).not.toBeInTheDocument();
  });
});
