// spec-599 t-5 — the tag picker on a Spec and archived tags (dec-1, dec-2, dec-4).
//   - archived tags are not offered (the live catalogue read leaves them out);
//   - a note shows only when the typed text EXACTLY matches an archived tag: "[tag] is
//     archived. Restore it to use it." — never on a partial match — and the picker then
//     offers no Create (the server would refuse the name, dec-2);
//   - a Spec's chip for an archived tag is unchanged, and can still be removed.
// RTL/jsdom; the api client is mocked.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tagAc } from '@memex-ai-ac/vitest';
import { TagPicker } from './TagPicker';
import type { Tag } from '../api/types';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-599/acs/ac-${n}`;

const fetchMemexTagsMock = vi.fn();
const fetchArchivedTagsMock = vi.fn();
const setDocTagsMock = vi.fn();
const removeDocTagMock = vi.fn();

vi.mock('../api/client', () => ({
  fetchMemexTags: () => fetchMemexTagsMock(),
  fetchArchivedTags: () => fetchArchivedTagsMock(),
  setDocTags: (docId: string, tags: string[]) => setDocTagsMock(docId, tags),
  removeDocTag: (docId: string, tagId: string) => removeDocTagMock(docId, tagId),
}));

function tag(scope: string | null, value: string): Tag {
  return { id: `${scope ?? 'flat'}-${value}`, memexId: 'mx-1', scope, value, createdAt: '2026-01-01T00:00:00Z' };
}

const LIVE_43 = tag('sprint', '43');
const LIVE_44 = tag('sprint', '44');
const ARCHIVED_42 = { ...tag('sprint', '42'), archivedAt: '2026-10-20T12:00:00Z', assignedCount: 6, milestone: null };

beforeEach(() => {
  vi.clearAllMocks();
  fetchMemexTagsMock.mockResolvedValue([LIVE_43, LIVE_44]);
  fetchArchivedTagsMock.mockResolvedValue([ARCHIVED_42]);
});

async function openPicker(tags: Tag[] = []) {
  const user = userEvent.setup();
  render(<TagPicker canWrite docId="doc-1" tags={tags} />);
  await user.click(screen.getByTestId('tag-picker-add'));
  const input = await screen.findByTestId('tag-picker-input');
  await waitFor(() => expect(fetchArchivedTagsMock).toHaveBeenCalled());
  return { user, input };
}

const optionTexts = () => screen.queryAllByTestId('tag-picker-option').map((o) => o.textContent);

describe('the tag picker leaves archived tags out (ac-11, ac-4)', () => {
  it('offers the live tags only', async () => {
    tagAc(AC(11));
    tagAc(AC(4));
    const { user, input } = await openPicker();
    await waitFor(() => expect(optionTexts()).toEqual(['sprint::43', 'sprint::44']));
    await user.type(input, 'sprint');
    expect(optionTexts()).toEqual(['sprint::43', 'sprint::44']);
    expect(optionTexts()).not.toContain('sprint::42');
  });

  it("a Spec's chip for an archived tag is unchanged, and can still be removed", async () => {
    tagAc(AC(11));
    const user = userEvent.setup();
    removeDocTagMock.mockResolvedValue({ tags: [] });
    const onTagsChange = vi.fn();
    const carried = tag('sprint', '42');
    const { container } = render(<TagPicker canWrite docId="doc-1" tags={[carried]} onTagsChange={onTagsChange} />);
    const chip = screen.getByTestId('tag-chip');
    expect(chip).toHaveAttribute('title', 'sprint::42');
    expect(container.textContent).not.toMatch(/archived/i);
    await user.click(screen.getByRole('button', { name: 'Remove tag sprint::42' }));
    await waitFor(() => expect(removeDocTagMock).toHaveBeenCalledWith('doc-1', carried.id));
    expect(onTagsChange).toHaveBeenCalledWith([]);
  });
});

describe("the exact-match note (ac-12, dec-4)", () => {
  const NOTE = 'sprint::42 is archived. Restore it to use it.';

  it('shows on an exact match, in any case, and offers no Create', async () => {
    tagAc(AC(12));
    tagAc(AC(11));
    const { user, input } = await openPicker();
    await user.type(input, 'Sprint::42');
    expect(await screen.findByTestId('tag-picker-archived-note')).toHaveTextContent(NOTE);
    expect(screen.queryByTestId('tag-picker-create')).not.toBeInTheDocument();
    // Enter does not try to apply the archived name.
    await user.keyboard('{Enter}');
    expect(setDocTagsMock).not.toHaveBeenCalled();
  });

  it('still shows when the archived read lands after the catalogue', async () => {
    tagAc(AC(12));
    let release!: () => void;
    fetchArchivedTagsMock.mockReturnValue(
      new Promise((resolve) => {
        release = () => resolve([ARCHIVED_42]);
      }),
    );
    const { user, input } = await openPicker();
    await waitFor(() => expect(optionTexts()).toEqual(['sprint::43', 'sprint::44']));
    release();
    await user.type(input, 'sprint::42');
    expect(await screen.findByTestId('tag-picker-archived-note')).toHaveTextContent(NOTE);
  });

  it('does not show for a tag this Spec already carries', async () => {
    tagAc(AC(12));
    const user = userEvent.setup();
    render(<TagPicker canWrite docId="doc-1" tags={[tag('sprint', '42')]} />);
    await user.click(screen.getByTestId('tag-picker-add'));
    const input = await screen.findByTestId('tag-picker-input');
    await waitFor(() => expect(fetchArchivedTagsMock).toHaveBeenCalled());
    await user.type(input, 'sprint::42');
    await waitFor(() => expect(optionTexts()).toEqual([]));
    expect(screen.queryByTestId('tag-picker-archived-note')).not.toBeInTheDocument();
  });

  it('Enter applies nothing while the note shows, even with a partial suggestion listed', async () => {
    tagAc(AC(12));
    fetchArchivedTagsMock.mockResolvedValue([{ ...ARCHIVED_42, id: 'sprint-4', value: '4' }]);
    const { user, input } = await openPicker();
    await user.type(input, 'sprint::4');
    expect(await screen.findByTestId('tag-picker-archived-note')).toHaveTextContent(
      'sprint::4 is archived. Restore it to use it.',
    );
    expect(optionTexts()).toEqual(['sprint::43', 'sprint::44']);
    await user.keyboard('{Enter}');
    expect(setDocTagsMock).not.toHaveBeenCalled();
  });

  it('sits outside the listbox, in a polite live region', async () => {
    tagAc(AC(12));
    const { user, input } = await openPicker();
    await user.type(input, 'sprint::42');
    const note = await screen.findByTestId('tag-picker-archived-note');
    expect(note.closest('[role="listbox"]')).toBeNull();
    expect(note.parentElement).toHaveAttribute('aria-live', 'polite');
  });

  it('does not show on a partial match', async () => {
    tagAc(AC(12));
    const { user, input } = await openPicker();
    await user.type(input, 'sprint::4');
    await waitFor(() => expect(optionTexts()).toEqual(['sprint::43', 'sprint::44']));
    expect(screen.queryByTestId('tag-picker-archived-note')).not.toBeInTheDocument();
    await user.type(input, '2x');
    expect(screen.queryByTestId('tag-picker-archived-note')).not.toBeInTheDocument();
  });

  it('a failed archived read leaves the picker working, with no note', async () => {
    tagAc(AC(12));
    fetchArchivedTagsMock.mockRejectedValue(new Error('offline'));
    const { user, input } = await openPicker();
    await user.type(input, 'sprint::42');
    expect(screen.queryByTestId('tag-picker-archived-note')).not.toBeInTheDocument();
    expect(await screen.findByTestId('tag-picker-create')).toBeInTheDocument();
  });
});
