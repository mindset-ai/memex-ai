// spec-590 t-16 — SectionCard's `chatFocus` prop. A Spec page keeps "Focus chat on this
// section" (the default); the milestone page turns it off, because it has no assistant
// (dec-7, ac-20).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import type { DocSection } from '../api/types';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

const addContextChip = vi.hoisted(() => vi.fn());
vi.mock('./ChatContext', () => ({ useChat: () => ({ addContextChip }) }));
vi.mock('./AuthContext', () => ({ useAuth: () => ({ user: { id: 'u-ada' } }) }));
vi.mock('../api/client', () => ({
  resolveComment: vi.fn(),
  deleteComment: vi.fn(),
  createComment: vi.fn(),
  addCommentMentions: vi.fn(),
}));

import { SectionCard } from './SectionCard';

const section: DocSection = {
  id: 'sec-1',
  sectionType: 'problem',
  title: 'Problem space',
  content: 'Teams copy numbers by hand.',
  seq: 1,
  createdAt: '',
  updatedAt: '',
};

beforeEach(() => addContextChip.mockReset());

describe('SectionCard chatFocus', () => {
  it('keeps "Focus chat on this section" by default, as every Spec page has it', async () => {
    tagAc(AC(20));
    render(<SectionCard section={section} sectionNumber={1} />);
    const button = screen.getByTitle('Focus chat on this section');
    await userEvent.setup().click(button);
    expect(addContextChip).toHaveBeenCalledWith({ type: 'section', id: 'sec-1', label: 'Section 1 — Problem space' });
  });

  it('keeps it in the reading variant by default', () => {
    tagAc(AC(20));
    render(<SectionCard section={section} sectionNumber={1} variant="reading" />);
    expect(screen.getByRole('button', { name: 'Focus chat' })).toBeInTheDocument();
  });

  it('with chatFocus off, offers no chat control and adds no chat chip on a click (ac-20)', async () => {
    tagAc(AC(20));
    const { unmount } = render(<SectionCard section={section} sectionNumber={1} chatFocus={false} />);
    expect(screen.queryByTitle('Focus chat on this section')).toBeNull();
    await userEvent.setup().click(screen.getByText('Teams copy numbers by hand.'));
    expect(addContextChip).not.toHaveBeenCalled();
    unmount();

    render(<SectionCard section={section} sectionNumber={1} variant="reading" chatFocus={false} />);
    expect(screen.queryByRole('button', { name: 'Focus chat' })).toBeNull();
  });
});
