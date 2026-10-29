import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { DocChange } from './useDocChangeStream';

// spec-605 ac-29: the nav badge is mounted in every open tab and refetches its count
// from the live stream. It refetches only for a change that can move the number, so
// the task updates, decisions, test results and progress notes a build produces
// cost nothing; a reconnect (an unknown batch) always refetches.
const AC_29 = 'mindset-prod/memex-building-itself/specs/spec-605/acs/ac-29';

const count = vi.hoisted(() => vi.fn(async () => 4));
vi.mock('../api/client', () => ({ fetchDriftInboxCount: count }));

const callbacks = new Set<(changes: DocChange[] | null) => void>();
vi.mock('./useDocChangeStream', () => ({
  useDocChangeStream: (_docId: unknown, onChange: (changes: DocChange[] | null) => void) => {
    callbacks.add(onChange);
  },
}));

import { useDriftInboxCount } from './useDriftInboxCount';

const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter initialEntries={['/ns/mx/drift']}>{children}</MemoryRouter>;

function emit(changes: DocChange[] | null) {
  act(() => {
    for (const cb of callbacks) cb(changes);
  });
}

beforeEach(() => {
  count.mockClear();
  callbacks.clear();
});

describe('useDriftInboxCount live refresh (spec-605 ac-29)', () => {
  it('ignores build traffic and refetches for a change that can move the count', async () => {
    tagAc(AC_29);
    const { result } = renderHook(() => useDriftInboxCount(), { wrapper });
    await waitFor(() => expect(result.current).toBe(4));
    expect(count).toHaveBeenCalledTimes(1);

    emit([
      { entity: 'task', action: 'updated' },
      { entity: 'test_event', action: 'created' },
      { entity: 'comment', action: 'created', payload: { commentType: 'progress' } },
      { entity: 'section', action: 'updated' },
    ]);
    await new Promise((r) => setTimeout(r, 50));
    expect(count).toHaveBeenCalledTimes(1);

    emit([{ entity: 'comment', action: 'created', payload: { commentType: 'drift' } }]);
    await waitFor(() => expect(count).toHaveBeenCalledTimes(2));

    emit(null);
    await waitFor(() => expect(count).toHaveBeenCalledTimes(3));
  });
});
