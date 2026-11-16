// spec-455 t-6 — the board's drag state machine, placement half.
//
//   ac-1  an in-column drop places the card (one `placeSpecs` call, the right
//         anchor), optimistically, rolling back on failure; read-only users
//         make no call at all.
//   ac-5  a drop onto a slot in ANOTHER column is a phase move then a placement,
//         in that order. A refused phase move (the done-gate, or any error)
//         places nothing and rolls the card back fully. A drop into Done, or on
//         a column's empty area, is a phase move only.
//
// The spec-566 gate file keeps covering the override itself; the case here is
// that the override path never grows a placement.

import { renderHook, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';

import { useSpecBoard } from './useSpecBoard';
import { placeSpecs, updateDocStatus } from '../api/client';
import { ApiError } from '../api/errors';
import type { DocSummary } from '../api/types';
import type { SpecKanbanStatus } from '../components/spec-board/types';

const AC = 'mindset-prod/memex-building-itself/specs/spec-455/acs';

const track = vi.fn();
vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client');
  return { ...actual, updateDocStatus: vi.fn(), placeSpecs: vi.fn() };
});
vi.mock('./useTelemetry', () => ({ useTelemetry: () => ({ track }) }));

function doc(id: string, status: SpecKanbanStatus, boardKey: string): DocSummary {
  return {
    id,
    handle: `spec-${id}`,
    title: `Spec ${id}`,
    docType: 'spec',
    status,
    parentDocId: null,
    createdAt: '2026-01-01T00:00:00Z',
    statusChangedAt: '2026-01-01T00:00:00Z',
    sectionCount: 0,
    archivedAt: null,
    boardKey,
  };
}

// Board: build = [1, 2, 3]; verify = [4, 5].
function board(): DocSummary[] {
  return [
    doc('1', 'build', 'V000V'),
    doc('2', 'build', 'V001V'),
    doc('3', 'build', 'V002V'),
    doc('4', 'verify', 'V003V'),
    doc('5', 'verify', 'V004V'),
  ];
}

function dropEvent(docId: string) {
  return {
    preventDefault: () => {},
    stopPropagation: () => {},
    dataTransfer: { getData: () => docId, setData: () => {}, effectAllowed: '', dropEffect: '' },
  } as unknown as React.DragEvent<HTMLElement>;
}

/**
 * `server` is what a refetch returns: the board as the server holds it, which after a
 * failed placement may differ from anything the client captured (another tab's drag, or
 * a compaction that re-keyed the whole Memex).
 */
function setup({
  canWrite = true,
  server = board(),
  refetchFails = false,
}: { canWrite?: boolean; server?: DocSummary[]; refetchFails?: boolean } = {}) {
  let docs = board();
  const setDocs = vi.fn((next: unknown) => {
    docs =
      typeof next === 'function' ? (next as (p: DocSummary[]) => DocSummary[])(docs) : (next as DocSummary[]);
  });
  const reload = vi.fn(async () => {
    if (refetchFails) return false;
    docs = server.map((d) => ({ ...d }));
    return true;
  });
  const hook = renderHook(() =>
    useSpecBoard({ docs, setDocs: setDocs as never, canWrite, setDoneExpanded: vi.fn(), reload }),
  );
  const get = (id: string) => docs.find((d) => d.id === id)!;
  const column = (status: SpecKanbanStatus) => board().filter((d) => d.status === status);
  return { hook, get, column, reload };
}

/** The server's board after keys were rewritten elsewhere: same order, new keys. */
function recompacted(): DocSummary[] {
  return board().map((d, i) => ({ ...d, boardKey: `W00${i}V` }));
}

beforeEach(() => {
  vi.mocked(updateDocStatus).mockReset();
  vi.mocked(placeSpecs).mockReset();
  track.mockReset();
});
afterEach(() => {
  vi.mocked(updateDocStatus).mockReset();
  vi.mocked(placeSpecs).mockReset();
});

