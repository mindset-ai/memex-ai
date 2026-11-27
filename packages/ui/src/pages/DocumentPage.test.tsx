import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';

// spec-645 — `/docs/:id`: a Spec has one page, so a Spec reached here is sent to its
// canonical `/specs/:handle` (query kept, so a `?comment=c-N` link still lands); a
// free-form document is read here, its sections in order.
const AC645 = 'mindset-prod/memex-building-itself/specs/spec-645/acs';

const docs = vi.hoisted(() => ({ fetchDoc: vi.fn() }));
vi.mock('../api/docs', async (orig) => ({ ...(await orig<typeof import('../api/docs')>()), fetchDoc: docs.fetchDoc }));
vi.mock('../hooks/useMemexAccess', () => ({ useMemexAccess: () => ({ canWrite: false }) }));
vi.mock('../hooks/useDocumentTitle', () => ({ useDocumentTitle: () => undefined }));
const chat = vi.hoisted(() => ({ setDocId: vi.fn(), setDoc: vi.fn() }));
vi.mock('../components/ChatContext', () => ({ useChat: () => chat }));
vi.mock('../components/SectionCard', () => ({
  SectionCard: ({ section }: { section: { title: string } }) => <div data-testid="section-card">{section.title}</div>,
}));

import { DocumentPage } from './DocumentPage';
import { NotFoundError } from '../api/errors';

function Where() {
  const loc = useLocation();
  return <div data-testid="where">{loc.pathname + loc.search}</div>;
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/:namespace/:memex/docs/:id" element={<DocumentPage />} />
        <Route path="/:namespace/:memex/specs/:id" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  docs.fetchDoc.mockReset();
  chat.setDocId.mockClear();
  chat.setDoc.mockClear();
});

describe('spec-645: /docs/:id', () => {
  it('sends a Spec to its one page at /specs/:handle, keeping the query', async () => {
    tagAc(`${AC645}/ac-1`);
    tagAc(`${AC645}/ac-5`);
    docs.fetchDoc.mockResolvedValue({ id: 'd1', handle: 'spec-7', docType: 'spec', title: 'A Spec', sections: [] });
    renderAt('/ns/mx/docs/d1?comment=c-3');
    expect(await screen.findByTestId('where')).toHaveTextContent('/ns/mx/specs/spec-7?comment=c-3');
  });

  it('reads a free-form document here: its title and its sections in order', async () => {
    tagAc(`${AC645}/ac-5`);
    docs.fetchDoc.mockResolvedValue({
      id: 'd2',
      handle: 'doc-2',
      docType: 'document',
      title: 'Notes',
      sections: [
        { id: 'b', seq: 2, title: 'Second' },
        { id: 'a', seq: 1, title: 'First' },
      ],
    });
    renderAt('/ns/mx/docs/doc-2');
    expect(await screen.findByRole('heading', { name: 'Notes' })).toBeInTheDocument();
    expect(screen.getAllByTestId('section-card').map((s) => s.textContent)).toEqual(['First', 'Second']);
    // The binding is a passive effect: wait for it rather than racing the commit.
    await waitFor(() => expect(chat.setDocId).toHaveBeenCalledWith('d2'));
  });

  it('says so when the document does not exist', async () => {
    docs.fetchDoc.mockRejectedValue(new NotFoundError('gone'));
    renderAt('/ns/mx/docs/doc-404');
    expect(await screen.findByText('Document not found.')).toBeInTheDocument();
  });
});
