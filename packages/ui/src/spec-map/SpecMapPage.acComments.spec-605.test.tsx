import { describe, it, expect, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { SpecViewState } from './specViewModel';
import type { Comment, DocCommentsResult, DocWithGraph } from '../api/types';
import type { AcWithVerification } from '../api/acs';

// spec-605 t-9, ac-31 — an open comment on an acceptance criterion (a criterion-rewrite
// proposal) counts on the Spec map like any other open comment.
//
// The view model is built by the REAL buildSpecViewModel from a comments read that
// carries the criterion group, then the page is mounted, so the assertion is on the
// open-comment total the page reports, not on a hand-made index.
const AC_31 = 'mindset-prod/memex-building-itself/specs/spec-605/acs/ac-31';

const state = vi.hoisted(() => ({ current: null as unknown as SpecViewState, reload: vi.fn() }));
vi.mock('./specViewModel', async (orig) => ({
  ...(await orig<typeof import('./specViewModel')>()),
  useSpecViewModel: () => ({ ...state.current, reload: state.reload }),
}));
vi.mock('../components/BylineAssignees', () => ({ BylineAssignees: () => <span>+ Assign</span> }));
vi.mock('../components/TagPicker', () => ({ TagPicker: () => <span>+ Tag</span> }));
vi.mock('../components/BylineSensitive', () => ({ BylineSensitive: () => <span>Sensitive</span> }));
vi.mock('../hooks/useOrgScaffoldBlocks', () => ({ useOrgScaffoldBlocks: () => [] }));
vi.mock('../hooks/useMemexAccess', () => ({ useMemexAccess: () => ({ canWrite: true }) }));
vi.mock('../hooks/usePresence', () => ({ usePresence: () => ({ rows: [] }) }));
vi.mock('../hooks/usePresenceHeartbeat', () => ({ usePresenceHeartbeat: () => {} }));
vi.mock('../hooks/useDocRole', () => ({ useDocRole: () => ({ myRole: 'reviewer', loading: false }) }));
vi.mock('../hooks/useSwitchPosture', () => ({ useSwitchPosture: () => vi.fn() }));
const chat = vi.hoisted(() => ({
  addContextChip: vi.fn(), setDocId: vi.fn(), setDoc: vi.fn(), setNextStep: vi.fn(), setOpenCommentCount: vi.fn(),
  setSpecMapNavigation: vi.fn(),
  scaffoldNav: null as null | { target: { surface?: string; ref?: string }; seq: number },
}));
vi.mock('../components/ChatContext', () => ({ useChat: () => chat }));
vi.mock('../components/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', name: 'Tester' } }) }));
vi.mock('../components/insights/StatsView', () => ({ StatsView: () => <div data-testid="spec-stats-view" /> }));
vi.mock('../api/client', async (orig) => ({
  ...(await orig<typeof import('../api/client')>()),
  fetchDocAssignees: vi.fn(async () => []),
}));

import { SpecMapPage } from './SpecMapPage';
import { buildSpecViewModel } from './specViewModel';

function comment(seq: number, over: Partial<Comment> = {}): Comment {
  return {
    id: `comment-${seq}`,
    seq,
    content: `comment ${seq}`,
    authorName: 'Agent',
    resolvedAt: null,
    createdAt: '2026-10-01T00:00:00Z',
    ...over,
  } as unknown as Comment;
}

describe('spec-605 t-9: the Spec map counts comments on criteria', () => {
  it('includes an open criterion comment in the open-comment total', async () => {
    tagAc(AC_31);
    const doc = {
      id: 'doc', handle: 'spec-7', title: 'A Spec', docType: 'spec', status: 'build',
      createdAt: '2026-09-01T00:00:00Z', tags: [], sections: [], decisions: [], tasks: [],
    } as unknown as DocWithGraph;
    // The index is built from the comments read alone, so no criterion nodes are needed
    // for the page to count a criterion's comment; none are rendered here.
    const acs: AcWithVerification[] = [];
    const criterion = { id: 'ac-uuid-3', seq: 3, statement: 'One row per invoice.' };
    const comments = {
      sections: [],
      decisions: [],
      tasks: [],
      acs: [{ ac: criterion, comments: [comment(1), comment(2, { resolvedAt: '2026-10-02T00:00:00Z' })] }],
    } as unknown as DocCommentsResult;

    const model = buildSpecViewModel({ doc, acs, issues: [], comments });
    expect(model.commentsByItemId.get('ac-uuid-3')?.map((c) => c.seq)).toStrictEqual([1, 2]);

    state.current = { status: 'ready', model };
    render(
      <MemoryRouter initialEntries={['/ns/mx/specs/spec-7']}>
        <Routes>
          <Route path="/:namespace/:memex/specs/:id" element={<SpecMapPage />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(chat.setOpenCommentCount).toHaveBeenLastCalledWith(1));
  });
});
