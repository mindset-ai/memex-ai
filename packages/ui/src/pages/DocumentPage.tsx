// spec-645 — the `/docs/:id` page. A Spec has one page (spec-map/SpecMapPage), so a
// Spec reached through `/docs/:id` is sent to its canonical `/specs/:handle`, with the
// query string kept (a `?comment=c-N` link still lands). A free-form document — the only
// other kind this route serves — is read here: its title and its sections, in order.
import { useEffect, useState } from 'react';
import { Navigate, useLocation, useParams } from 'react-router-dom';
import { fetchDoc } from '../api/docs';
import { NotFoundError } from '../api/errors';
import type { DocWithGraph } from '../api/types';
import { SectionCard } from '../components/SectionCard';
import { useMemexAccess } from '../hooks/useMemexAccess';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useChat } from '../components/ChatContext';

type Load = { status: 'loading' } | { status: 'missing' } | { status: 'error' } | { status: 'ready'; doc: DocWithGraph };

export function DocumentPage() {
  const { id = '' } = useParams<{ id: string }>();
  const location = useLocation();
  const { canWrite } = useMemexAccess(location.pathname);
  const [load, setLoad] = useState<Load>({ status: 'loading' });

  useEffect(() => {
    let live = true;
    setLoad({ status: 'loading' });
    fetchDoc(id)
      .then((doc) => live && setLoad({ status: 'ready', doc }))
      .catch((err) => {
        if (!live) return;
        if (err instanceof NotFoundError) setLoad({ status: 'missing' });
        else {
          console.error('[document-page] could not load the document', err);
          setLoad({ status: 'error' });
        }
      });
    return () => {
      live = false;
    };
  }, [id]);

  const doc = load.status === 'ready' ? load.doc : null;
  // The document's assistant works on this document, as a Spec's does; unbound on leave.
  const chat = useChat();
  const boundId = doc && doc.docType !== 'spec' ? doc.id : null;
  useEffect(() => {
    if (!boundId || !doc) return;
    chat.setDocId(boundId);
    chat.setDoc(doc);
    return () => {
      chat.setDocId(null);
      chat.setDoc(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boundId]);
  useDocumentTitle({ kind: 'page', title: doc && doc.docType !== 'spec' ? doc.title : '' });

  if (load.status === 'loading') return <div className="px-6 py-4 text-sm text-muted">Loading…</div>;
  if (load.status === 'missing') return <div className="px-6 py-4 text-sm text-muted">Document not found.</div>;
  if (load.status === 'error' || !doc) {
    return (
      <div role="alert" className="px-6 py-4 text-sm text-status-danger-text">
        Could not load this document. Reload the page to try again.
      </div>
    );
  }
  if (doc.docType === 'spec') {
    const pathname = location.pathname.replace(/\/docs\/[^/]+$/, `/specs/${doc.handle}`);
    return <Navigate to={{ pathname, search: location.search }} replace />;
  }

  const sections = [...doc.sections].sort((a, b) => a.seq - b.seq);
  return (
    <div className="px-6 py-4" data-testid="document-page">
      <h1 className="font-game text-2xl text-heading">{doc.title}</h1>
      <div className="mt-4 space-y-4">
        {sections.map((section, i) => (
          <SectionCard key={section.id} section={section} sectionNumber={i + 1} variant="reading" canWrite={canWrite} />
        ))}
      </div>
    </div>
  );
}
