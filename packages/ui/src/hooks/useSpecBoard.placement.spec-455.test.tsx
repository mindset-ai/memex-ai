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

function setup({ canWrite = true }: { canWrite?: boolean } = {}) {
  let docs = board();
  const setDocs = vi.fn((next: unknown) => {
    docs =
      typeof next === 'function' ? (next as (p: DocSummary[]) => DocSummary[])(docs) : (next as DocSummary[]);
  });
  const hook = renderHook(() =>
    useSpecBoard({ docs, setDocs: setDocs as never, canWrite, setDoneExpanded: vi.fn() }),
  );
  const get = (id: string) => docs.find((d) => d.id === id)!;
  const column = (status: SpecKanbanStatus) => board().filter((d) => d.status === status);
  return { hook, get, column };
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

  it('rolls the card back, and logs, when the placement fails', async () => {
    tagAc(`${AC}/ac-1`);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(placeSpecs).mockRejectedValue(new ApiError(500, 'boom'));
    const { hook, get, column } = setup();

    await act(async () => {
      await hook.result.current.handleDrop(dropEvent('3'), 'build', { index: 0, cards: column('build') });
    });

    expect(get('3').boardKey).toBe('V002V');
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

  it('a placement failure after a good phase move keeps the phase and restores the key', async () => {
    tagAc(`${AC}/ac-5`);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(updateDocStatus).mockResolvedValue(undefined);
    vi.mocked(placeSpecs).mockRejectedValue(new ApiError(500, 'boom'));
    const { hook, get, column } = setup();

    await act(async () => {
      await hook.result.current.handleDrop(dropEvent('1'), 'verify', { index: 0, cards: column('verify') });
    });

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
