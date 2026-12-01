import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { DriftInboxItem } from '../api/client';
import type { DocChange } from '../hooks/useDocChangeStream';

// spec-605 ac-29: a reload reads every page of the inbox, so the Drift page reloads
// only for a change that can alter a row ON THIS PAGE, never for the traffic a build
// produces (progress notes, edits to other documents, test results on other
// criteria). It reads the server's largest page, and a load that a newer one
// supersedes is aborted rather than left paging to the end.
//
// Mounted with the real API client over a stubbed network.
const SPEC = 'mindset-prod/memex-building-itself/specs/spec-605';
const AC_29 = `${SPEC}/acs/ac-29`;

vi.mock('../components/ChatContext', () => ({
  useChat: () => ({
    addContextChip: vi.fn(),
    sendMessage: vi.fn(),
    enterDriftMode: vi.fn(),
    exitDriftMode: vi.fn(),
    isDriftMode: true,
  }),
}));

const sseCallbacks = new Set<(changes: DocChange[] | null) => void>();
vi.mock('../hooks/useDocChangeStream', () => ({
  useDocChangeStream: (_docId: unknown, onChange: (changes: DocChange[] | null) => void) => {
    sseCallbacks.add(onChange);
  },
}));

import { DriftInbox } from './DriftInbox';

const DRIFT_ROW: DriftInboxItem = {
  commentId: 'comment-2',
  commentHandle: 'c-2',
  commentType: 'drift',
  source: 'agent',
  authorName: 'Agent',
  content: 'The module is called util2.',
  proposedContent: null,
  proposal: null,
  createdAt: '2026-01-01T00:00:00Z',
  decision: null,
  section: { id: 's-1', sectionType: 'rule', title: null, content: 'Name things plainly.' },
  doc: { id: 'd-std', handle: 'std-7', title: 'Naming', docType: 'standard', status: 'approved' },
  assignee: null,
};
const CRITERION_ROW: DriftInboxItem = {
  ...DRIFT_ROW,
  commentId: 'comment-1',
  commentHandle: 'c-1',
  commentType: 'plan_revision',
  kind: 'criterion_rewrite',
  content: 'Proposed supersession',
  section: null,
  doc: { id: 'd-spec', handle: 'spec-9', title: 'Exporter', docType: 'spec', status: 'build' },
  ac: { handle: 'ac-3', kind: 'implementation', statement: 'One row per invoice.', tests: [] },
};
const ROWS = [DRIFT_ROW, CRITERION_ROW];

const requests: Array<{ url: URL; signal: AbortSignal | undefined }> = [];
let respond: (url: URL) => Promise<Response>;

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  requests.length = 0;
  sseCallbacks.clear();
  respond = async () => jsonResponse({ items: ROWS, nextCursor: null, total: ROWS.length });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(raw, 'http://localhost');
      if (!/\/drift$/.test(url.pathname)) return new Response('{}', { status: 404 });
      requests.push({ url, signal: init?.signal ?? undefined });
      return respond(url);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function mounted() {
  render(
    <MemoryRouter initialEntries={['/drift']}>
      <DriftInbox scope="everyone" />
    </MemoryRouter>,
  );
  await waitFor(() => expect(screen.getAllByTestId('drift-inbox-row')).toHaveLength(2));
}

function emit(changes: DocChange[] | null) {
  act(() => {
    for (const refresh of sseCallbacks) refresh(changes);
  });
}

const settle = () => new Promise((r) => setTimeout(r, 50));

describe('spec-605 ac-29: what reloads the Drift page', () => {
  it('reads the server’s largest page', async () => {
    tagAc(AC_29);
    await mounted();
    expect(requests.map((r) => r.url.searchParams.get('limit'))).toStrictEqual(['200']);
  });

  it('ignores the traffic a build produces', async () => {
    tagAc(AC_29);
    await mounted();
    const buildTraffic: DocChange[][] = [
      [{ entity: 'comment', action: 'created', docId: 'd-spec', payload: { commentType: 'progress' } }],
      [{ entity: 'comment', action: 'created', docId: 'd-other', payload: { commentType: 'discussion' } }],
      [{ entity: 'section', action: 'updated', docId: 'd-other' }],
      [{ entity: 'ac', action: 'created', docId: 'd-other' }],
      [{ entity: 'decision', action: 'updated', docId: 'd-spec' }],
      [{ entity: 'test_event', action: 'created', payload: { subjectRef: 'ns/mx/specs/spec-4/acs/ac-3' } }],
      [{ entity: 'task', action: 'updated', docId: 'd-spec' }],
    ];
    for (const batch of buildTraffic) {
      emit(batch);
      await settle();
      expect({ batch, requests: requests.length }).toStrictEqual({ batch, requests: 1 });
    }
  });

  it('reloads for a change that can alter a row on the page', async () => {
    tagAc(AC_29);
    await mounted();
    const relevant: DocChange[][] = [
      [{ entity: 'comment', action: 'created', docId: 'd-other', payload: { commentType: 'drift' } }],
      [{ entity: 'comment', action: 'created', docId: 'd-other', payload: { commentType: 'plan_revision' } }],
      [{ entity: 'comment', action: 'created', docId: 'd-other' }],
      [{ entity: 'comment', action: 'updated', docId: 'd-std' }],
      [{ entity: 'section', action: 'updated', docId: 'd-std' }],
      // A document restored or moved in brings its items into the inbox.
      [{ entity: 'document', action: 'updated', docId: 'd-other' }],
      [{ entity: 'ac', action: 'updated', docId: 'd-spec' }],
      [{ entity: 'test_event', action: 'created', payload: { subjectRef: 'ns/mx/specs/spec-9/acs/ac-3' } }],
    ];
    let expected = 1;
    for (const batch of relevant) {
      emit(batch);
      expected += 1;
      await waitFor(() => expect({ batch, requests: requests.length }).toStrictEqual({ batch, requests: expected }));
    }
  });

  it('aborts a load that a newer one supersedes, so it reads no further pages', async () => {
    tagAc(AC_29);
    await mounted();
    // The next load's first page hangs; a newer change arrives while it does.
    let release: (() => void) | null = null;
    respond = (url) =>
      url.searchParams.get('cursor') === null && release === null
        ? new Promise<Response>((resolve) => {
            release = () => resolve(jsonResponse({ items: ROWS.slice(0, 1), nextCursor: 'page-2', total: 3 }));
          })
        : Promise.resolve(jsonResponse({ items: ROWS, nextCursor: null, total: ROWS.length }));

    emit(null);
    await waitFor(() => expect(release).not.toBeNull());
    const superseded = requests[requests.length - 1]!;
    emit(null);
    await waitFor(() => expect(superseded.signal?.aborted).toBe(true));

    await act(async () => {
      release!();
      await settle();
    });
    expect(requests.some((r) => r.url.searchParams.get('cursor') === 'page-2')).toBe(false);
    expect(screen.getAllByTestId('drift-inbox-row')).toHaveLength(2);
  });
});
