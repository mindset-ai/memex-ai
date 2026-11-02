// spec-599 t-5 (dec-1, ac-4, ac-11) — the board's tag filter leaves archived tags out.
// Its dropdown lists the live catalogue only (GET /tags reads live rows; the filter never
// asks for archived ones), so the one way to filter the board by an archived tag is
// Manage Tags' "Filter the board", which puts it in the URL: the filter then shows it as
// the active selection, removable like any other.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { Tag } from '../api/types';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-599/acs/ac-${n}`;

vi.mock('../hooks/useTelemetry', () => ({
  useTelemetry: () => ({ track: vi.fn(), optedOut: false, setOptOut: vi.fn() }),
}));

const LIVE: Tag[] = [
  { id: 't1', memexId: 'm1', scope: 'sprint', value: '43', createdAt: '2026-01-01T00:00:00Z' },
  { id: 't2', memexId: 'm1', scope: null, value: 'bug', createdAt: '2026-01-01T00:00:00Z' },
];
const fetchMemexTags = vi.fn(async () => LIVE);
const fetchArchivedTags = vi.fn(async () => []);
vi.mock('../api/client', () => ({
  fetchMemexTags: () => fetchMemexTags(),
  fetchArchivedTags: () => fetchArchivedTags(),
}));

import { TagFilter } from './TagFilter';

beforeEach(() => vi.clearAllMocks());

describe('the board tag filter and archived tags', () => {
  it('offers the live catalogue only, and never reads archived tags', async () => {
    tagAc(AC(4));
    tagAc(AC(11));
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <TagFilter selected={[]} onChange={vi.fn()} />
      </MemoryRouter>,
    );
    await user.click(screen.getByTestId('tag-filter-toggle'));
    await waitFor(() => expect(screen.getAllByTestId('tag-filter-option')).toHaveLength(2));
    const offered = screen.getAllByTestId('tag-filter-option').map((o) => o.textContent);
    expect(offered).toEqual([expect.stringContaining('sprint::43'), expect.stringContaining('bug')]);
    expect(fetchArchivedTags).not.toHaveBeenCalled();
  });

  it('an archived tag reached from Filter the board shows as the active, removable filter', async () => {
    tagAc(AC(11));
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <MemoryRouter>
        <TagFilter selected={['sprint::42']} onChange={onChange} />
      </MemoryRouter>,
    );
    expect(screen.getByTestId('tag-filter-count')).toHaveTextContent('1');
    await user.click(screen.getByRole('button', { name: 'Remove filter sprint::42' }));
    expect(onChange).toHaveBeenCalledWith([]);
  });
});
