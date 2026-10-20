// spec-590 t-4 — milestones are documents rows, but they have their own Milestones
// page, so the generic Documents list leaves them out (ac-36).

import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { DocumentList } from './DocumentList';
import type { DocSummary } from '../api/types';

vi.mock('../hooks/useDocChangeStream', () => ({ useDocChangeStream: () => {} }));

const fetchDocsMock = vi.fn();
vi.mock('../api/client', () => ({
  fetchDocs: (...args: unknown[]) => fetchDocsMock(...args),
}));

const AC_36 = 'mindset-prod/memex-building-itself/specs/spec-590/acs/ac-36';

function doc(overrides: Partial<DocSummary>): DocSummary {
  return {
    id: 'd-1',
    handle: 'doc-1',
    title: 'Untitled',
    docType: 'document',
    status: 'draft',
    parentDocId: null,
    createdAt: '2025-01-01T00:00:00Z',
    statusChangedAt: '2025-01-01T00:00:00Z',
    sectionCount: 0,
    archivedAt: null,
    ...overrides,
  };
}

describe('DocumentList — milestones excluded (ac-36)', () => {
  it('lists free-form documents but never a milestone', async () => {
    tagAc(AC_36);
    fetchDocsMock.mockResolvedValueOnce([
      doc({ id: 'd-1', title: 'A runbook', docType: 'runbook', handle: 'doc-1' }),
      doc({ id: 'd-2', title: 'Q4 launch', docType: 'milestone', handle: 'ms-1' }),
    ]);

    render(
      <MemoryRouter>
        <DocumentList />
      </MemoryRouter>,
    );

    expect(await screen.findByText('A runbook')).toBeInTheDocument();
    expect(screen.queryByText('Q4 launch')).not.toBeInTheDocument();
  });
});
