import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { tagAc } from '@memex-ai-ac/vitest';
import type { DocChange } from './useDocChangeStream';

// spec-610 dec-1: every CI test emission reaches every open list page through the
// Memex-wide stream. A list that cannot render AC health ignores a batch made only of
// test events; the Specs board, which does render it, refetches for them at most once
// per 30 s window (plus jitter) and never freezes for a whole burst. Anything else —
// a user's change, a reconnect — refetches exactly as before.
const AC = 'mindset-prod/memex-building-itself/specs/spec-610/acs';
const AC_5 = `${AC}/ac-5`;
const AC_6 = `${AC}/ac-6`;
const AC_7 = `${AC}/ac-7`;

const callbacks = new Set<(changes: DocChange[] | null) => void>();
vi.mock('./useDocChangeStream', () => ({
  useDocChangeStream: (docId: unknown, onChange: (changes: DocChange[] | null) => void) => {
    // Both hooks must watch the Memex-wide stream.
    if (docId !== null) throw new Error(`expected the Memex-wide stream, got ${String(docId)}`);
    callbacks.add(onChange);
  },
}));

import { useListChangeStream, useBoardChangeStream } from './useListChangeStream';

const TEST_EVENTS: DocChange[] = [
  { entity: 'test_event', action: 'created' },
  { entity: 'test_event', action: 'created' },
];

function emit(changes: DocChange[] | null) {
  act(() => {
    for (const cb of callbacks) cb(changes);
  });
}

beforeEach(() => {
  callbacks.clear();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe('useListChangeStream — lists that show no AC health (ac-7)', () => {
  it('ignores a batch made only of test events', () => {
    tagAc(AC_7);
    const refetch = vi.fn();
    renderHook(() => useListChangeStream(refetch));
    emit(TEST_EVENTS);
    vi.advanceTimersByTime(60_000);
    expect(refetch).not.toHaveBeenCalled();
  });

  it('refetches for any other entity, a mixed batch, and an unknown batch', () => {
    tagAc(AC_7);
    const refetch = vi.fn();
    renderHook(() => useListChangeStream(refetch));
    emit([{ entity: 'document', action: 'updated' }]);
    expect(refetch).toHaveBeenCalledTimes(1);
    emit([...TEST_EVENTS, { entity: 'section', action: 'updated' }]);
    expect(refetch).toHaveBeenCalledTimes(2);
    emit(null);
    expect(refetch).toHaveBeenCalledTimes(3);
  });
});

describe('useBoardChangeStream — the Specs board (ac-5, ac-6)', () => {
  // random() → 0 gives exactly the 30 s window; 1 gives the full 5 s jitter.
  const board = (random = () => 0) => {
    const refetch = vi.fn();
    renderHook(() => useBoardChangeStream(refetch, { random }));
    return refetch;
  };

  it('refetches at most once per 30 s window while test events keep arriving, and at least once per window', () => {
    tagAc(AC_5);
    const refetch = board();
    // A batch every second for two minutes: the restarting debounce used to fire
    // nothing until the burst ended. Now: one refetch per 30 s window.
    for (let s = 0; s < 120; s++) {
      emit(TEST_EVENTS);
      act(() => {
        vi.advanceTimersByTime(1_000);
      });
    }
    expect(refetch).toHaveBeenCalledTimes(4);
  });

  it('fires the window on its trailing edge, never before 30 s', () => {
    tagAc(AC_5);
    const refetch = board();
    emit(TEST_EVENTS);
    act(() => {
      vi.advanceTimersByTime(29_999);
    });
    expect(refetch).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('adds up to 5 s of jitter so tabs opened together drift apart', () => {
    tagAc(AC_5);
    const refetch = board(() => 1);
    emit(TEST_EVENTS);
    act(() => {
      vi.advanceTimersByTime(34_999);
    });
    expect(refetch).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('refetches a non-test change at once, even while a test-event window is pending', () => {
    tagAc(AC_6);
    const refetch = board();
    emit(TEST_EVENTS);
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    emit([{ entity: 'document', action: 'updated' }]);
    expect(refetch).toHaveBeenCalledTimes(1);
    // That refetch already carries the test results — the pending window is dropped.
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('refetches at once on a reconnect or an unreadable event (null batch)', () => {
    tagAc(AC_6);
    const refetch = board();
    emit(TEST_EVENTS);
    emit(null);
    expect(refetch).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('cancels a pending window on unmount', () => {
    const refetch = vi.fn();
    const { unmount } = renderHook(() => useBoardChangeStream(refetch, { random: () => 0 }));
    emit(TEST_EVENTS);
    unmount();
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(refetch).not.toHaveBeenCalled();
  });
});

// The hooks are only as good as their wiring: each list page that cannot render AC
// health must subscribe through useListChangeStream, and the board through
// useBoardChangeStream — a raw `useDocChangeStream(null, …)` left behind would refetch
// on every test event again. DriftInbox and useBadgeCount are not listed: spec-605
// already gives them their own per-entity classifier (utils/driftInboxChanges.ts).
describe('wiring (ac-7)', () => {
  const src = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');
  const LISTS = [
    'pages/DocumentList.tsx',
    'pages/StandardList.tsx',
    'pages/SkillList.tsx',
    'pages/ManageTags.tsx',
    'pages/SpecArchive.tsx',
    'pages/QaReports.tsx',
    'hooks/useQaReports.ts',
  ];

  it.each(LISTS)('%s subscribes through useListChangeStream', (path) => {
    tagAc(AC_7);
    const code = src(path);
    expect(code).toMatch(/useListChangeStream\(/);
    expect(code).not.toMatch(/useDocChangeStream\(null/);
  });

  it('the Specs board subscribes through useBoardChangeStream', () => {
    tagAc(AC_5);
    const code = src('pages/SpecList.tsx');
    expect(code).toMatch(/useBoardChangeStream\(/);
    expect(code).not.toMatch(/useDocChangeStream\(null/);
  });
});
