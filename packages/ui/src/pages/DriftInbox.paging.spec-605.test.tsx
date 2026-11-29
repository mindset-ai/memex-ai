import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { DriftInboxItem } from '../api/client';

// spec-605 t-5: the Drift page loads EVERY open item by following `nextCursor` until no
// page remains, so an inbox larger than one page (50) is shown in full.
//
// Mounted with the real API client over a stubbed network: the server is played by a
// two-page fixture (50 rows, then 7), so the test asserts on the rows the user sees and
// on the requests the page actually sent.
const SPEC = 'mindset-prod/memex-building-itself/specs/spec-605';
const AC_PAGE_FOLLOWS_CURSOR = `${SPEC}/acs/ac-20`;
const AC_PAGE_REACHES_EVERY_ITEM = `${SPEC}/acs/ac-7`;

vi.mock('../components/ChatContext', () => ({
  useChat: () => ({
    addContextChip: vi.fn(),
    sendMessage: vi.fn(),
    enterDriftMode: vi.fn(),
    exitDriftMode: vi.fn(),
    isDriftMode: true,
  }),
}));

// The hook hands its consumer a batch of changes, or null for "unknown, refetch
// everything" (a reconnect). A live refresh here is the null case.
const sseCallbacks = new Set<(changes: null) => void>();
vi.mock('../hooks/useDocChangeStream', () => ({
  useDocChangeStream: (_docId: unknown, onChange: (changes: null) => void) => {
    sseCallbacks.add(onChange);
  },
}));

import { DriftInbox } from './DriftInbox';

const TOTAL = 57;
const PAGE_SIZE = 50;

function row(n: number): DriftInboxItem {
  return {
    commentId: `comment-${n}`,
    commentHandle: `c-${n}`,
    commentType: 'drift',
    source: 'agent',
    authorName: 'Agent',
    content: `Divergence number ${n}.`,
    proposedContent: null,
    proposal: null,
    createdAt: '2026-01-01T00:00:00Z',
    decision: null,
    section: { id: 's-1', sectionType: 'rule', title: null, content: 'Always X.' },
    doc: { id: 'd-7', handle: 'std-7', title: 'Busy standard', docType: 'standard', status: 'approved' },
  };
}

const ALL_ROWS = Array.from({ length: TOTAL }, (_, i) => row(TOTAL - i));
const listRequests: URL[] = [];

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

beforeEach(() => {
  listRequests.length = 0;
  sseCallbacks.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(urlOf(input), 'http://localhost');
      if (!/\/drift$/.test(url.pathname)) return new Response('{}', { status: 404 });
      listRequests.push(url);
      // Page one has no cursor; page two answers `cursor=page-2`.
      if (url.searchParams.get('cursor') === 'page-2') {
        return jsonResponse({ items: ALL_ROWS.slice(PAGE_SIZE), nextCursor: null, total: null });
      }
      return jsonResponse({ items: ALL_ROWS.slice(0, PAGE_SIZE), nextCursor: 'page-2', total: TOTAL });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function mountAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <DriftInbox scope="everyone" />
    </MemoryRouter>,
  );
}

function renderedHandles(): string[] {
  return screen.getAllByTestId('drift-comment-handle').map((el) => el.textContent ?? '');
}

describe('spec-605 t-5: the Drift page loads every open item', () => {
  it('follows nextCursor until no page remains and renders every row once, in order', async () => {
    tagAc(AC_PAGE_FOLLOWS_CURSOR);
    tagAc(AC_PAGE_REACHES_EVERY_ITEM);
    mountAt('/drift');

    await waitFor(() => expect(screen.getAllByTestId('drift-inbox-row')).toHaveLength(TOTAL));
    // Every item exactly once, newest first, including the seven past the first page.
    expect(renderedHandles()).toStrictEqual(ALL_ROWS.map((r) => `#${r.commentHandle.slice(2)}`));
    expect(screen.getByText('#1')).toBeInTheDocument();

    expect(listRequests.map((u) => u.searchParams.get('cursor'))).toStrictEqual([null, 'page-2']);
  });

  it('keeps the ?doc= filter on every page it requests', async () => {
    tagAc(AC_PAGE_FOLLOWS_CURSOR);
    mountAt('/drift?doc=std-7');

    await waitFor(() => expect(screen.getAllByTestId('drift-inbox-row')).toHaveLength(TOTAL));
    expect(listRequests.map((u) => u.searchParams.get('doc'))).toStrictEqual(['std-7', 'std-7']);
    expect(screen.getByTestId('drift-filter-chip')).toHaveTextContent('std-7');
  });

  it('a live refresh reloads the inbox from its first page and shows each row once', async () => {
    tagAc(AC_PAGE_FOLLOWS_CURSOR);
    mountAt('/drift');
    await waitFor(() => expect(screen.getAllByTestId('drift-inbox-row')).toHaveLength(TOTAL));
    expect(sseCallbacks.size).toBeGreaterThan(0);

    act(() => {
      for (const refresh of sseCallbacks) refresh(null);
    });

    await waitFor(() => expect(listRequests).toHaveLength(4));
    expect(listRequests.map((u) => u.searchParams.get('cursor'))).toStrictEqual([
      null,
      'page-2',
      null,
      'page-2',
    ]);
    await waitFor(() => expect(screen.getAllByTestId('drift-inbox-row')).toHaveLength(TOTAL));
    expect(new Set(renderedHandles()).size).toBe(TOTAL);
  });

  it('a load that settles after a newer one never overwrites the newer rows', async () => {
    tagAc(AC_PAGE_FOLLOWS_CURSOR);
    // The first request hangs until released and then answers an older, smaller
    // inbox; every later request answers the current two-page inbox.
    let releaseStale: (() => void) | null = null;
    const realFetch = vi.mocked(globalThis.fetch).getMockImplementation()!;
    let calls = 0;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      calls += 1;
      if (calls === 1) {
        await new Promise<void>((resolve) => {
          releaseStale = resolve;
        });
        return jsonResponse({ items: ALL_ROWS.slice(0, 3), nextCursor: null, total: 3 });
      }
      return realFetch(input, init);
    });

    mountAt('/drift');
    await waitFor(() => expect(releaseStale).not.toBeNull());
    act(() => {
      for (const refresh of sseCallbacks) refresh(null);
    });
    await waitFor(() => expect(screen.getAllByTestId('drift-inbox-row')).toHaveLength(TOTAL));

    await act(async () => {
      releaseStale!();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.getAllByTestId('drift-inbox-row')).toHaveLength(TOTAL);
  });
});