describe('ac-1 — a drop within a column places the card', () => {
  it('places the card with the visible neighbour as anchor, never touching its phase', async () => {
    tagAc(`${AC}/ac-1`);
    vi.mocked(placeSpecs).mockResolvedValue({ placed: [{ handle: 'spec-3', boardKey: 'U0zzV' }] });
    const { hook, get, column } = setup();

    // spec-3 dragged above spec-1: the top of the column.
    await act(async () => {
      await hook.result.current.handleDrop(dropEvent('3'), 'build', { index: 0, cards: column('build') });
    });

    expect(placeSpecs).toHaveBeenCalledTimes(1);
    expect(placeSpecs).toHaveBeenCalledWith(['spec-3'], { before: 'spec-1' });
    expect(updateDocStatus).not.toHaveBeenCalled();
    // The server's key is what the card ends up holding.
    expect(get('3').boardKey).toBe('U0zzV');
    expect(get('3').status).toBe('build');
    expect(track).toHaveBeenCalledWith('board.reorder_drag', expect.objectContaining({ phase: 'build', crossColumn: false }));
    expect(track).not.toHaveBeenCalledWith('board.phase_drag', expect.anything());
  });

  it('moves the card optimistically, before the server answers', async () => {
    tagAc(`${AC}/ac-1`);
    let release: (v: { placed: { handle: string; boardKey: string }[] }) => void = () => {};
    vi.mocked(placeSpecs).mockReturnValue(new Promise((r) => (release = r)));
    const { hook, get, column } = setup();

    let pending: Promise<void> = Promise.resolve();
    act(() => {
      pending = hook.result.current.handleDrop(dropEvent('1'), 'build', { index: 3, cards: column('build') });
    });
    // Below spec-3 already, while the request is in flight.
    expect(get('1').boardKey! > get('3').boardKey!).toBe(true);
    await act(async () => {
      release({ placed: [{ handle: 'spec-1', boardKey: 'V002W' }] });
      await pending;
    });
    expect(get('1').boardKey).toBe('V002W');
  });

  it('refetches the board, and logs, when the placement fails — never restoring a captured key', async () => {
    tagAc(`${AC}/ac-1`);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(placeSpecs).mockRejectedValue(new ApiError(500, 'boom'));
    const { hook, get, column, reload } = setup({ server: recompacted() });

    await act(async () => {
      await hook.result.current.handleDrop(dropEvent('3'), 'build', { index: 0, cards: column('build') });
    });

    expect(reload).toHaveBeenCalledTimes(1);
    // The server's key, not the 'V002V' captured before the drag.
    expect(get('3').boardKey).toBe('W002V');
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it('a drop that leaves the card where it is makes no call', async () => {
    tagAc(`${AC}/ac-1`);
    const { hook, column } = setup();
    await act(async () => {
      await hook.result.current.handleDrop(dropEvent('2'), 'build', { index: 2, cards: column('build') });
    });
    expect(placeSpecs).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
  });

  it('a read-only user makes no placement call', async () => {
    tagAc(`${AC}/ac-1`);
    const { hook, get, column } = setup({ canWrite: false });
    await act(async () => {
      await hook.result.current.handleDrop(dropEvent('3'), 'build', { index: 0, cards: column('build') });
    });
    expect(placeSpecs).not.toHaveBeenCalled();
    expect(updateDocStatus).not.toHaveBeenCalled();
    expect(get('3').boardKey).toBe('V002V');
  });
});

describe('ac-5 — a drop onto a slot in another column moves phase, then places', () => {
  it('calls updateDocStatus first, then placeSpecs with the slot anchor', async () => {
    tagAc(`${AC}/ac-5`);
    vi.mocked(updateDocStatus).mockResolvedValue(undefined);
    vi.mocked(placeSpecs).mockResolvedValue({ placed: [{ handle: 'spec-1', boardKey: 'V003i' }] });
    const { hook, get, column } = setup();

    // spec-1 (build) dropped between spec-4 and spec-5 in verify.
    await act(async () => {
      await hook.result.current.handleDrop(dropEvent('1'), 'verify', { index: 1, cards: column('verify') });
    });

    expect(updateDocStatus).toHaveBeenCalledWith('1', 'verify');
    expect(placeSpecs).toHaveBeenCalledWith(['spec-1'], { after: 'spec-4' });
    expect(vi.mocked(updateDocStatus).mock.invocationCallOrder[0]!).toBeLessThan(
      vi.mocked(placeSpecs).mock.invocationCallOrder[0]!,
    );
    expect(get('1').status).toBe('verify');
    expect(get('1').boardKey).toBe('V003i');
    expect(track).toHaveBeenCalledWith('board.phase_drag', { from: 'build', to: 'verify' });
    expect(track).toHaveBeenCalledWith('board.reorder_drag', expect.objectContaining({ phase: 'verify', crossColumn: true }));
  });

  it('a gate-refused phase move places nothing and rolls back fully', async () => {
    tagAc(`${AC}/ac-5`);
    vi.mocked(updateDocStatus).mockRejectedValue(new ApiError(409, 'gate', 'DONE_GATE_BLOCKED'));
    const { hook, get, column } = setup();

    await act(async () => {
      await hook.result.current.handleDrop(dropEvent('1'), 'verify', { index: 1, cards: column('verify') });
    });

    expect(placeSpecs).not.toHaveBeenCalled();
    expect(get('1').status).toBe('build');
    expect(get('1').boardKey).toBe('V000V');
    // The spec-566 override is still offered...
    expect(hook.result.current.gateBlocked).toMatchObject({ docId: '1', target: 'verify' });

    // ...and completing it is a phase move only: the card keeps its place.
    vi.mocked(updateDocStatus).mockReset().mockResolvedValue(undefined);
    await act(async () => {
      await hook.result.current.completeAfterOverride();
    });
    expect(updateDocStatus).toHaveBeenCalledWith('1', 'verify');
    expect(placeSpecs).not.toHaveBeenCalled();
    expect(get('1').status).toBe('verify');
    expect(get('1').boardKey).toBe('V000V');
  });

  it('any other phase-move failure also places nothing and rolls back', async () => {
    tagAc(`${AC}/ac-5`);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(updateDocStatus).mockRejectedValue(new ApiError(500, 'boom'));
    const { hook, get, column } = setup();

    await act(async () => {
      await hook.result.current.handleDrop(dropEvent('1'), 'verify', { index: 0, cards: column('verify') });
    });

    expect(placeSpecs).not.toHaveBeenCalled();
    expect(get('1').status).toBe('build');
    expect(get('1').boardKey).toBe('V000V');
    expect(hook.result.current.gateBlocked).toBeNull();
    err.mockRestore();
  });

  it('placement fails AND the refetch fails: the captured key comes back, the board stays', async () => {
    tagAc(`${AC}/ac-1`);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(placeSpecs).mockRejectedValue(new ApiError(500, 'boom'));
    const { hook, get, column, reload } = setup({ refetchFails: true });

    await act(async () => {
      await hook.result.current.handleDrop(dropEvent('3'), 'build', { index: 0, cards: column('build') });
    });

    expect(reload).toHaveBeenCalledTimes(1);
    expect(get('3').boardKey).toBe('V002V');
    expect(hook.result.current.notice).toMatch(/spec-3/);
    err.mockRestore();
  });

  it("a placement failure after a good phase move refetches: the phase stands, the key is the server's", async () => {
    tagAc(`${AC}/ac-5`);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(updateDocStatus).mockResolvedValue(undefined);
    vi.mocked(placeSpecs).mockRejectedValue(new ApiError(500, 'boom'));
    // The server took the phase move; the placement failed, so the key is unchanged there.
    const server = board().map((d) => (d.id === '1' ? { ...d, status: 'verify' as const } : d));
    const { hook, get, column, reload } = setup({ server });

    await act(async () => {
      await hook.result.current.handleDrop(dropEvent('1'), 'verify', { index: 0, cards: column('verify') });
    });

    expect(reload).toHaveBeenCalledTimes(1);
    expect(get('1').status).toBe('verify');
    expect(get('1').boardKey).toBe('V000V');
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it('a drop into Done is a phase move only', async () => {
    tagAc(`${AC}/ac-5`);
    vi.mocked(updateDocStatus).mockResolvedValue(undefined);
    const { hook, get } = setup();

    await act(async () => {
      await hook.result.current.handleDrop(dropEvent('1'), 'done', { index: 0, cards: [doc('9', 'done', 'U000V')] });
    });

    expect(updateDocStatus).toHaveBeenCalledWith('1', 'done');
    expect(placeSpecs).not.toHaveBeenCalled();
    expect(get('1').status).toBe('done');
    expect(track).not.toHaveBeenCalledWith('board.reorder_drag', expect.anything());
  });

  it("a drop on a column's empty area is a phase move only, so the card keeps its place", async () => {
    tagAc(`${AC}/ac-5`);
    vi.mocked(updateDocStatus).mockResolvedValue(undefined);
    const { hook, get } = setup();

    await act(async () => {
      await hook.result.current.handleDrop(dropEvent('1'), 'verify', null);
    });

    expect(updateDocStatus).toHaveBeenCalledWith('1', 'verify');
    expect(placeSpecs).not.toHaveBeenCalled();
    expect(get('1').boardKey).toBe('V000V');
  });
});

// ── review follow-ups: out-of-order replies (M1) ───────────────────────────
//
// A retried request can land after a later move of the same card. Each move
// takes a per-card sequence; only the latest move's reply may touch the card.

type Placed = { placed: { handle: string; boardKey: string }[] };
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('M1 — a stale reply never overwrites a later move', () => {
  it('first move fails AFTER the second succeeded: the card keeps the second key', async () => {
    tagAc(`${AC}/ac-1`);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const first = deferred<Placed>();
    const second = deferred<Placed>();
    vi.mocked(placeSpecs).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { hook, get, column, reload } = setup();

    let p1: Promise<void> = Promise.resolve();
    let p2: Promise<void> = Promise.resolve();
    act(() => {
      p1 = hook.result.current.handleDrop(dropEvent('3'), 'build', { index: 0, cards: column('build') });
    });
    act(() => {
      p2 = hook.result.current.handleDrop(dropEvent('3'), 'build', { index: 1, cards: column('build') });
    });
    await act(async () => {
      second.resolve({ placed: [{ handle: 'spec-3', boardKey: 'V000i' }] });
      await p2;
    });
    expect(get('3').boardKey).toBe('V000i');
    await act(async () => {
      first.reject(new ApiError(503, 'retried, then gave up'));
      await p1;
    });
    // The stale failure neither refetches over the later move nor tells the user anything.
    expect(get('3').boardKey).toBe('V000i');
    expect(hook.result.current.notice).toBeNull();
    expect(reload).not.toHaveBeenCalled();
    err.mockRestore();
  });

  it('first move succeeds AFTER the second: the first key is ignored', async () => {
    tagAc(`${AC}/ac-1`);
    const first = deferred<Placed>();
    const second = deferred<Placed>();
    vi.mocked(placeSpecs).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { hook, get, column } = setup();

    let p1: Promise<void> = Promise.resolve();
    let p2: Promise<void> = Promise.resolve();
    act(() => {
      p1 = hook.result.current.handleDrop(dropEvent('3'), 'build', { index: 0, cards: column('build') });
    });
    act(() => {
      p2 = hook.result.current.handleDrop(dropEvent('3'), 'build', { index: 1, cards: column('build') });
    });
    await act(async () => {
      second.resolve({ placed: [{ handle: 'spec-3', boardKey: 'V000i' }] });
      await p2;
    });
    await act(async () => {
      first.resolve({ placed: [{ handle: 'spec-3', boardKey: 'U0zzV' }] });
      await p1;
    });
    expect(get('3').boardKey).toBe('V000i');
  });

  it('a phase rollback restores only the moved card, never a stale board snapshot', async () => {
    tagAc(`${AC}/ac-5`);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const phase = deferred<void>();
    vi.mocked(updateDocStatus).mockReturnValueOnce(phase.promise);
    let docs = board();
    const setDocs = vi.fn((next: unknown) => {
      docs = typeof next === 'function' ? (next as (p: DocSummary[]) => DocSummary[])(docs) : (next as DocSummary[]);
    });
    const hook = renderHook(() =>
      useSpecBoard({ docs, setDocs: setDocs as never, canWrite: true, setDoneExpanded: vi.fn() }),
    );

    let p: Promise<void> = Promise.resolve();
    act(() => {
      p = hook.result.current.handleDrop(dropEvent('1'), 'verify', null);
    });
    // Meanwhile a refetch lands with someone else's change to spec-2.
    act(() => {
      setDocs((prev: DocSummary[]) =>
        prev.map((d) => (d.id === '2' ? { ...d, boardKey: 'U000V', title: 'Renamed' } : d)),
      );
    });
    await act(async () => {
      phase.reject(new ApiError(500, 'boom'));
      await p;
    });
    const by = (id: string) => docs.find((d) => d.id === id)!;
    expect(by('1').status).toBe('build');
    expect(by('2').boardKey).toBe('U000V');
    expect(by('2').title).toBe('Renamed');
    err.mockRestore();
  });

  it('a phase move overtaken by a later move of the same card does not place', async () => {
    tagAc(`${AC}/ac-5`);
    const phase = deferred<void>();
    vi.mocked(updateDocStatus).mockReturnValueOnce(phase.promise).mockResolvedValue(undefined);
    vi.mocked(placeSpecs).mockResolvedValue({ placed: [] });
    const { hook, column } = setup();

    let p1: Promise<void> = Promise.resolve();
    act(() => {
      p1 = hook.result.current.handleDrop(dropEvent('1'), 'verify', { index: 1, cards: column('verify') });
    });
    await act(async () => {
      await hook.result.current.handleDrop(dropEvent('1'), 'verify', null);
    });
    await act(async () => {
      phase.resolve();
      await p1;
    });
    expect(placeSpecs).not.toHaveBeenCalled();
  });
});

describe('review follow-ups — the drop details', () => {
  it('a legacy-status card dropped in the column it shows in is a reorder, not a phase move (L6)', async () => {
    tagAc(`${AC}/ac-1`);
    vi.mocked(placeSpecs).mockResolvedValue({ placed: [] });
    let docs: DocSummary[] = [doc('r', 'specify', 'V000V'), { ...doc('s', 'specify', 'V001V'), status: 'review' }];
    const setDocs = vi.fn((next: unknown) => {
      docs = typeof next === 'function' ? (next as (p: DocSummary[]) => DocSummary[])(docs) : (next as DocSummary[]);
    });
    const hook = renderHook(() =>
      useSpecBoard({ docs, setDocs: setDocs as never, canWrite: true, setDoneExpanded: vi.fn() }),
    );
    await act(async () => {
      await hook.result.current.handleDrop(dropEvent('s'), 'specify', { index: 0, cards: docs });
    });
    expect(updateDocStatus).not.toHaveBeenCalled();
    expect(placeSpecs).toHaveBeenCalledWith(['spec-s'], { before: 'spec-r' });
    expect(docs.find((d) => d.id === 's')!.status).toBe('review');
  });

  it('an optimistic move into Done stamps a completion time so it sorts to the top (L3)', async () => {
    tagAc(`${AC}/ac-6`);
    const phase = deferred<void>();
    vi.mocked(updateDocStatus).mockReturnValueOnce(phase.promise);
    const { hook, get } = setup();
    const before = Date.now();
    let p: Promise<void> = Promise.resolve();
    act(() => {
      p = hook.result.current.handleDrop(dropEvent('1'), 'done', null);
    });
    expect(Date.parse(get('1').statusChangedAt)).toBeGreaterThanOrEqual(before);
    await act(async () => {
      phase.resolve();
      await p;
    });
  });

  it('a failed placement tells the user (L4)', async () => {
    tagAc(`${AC}/ac-1`);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(placeSpecs).mockRejectedValue(new ApiError(500, 'boom'));
    const { hook, column } = setup();
    await act(async () => {
      await hook.result.current.handleDrop(dropEvent('3'), 'build', { index: 0, cards: column('build') });
    });
    expect(hook.result.current.notice).toMatch(/spec-3/);
    err.mockRestore();
  });

  it('the hovered slot clears on leaving the column, on a slot-less dragover, and on drag end', () => {
    tagAc(`${AC}/ac-1`);
    const { hook } = setup();
    const over = { preventDefault: () => {}, dataTransfer: { dropEffect: '' } } as unknown as React.DragEvent<HTMLElement>;
    act(() => hook.result.current.handleDragOver(over, 'build', 2));
    expect(hook.result.current.hoverSlot).toEqual({ column: 'build', index: 2 });
    act(() => hook.result.current.handleDragOver(over, 'build'));
    expect(hook.result.current.hoverSlot).toBeNull();

    act(() => hook.result.current.handleDragOver(over, 'build', 1));
    act(() => hook.result.current.handleDragLeave('verify'));
    expect(hook.result.current.hoverSlot).toEqual({ column: 'build', index: 1 });
    act(() => hook.result.current.handleDragLeave('build'));
    expect(hook.result.current.hoverSlot).toBeNull();
    expect(hook.result.current.dragOverColumn).toBeNull();

    act(() => hook.result.current.handleDragOver(over, 'build', 0));
    act(() => hook.result.current.handleDragEnd());
    expect(hook.result.current.hoverSlot).toBeNull();
  });
});

describe('M2 — the card menu reorders without a drag (WCAG 2.2 SC 2.5.7)', () => {
  it('moves a card with the same placement call, optimistically, and announces it', async () => {
    tagAc(`${AC}/ac-1`);
    vi.mocked(placeSpecs).mockResolvedValue({ placed: [] });
    const { hook, get } = setup();
    await act(async () => {
      await hook.result.current.moveCard(get('3'), { before: 'spec-2' }, 'up');
    });
    expect(placeSpecs).toHaveBeenCalledWith(['spec-3'], { before: 'spec-2' });
    expect(get('3').boardKey! < get('2').boardKey!).toBe(true);
    expect(hook.result.current.announcement).toBe('spec-3 moved up');
    expect(track).toHaveBeenCalledWith(
      'board.reorder_drag',
      expect.objectContaining({ via: 'menu', anchor: 'before' }),
    );
  });

  it('Move to top sends top', async () => {
    tagAc(`${AC}/ac-1`);
    vi.mocked(placeSpecs).mockResolvedValue({ placed: [] });
    const { hook, get } = setup();
    await act(async () => {
      await hook.result.current.moveCard(get('3'), { top: true }, 'to top');
    });
    expect(placeSpecs).toHaveBeenCalledWith(['spec-3'], { top: true });
    expect(hook.result.current.announcement).toBe('spec-3 moved to top');
  });

  it('a failed menu move refetches, says so, and announces nothing', async () => {
    tagAc(`${AC}/ac-1`);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(placeSpecs).mockRejectedValue(new ApiError(500, 'boom'));
    const { hook, get, reload } = setup({ server: recompacted() });
    await act(async () => {
      await hook.result.current.moveCard(get('1'), { after: 'spec-2' }, 'down');
    });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(get('1').boardKey).toBe('W000V');
    expect(hook.result.current.notice).toMatch(/spec-1/);
    expect(hook.result.current.announcement).toBe('');
    err.mockRestore();
  });

  it('read-only users cannot move from the menu', async () => {
    tagAc(`${AC}/ac-1`);
    const { hook, get } = setup({ canWrite: false });
    await act(async () => {
      await hook.result.current.moveCard(get('3'), { top: true }, 'to top');
    });
    expect(placeSpecs).not.toHaveBeenCalled();
  });
});
