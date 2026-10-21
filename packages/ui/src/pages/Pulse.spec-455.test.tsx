import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { ActivityRow } from '../components/pulse/types';
import type { UsePulseHistoryResult } from '../hooks/usePulseHistory';

// spec-455 t-4 — "bus yes, feed no" on the Pulse live stream. A board placement
// rides the bus (the board follows it live) but must never become a Pulse line;
// the CI firehose keeps reaching the test-signal monitor exactly as before.
const AC19 = 'mindset-prod/memex-building-itself/specs/spec-455/acs/ac-19';
const USER = 'u-1';

let capturedOnRow: ((row: ActivityRow) => void) | null = null;
const usePulseStreamMock = vi.hoisted(() => vi.fn());
vi.mock('../hooks/usePulseStream', () => ({
  usePulseStream: (opts: unknown) => usePulseStreamMock(opts),
}));
const usePulseHistoryMock = vi.hoisted(() => vi.fn());
vi.mock('../hooks/usePulseHistory', () => ({
  usePulseHistory: (filters: unknown) => usePulseHistoryMock(filters),
}));
const usePresenceMock = vi.hoisted(() => vi.fn());
vi.mock('../hooks/usePresence', () => ({
  usePresence: (refs: unknown) => usePresenceMock(refs),
}));
const useTestSignalPulseMock = vi.hoisted(() => vi.fn());
vi.mock('../hooks/useTestSignalPulse', () => ({
  useTestSignalPulse: (w?: number) => useTestSignalPulseMock(w),
}));
const fetchDocsMock = vi.hoisted(() => vi.fn());
vi.mock('../api/client', () => ({
  fetchDocs: (...args: unknown[]) => fetchDocsMock(...args),
}));
const useNeedsAttentionMock = vi.hoisted(() => vi.fn());
vi.mock('../components/pulse/tray/useNeedsAttention', () => ({
  useNeedsAttention: (briefId?: string) => useNeedsAttentionMock(briefId),
}));
vi.mock('../components/AuthContext', () => ({
  useAuth: () => ({
    token: 'fake',
    session: {
      user: { id: USER },
      memberships: [{ slug: 'acme', memexSlug: 'main', memexName: 'Main', name: 'Acme' }],
    },
  }),
}));

import { Pulse } from './Pulse';

let rowSeq = 0;
function liveRow(o: Partial<ActivityRow> = {}): ActivityRow {
  rowSeq += 1;
  return {
    id: `live-${rowSeq}`,
    memexId: 'mx-1',
    briefId: null,
    actorUserId: USER,
    actorName: 'Barrie',
    actorKind: 'human',
    channel: 'rest_ui',
    clientId: null,
    entity: 'decision',
    action: 'updated',
    narrative: 'Did a thing',
    payload: null,
    createdAt: new Date().toISOString(),
    ...o,
  };
}
function history(o: Partial<UsePulseHistoryResult> = {}): UsePulseHistoryResult {
  return { rows: [], loading: false, error: null, hasMore: false, loadOlder: vi.fn(), refresh: vi.fn(), ...o };
}

function renderPulse() {
  return render(
    <MemoryRouter initialEntries={['/acme/main/pulse']}>
      <Routes>
        <Route path="/:namespace/:memex/pulse" element={<Pulse />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  capturedOnRow = null;
  usePulseStreamMock.mockReset();
  usePulseStreamMock.mockImplementation((opts: { onRow?: (r: ActivityRow) => void }) => {
    capturedOnRow = opts?.onRow ?? null;
    return { status: 'connected' };
  });
  usePulseHistoryMock.mockReturnValue(history());
  usePresenceMock.mockReturnValue({ rows: [], loading: false });
  fetchDocsMock.mockResolvedValue([]);
  useNeedsAttentionMock.mockReturnValue({
    unresolvedDecisions: { count: 0, items: [] },
    openQuestions: { count: 0, items: [] },
    driftSignals: { count: 0, items: [] },
    blockedTasks: { count: 0, items: [] },
    loading: false,
    error: null,
    refresh: vi.fn(),
  });
  useTestSignalPulseMock.mockReturnValue({ pulse: null, loading: false, error: null, fetchedAt: 0, refresh: vi.fn() });
});

describe('spec-455 ac-19: a placement never reaches the Pulse live feed', () => {
  it('drops a live spec_placement event while a work event still renders', async () => {
    tagAc(AC19);
    renderPulse();
    await screen.findByTestId('activity-feed');

    act(() => {
      capturedOnRow?.(
        liveRow({
          entity: 'spec_placement',
          action: 'updated',
          narrative: 'Placed spec-3 at the top of the board',
          payload: { handles: ['spec-3'] },
        }),
      );
      capturedOnRow?.(liveRow({ entity: 'decision', action: 'resolved', narrative: 'Resolved dec-1 live' }));
    });

    // The work event renders; the placement leaves no line, grouped or single.
    expect(await screen.findByTitle('Resolved dec-1 live')).toBeInTheDocument();
    expect(screen.queryByTitle('Placed spec-3 at the top of the board')).not.toBeInTheDocument();
    expect(screen.queryAllByTestId('activity-row-group')).toHaveLength(0);
    expect(screen.getAllByTestId('activity-row').map((r) => r.getAttribute('data-entity'))).toEqual([
      'decision',
    ]);
  });

  it('still routes a live test_event to the signal monitor, never the feed', async () => {
    tagAc(AC19);
    renderPulse();
    expect(await screen.findByTestId('test-signals-empty')).toBeInTheDocument();

    act(() => {
      capturedOnRow?.(
        liveRow({
          entity: 'test_event',
          action: 'created',
          channel: 'server',
          actorKind: 'system',
          narrative: 'Test failed for ac-1',
          payload: { status: 'fail' },
        }),
      );
    });

    expect(await screen.findByTestId('test-signals-failing')).toBeInTheDocument();
    expect(screen.queryByTestId('test-signals-empty')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Test failed for ac-1')).not.toBeInTheDocument();
    expect(screen.queryAllByTestId('activity-row')).toHaveLength(0);
  });
});
