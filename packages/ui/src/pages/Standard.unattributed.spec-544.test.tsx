// spec-544 ac-21 — an unattributed Standard is visibly unattributed. Under fail-open a
// Standard with no attribution binds every repo, so "nobody has classified this yet" must
// never look the same as "deliberately attributed to both".
//
// Since spec-669 dec-7 the Standards list's cards carry attribution chips and "Memex
// default" only; the "unattributed" marker is shown on the Standard's own page, which is
// where this is proved.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { Standard } from './Standard';
import type { DocWithGraph, Tag } from '../api/types';

const AC_21 = 'mindset-prod/memex-building-itself/specs/spec-544/acs/ac-21';

vi.mock('../components/ChatPanel', () => ({ ChatPanel: () => null }));
vi.mock('../components/chat/OpeningStandardsController', () => ({ OpeningStandardsController: () => null }));
vi.mock('../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => {} }));
const fetchDocMock = vi.fn();
vi.mock('../api/client', () => ({
  fetchDoc: (...args: unknown[]) => fetchDocMock(...args),
  fetchDocComments: () => Promise.resolve({ sections: [], decisions: [], tasks: [] }),
  fetchDecisionByHandle: () => Promise.resolve(null),
  NotFoundError: class extends Error {},
}));

const repoTag = (value: string): Tag => ({ id: `tag-${value}`, memexId: 'mx-1', scope: null, value }) as Tag;

function standard(overrides: Partial<DocWithGraph> = {}): DocWithGraph {
  return {
    id: 'b-1',
    handle: 'std-52',
    title: 'Nobody has classified me',
    docType: 'standard',
    status: 'approved',
    createdAt: '2025-01-01T00:00:00Z',
    statusChangedAt: '2025-01-01T00:00:00Z',
    sections: [],
    decisions: [],
    tasks: [],
    ...overrides,
  };
}

function mount() {
  return render(
    <MemoryRouter initialEntries={['/standards/b-1']}>
      <Routes>
        <Route path="/standards/:id" element={<Standard />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => vi.clearAllMocks());

describe('spec-544: an unattributed Standard is visibly unattributed (ac-21)', () => {
  it('renders a marker, not zero chips', async () => {
    tagAc(AC_21);
    fetchDocMock.mockResolvedValueOnce(standard({ tags: [] }));
    mount();
    await screen.findByText('Nobody has classified me');
    expect(screen.queryAllByTestId('tag-chip')).toHaveLength(0);
    expect(screen.getByTestId('standard-unattributed')).toHaveTextContent('unattributed');
  });

  it('renders NO marker once a Standard is attributed', async () => {
    tagAc(AC_21);
    fetchDocMock.mockResolvedValueOnce(standard({ tags: [repoTag('memex-ai')] }));
    mount();
    await screen.findByTestId('tag-chip');
    expect(screen.queryByTestId('standard-unattributed')).not.toBeInTheDocument();
  });

  it('treats an absent tags field the same as an empty one', async () => {
    tagAc(AC_21);
    fetchDocMock.mockResolvedValueOnce(standard());
    mount();
    await screen.findByText('Nobody has classified me');
    expect(screen.getByTestId('standard-unattributed')).toBeInTheDocument();
  });
});
