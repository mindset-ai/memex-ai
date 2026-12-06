// spec-634 ac-14 — a Standard Memex seeded reads "Memex default" on the Standards list and
// the Standard page, where it used to read "unattributed". No person is named: the label is
// the source, and a Standard someone created keeps the spec-544 marker.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { StandardList } from './StandardList';
import { Standard } from './Standard';
import type { DocSummary, DocWithGraph } from '../api/types';

const AC = 'mindset-prod/memex-building-itself/specs/spec-634/acs/ac-14';

// The page docks the Standards agent; these tests don't exercise the chat.
vi.mock('../components/ChatPanel', () => ({ ChatPanel: () => null }));
vi.mock('../components/chat/OpeningStandardsController', () => ({ OpeningStandardsController: () => null }));
vi.mock('../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => {} }));
vi.mock('../components/ChatPanel', () => ({ ChatPanel: () => null }));
vi.mock('../components/chat/OpeningStandardsController', () => ({
  OpeningStandardsController: () => null,
}));
vi.mock('../components/PageHeader', () => ({
  PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
// spec-669: the page also reads the discipline vocabulary; these tests have none.
vi.mock('../api/standards', () => ({
  fetchStandardDisciplines: () => Promise.resolve([]),
  searchStandards: () => Promise.resolve({ results: [] }),
}));
const fetchDocsMock = vi.fn();
const fetchDocMock = vi.fn();
vi.mock('../api/client', () => ({
  fetchDocs: (...args: unknown[]) => fetchDocsMock(...args),
  fetchDoc: (...args: unknown[]) => fetchDocMock(...args),
  fetchDocComments: () => Promise.resolve({ sections: [], decisions: [], tasks: [] }),
  fetchDecisionByHandle: () => Promise.resolve(null),
  fetchClauseCoverage: () => Promise.resolve({ clauses: [] }),
  NotFoundError: class extends Error {},
}));

function summary(overrides: Partial<DocSummary>): DocSummary {
  return {
    id: 'b-1',
    handle: 'std-1',
    title: 'A standard',
    docType: 'standard',
    status: 'approved',
    parentDocId: null,
    createdAt: '2025-01-01T00:00:00Z',
    statusChangedAt: '2025-01-01T00:00:00Z',
    sectionCount: 1,
    archivedAt: null,
    tags: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

describe('spec-634: Memex defaults on the Standards list', () => {
  it('labels a seeded default "Memex default", and a person\'s own Standard is not called one', async () => {
    tagAc(AC);
    fetchDocsMock.mockResolvedValueOnce([
      summary({ id: 'b-1', handle: 'std-1', title: 'Testing rules', memexDefault: true }),
      summary({ id: 'b-2', handle: 'std-2', title: 'Our own rule', memexDefault: false }),
    ]);
    render(
      <MemoryRouter>
        <StandardList />
      </MemoryRouter>,
    );
    await screen.findByText('Testing rules');
    expect(screen.getAllByTestId('standard-memex-default')).toHaveLength(1);
    expect(screen.getByTestId('standard-memex-default')).toHaveTextContent('Memex default');
    // spec-669 dec-7: "unattributed" is said on the Standard's own page, not the card.
    expect(screen.queryAllByTestId('standard-unattributed')).toHaveLength(0);
  });
});

describe('spec-634: a Memex default on the Standard page', () => {
  it('shows "Memex default" instead of "unattributed"', async () => {
    tagAc(AC);
    const doc: DocWithGraph = {
      id: 'b-1',
      handle: 'std-1',
      title: 'Testing rules',
      docType: 'standard',
      status: 'approved',
      createdAt: '2025-01-01T00:00:00Z',
      statusChangedAt: '2025-01-01T00:00:00Z',
      sections: [],
      decisions: [],
      tasks: [],
      tags: [],
      memexDefault: true,
    };
    fetchDocMock.mockResolvedValueOnce(doc);
    render(
      <MemoryRouter initialEntries={['/standards/b-1']}>
        <Routes>
          <Route path="/standards/:id" element={<Standard />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByTestId('standard-memex-default')).toHaveTextContent('Memex default');
    expect(screen.queryByTestId('standard-unattributed')).not.toBeInTheDocument();
  });
});
