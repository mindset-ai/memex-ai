// spec-page review fixes — a comment that is saved is never reported as failed
// (review item 2, std-53): when its mention or assignment fails afterwards, the
// composer closes, the page re-reads, and the warning says the comment posted.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { SpecViewModel } from '../spec-map/specViewModel';
import { SpecPageCtx, type SpecPageContext } from './pageContext';

const api = vi.hoisted(() => ({
  createDecisionComment: vi.fn(async () => ({ id: 'c-new' })),
  addCommentMentions: vi.fn(async () => {
    throw new Error('mention service down');
  }),
  assignComment: vi.fn(async () => ({})),
  searchMentionableMembers: vi.fn(async () => [{ userId: 'u2', name: 'Harriet', email: 'harriet@example.com' }]),
}));
vi.mock('../api/comments', async (orig) => ({ ...(await orig<typeof import('../api/comments')>()), ...api }));
vi.mock('../api/client', async (orig) => ({ ...(await orig<typeof import('../api/client')>()), searchMentionableMembers: api.searchMentionableMembers }));

import { Margin } from './Margin';

function ctx(over: Partial<SpecPageContext> = {}): SpecPageContext {
  return {
    model: { doc: { id: 'doc', handle: 'spec-1', title: 'T' }, commentsByItemId: new Map() } as unknown as SpecViewModel,
    activity: [],
    now: Date.now(),
    canWrite: true,
    authorName: 'Tester',
    orgBlocks: [],
    agentConnected: true,
    composingOn: 'd1',
    setComposingOn: vi.fn(),
    reload: vi.fn(),
    toast: vi.fn(),
    showPrompt: vi.fn(),
    openDetails: new Set(),
    toggleDetails: vi.fn(),
    openItem: vi.fn(),
    handleOf: () => undefined,
    linkedCommentId: null,
    mentions: {},
    ...over,
  };
}

describe('a comment whose mention fails after it is saved', () => {
  it('closes the composer, re-reads, and warns that it posted — never "could not post"', async () => {
    const page = ctx();
    render(
      <SpecPageCtx.Provider value={page}>
        <Margin itemId="d1" kind="decision" label="dec-1" />
      </SpecPageCtx.Provider>,
    );
    const field = screen.getByTestId('comment-textarea');
    fireEvent.change(field, { target: { value: 'Over to you @Harr' } });
    const option = await screen.findByTestId('mention-option');
    fireEvent.mouseDown(option);
    fireEvent.click(screen.getByTestId('comment-submit'));

    await waitFor(() => expect(page.reload).toHaveBeenCalled());
    expect(api.createDecisionComment).toHaveBeenCalledTimes(1);
    expect(page.setComposingOn).toHaveBeenCalledWith(null);
    expect(page.toast).toHaveBeenCalledWith(expect.stringMatching(/^Comment posted, but the mention didn’t go through/));
    expect(page.toast).not.toHaveBeenCalledWith(expect.stringMatching(/Could not post/));
  });
});
