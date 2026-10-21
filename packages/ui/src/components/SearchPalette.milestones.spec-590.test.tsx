// spec-590 t-4 — a milestone search hit in the ⌘K palette: the row shows the
// `ms-N` handle and a Milestone kind badge (no status pill — a milestone's
// documents.status is unused, dec-11), groups under "Milestones" in the content
// lane, and opens the milestone's canonical path (ac-36: found by search and the
// handle jump).

import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tagAc } from '@memex-ai-ac/vitest';
import { SearchPalette } from './SearchPalette';
import { searchMemexApi, type SearchEnvelope, type SearchHit } from '../api/client';

vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client');
  return { ...actual, searchMemexApi: vi.fn() };
});

const navigateMock = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => navigateMock };
});

const AC_36 = 'mindset-prod/memex-building-itself/specs/spec-590/acs/ac-36';
const PATH = 'acme/main/milestones/ms-3';

function milestoneHit(over: Partial<SearchHit> = {}): SearchHit {
  return {
    kind: 'milestone',
    path: PATH,
    title: 'Q4 launch',
    status: 'draft',
    score: 0.6,
    strategies: ['handle'],
    matchingSections: [],
    ...over,
  };
}

function renderOpen(env: SearchEnvelope) {
  vi.mocked(searchMemexApi).mockResolvedValue(env);
  return render(
    <MemoryRouter>
      <SearchPalette open onOpenChange={() => {}} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.mocked(searchMemexApi).mockReset();
  navigateMock.mockReset();
});

describe('SearchPalette — milestone hits (ac-36)', () => {
  it('a jump-to milestone row shows ms-N and the Milestone badge, with no status pill', async () => {
    tagAc(AC_36);
    const user = userEvent.setup();
    renderOpen({ jumpTo: [milestoneHit()], assigned: [], content: [] });

    await user.type(screen.getByRole('combobox'), 'ms3');
    const row = (await screen.findByText('Q4 launch')).closest('[cmdk-item]') as HTMLElement;
    expect(within(row).getByTestId('search-handle').textContent).toBe('ms-3');
    expect(within(row).getByText('Milestone')).toBeInTheDocument();
    expect(within(row).queryByText('draft')).toBeNull();
  });

  it('picking the row navigates to the milestone canonical path', async () => {
    tagAc(AC_36);
    const user = userEvent.setup();
    renderOpen({ jumpTo: [milestoneHit()], assigned: [], content: [] });

    await user.type(screen.getByRole('combobox'), 'ms-3');
    await user.click(await screen.findByText('Q4 launch'));
    expect(navigateMock).toHaveBeenCalledWith(`/${PATH}`);
  });

  it('a content milestone hit groups under a Milestones heading', async () => {
    tagAc(AC_36);
    const user = userEvent.setup();
    renderOpen({
      jumpTo: [],
      assigned: [],
      content: [
        milestoneHit({
          strategies: ['fts'],
          matchingSections: [
            { id: 's1', sectionType: 'problem', title: 'Problem space', content: 'Launch need.', matchedVia: 'fts' },
          ],
        }),
      ],
    });

    await user.type(screen.getByRole('combobox'), 'launch');
    await screen.findByText('Q4 launch');
    const headings = Array.from(
      screen.getByRole('listbox').querySelectorAll('[cmdk-group-heading]'),
    ).map((el) => el.textContent);
    expect(headings).toContain('Milestones');
  });
});
