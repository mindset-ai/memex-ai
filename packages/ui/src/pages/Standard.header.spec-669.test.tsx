// spec-669 — a Standard's own page, tidied (the owner's call, 2026-12-06, after testing
// the built page). Each thing is said once: one title, the plain sentence as its opening
// paragraph, one quiet line of facts with the two agent hand-offs as compact buttons, no
// section number when there is one section, and a discipline shared by every clause
// named once on the section rather than after each clause.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { Standard } from './Standard';
import type { DocSection, DocWithGraph } from '../api/types';
import type { ClauseWithVerification, StandardClauseCoverage } from '../api/clause-coverage';

vi.mock('../components/ChatPanel', () => ({ ChatPanel: () => null }));
vi.mock('../components/chat/OpeningStandardsController', () => ({ OpeningStandardsController: () => null }));
vi.mock('../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => {} }));

const fetchDocMock = vi.fn();
const fetchDocCommentsMock = vi.fn();
vi.mock('../api/client', () => ({
  fetchDoc: (...a: unknown[]) => fetchDocMock(...a),
  fetchDocComments: (...a: unknown[]) => fetchDocCommentsMock(...a),
  fetchDecisionByHandle: vi.fn(),
  NotFoundError: class extends Error {},
}));
const fetchClauseCoverageMock = vi.fn();
vi.mock('../api/clause-coverage', () => ({
  fetchClauseCoverage: (...a: unknown[]) => fetchClauseCoverageMock(...a),
}));

function section(id: string, title: string, seq: number): DocSection {
  return {
    id,
    sectionType: 'body',
    title,
    content: `${title} prose.`,
    seq,
    createdAt: '2025-01-01T00:00:00Z',
    updatedAt: '2025-01-01T00:00:00Z',
  };
}

function standard(sections: DocSection[], over: Partial<DocWithGraph> = {}): DocWithGraph {
  return {
    id: 'doc-2',
    handle: 'std-2',
    title: 'Security — protect secrets, distrust input, grant least privilege',
    docType: 'standard',
    status: 'approved',
    createdAt: '2025-01-01T00:00:00Z',
    statusChangedAt: '2025-01-01T00:00:00Z',
    sections,
    decisions: [],
    tasks: [],
    shortName: 'Protect secrets, distrust input',
    plainSummary: 'Keep secrets out of code and logs, and check everything that comes in.',
    memexDefault: true,
    ...over,
  } as DocWithGraph;
}

function clause(seq: number, sectionId: string, facetKeys: string[]): ClauseWithVerification {
  return {
    clause: {
      id: `cl-id-${seq}`,
      seq,
      sectionId,
      body: `Clause ${seq} body.`,
      isObligation: true,
      testable: true,
      archetype: 'static-scan',
    },
    canonicalRef: `acme/main/standards/std-2/clauses/cl-${seq}`,
    tests: [],
    state: 'untested',
    countable: true,
    daysSinceLastRun: null,
    facetKeys,
  };
}

function mount(doc: DocWithGraph, clauses: ClauseWithVerification[] = []) {
  fetchDocMock.mockResolvedValue(doc);
  fetchDocCommentsMock.mockResolvedValue({ sections: [], decisions: [], tasks: [] });
  fetchClauseCoverageMock.mockResolvedValue({ clauses } as unknown as StandardClauseCoverage);
  render(
    <MemoryRouter initialEntries={['/standards/std-2']}>
      <Routes>
        <Route path="/standards/:id" element={<Standard />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => vi.clearAllMocks());

describe('spec-669 — a Standard page that says each thing once', () => {
  it('opens with the plain sentence, without repeating the short name in front of it', async () => {
    mount(standard([section('s1', 'Rule', 1)]));
    const plain = await screen.findByTestId('standard-plain-terms');
    expect(plain).toHaveTextContent('Keep secrets out of code and logs, and check everything that comes in.');
    expect(plain).not.toHaveTextContent('Protect secrets, distrust input');
  });

  it('falls back to the short name when there is no sentence yet', async () => {
    mount(standard([section('s1', 'Rule', 1)], { plainSummary: null }));
    expect(await screen.findByTestId('standard-plain-terms')).toHaveTextContent('Protect secrets, distrust input');
  });

  it('edits the plain terms from a small pencil with a spoken name, not a word on its own line', async () => {
    mount(standard([section('s1', 'Rule', 1)]));
    const edit = await screen.findByTestId('standard-plain-terms-edit');
    expect(edit).toHaveAccessibleName('Edit the short name and plain-language sentence');
    expect(edit.textContent?.trim()).toBe('');
    // It sits inside the paragraph, at the end of the sentence.
    expect(edit.closest('p')).not.toBeNull();
  });

  it('puts the facts on one quiet line: no "standard" type word', async () => {
    mount(standard([section('s1', 'Rule', 1)]));
    const meta = await screen.findByTestId('standard-meta');
    expect(meta).toHaveTextContent('std-2');
    expect(meta).toHaveTextContent('Memex default');
    expect(within(meta).queryByText(/^standard$/)).toBeNull();
  });

  it('offers the two hand-offs as compact buttons, the explanation kept for the dialog', async () => {
    mount(standard([section('s1', 'Rule', 1)]));
    const meta = await screen.findByTestId('standard-meta');
    expect(within(meta).getByRole('button', { name: /^Change this Standard/ })).toBeInTheDocument();
    expect(within(meta).getByRole('button', { name: /^Attribute to a repo/ })).toBeInTheDocument();
    expect(screen.queryByText(/by pasting this prompt into your coding agent/)).toBeNull();
    // std-34: that the web cannot set attribution is still said, on the button's hover.
    expect(screen.getByTestId('standard-attribution-handoff')).toHaveAttribute(
      'title',
      expect.stringMatching(/cannot set it/),
    );
  });

  it('numbers sections only when there is more than one', async () => {
    mount(standard([section('s1', 'Rule', 1)]));
    const only = await screen.findByTestId('standard-section');
    expect(within(only).getByRole('heading', { level: 2 })).toHaveTextContent(/^Rule$/);
  });

  it('keeps the numbers when there are several sections', async () => {
    mount(standard([section('s1', 'Rule', 1), section('s2', 'Exceptions', 2)]));
    const [first, second] = await screen.findAllByTestId('standard-section');
    expect(within(first).getByRole('heading', { level: 2 })).toHaveTextContent(/^1\s*Rule$/);
    expect(within(second).getByRole('heading', { level: 2 })).toHaveTextContent(/^2\s*Exceptions$/);
  });

  it('names a discipline every clause shares once, on the section, and after a clause only what differs', async () => {
    mount(standard([section('s1', 'Rule', 1)]), [
      clause(1, 's1', ['security']),
      clause(2, 's1', ['security', 'api-design']),
      clause(3, 's1', ['security']),
    ]);
    await screen.findByTestId('clause-row-cl-1');
    const shared = screen.getByTestId('section-shared-facets');
    expect(within(shared).getAllByTestId('facet-pill').map((p) => p.textContent)).toEqual(['security']);
    expect(within(screen.getByTestId('clause-row-cl-1')).queryAllByTestId('facet-pill')).toHaveLength(0);
    expect(
      within(screen.getByTestId('clause-row-cl-2')).getAllByTestId('facet-pill').map((p) => p.textContent),
    ).toEqual(['api-design']);
  });
});
