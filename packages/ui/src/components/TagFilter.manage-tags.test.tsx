// spec-418 t-5 (ac-9) — there is a SINGLE entry point to the Manage-tags surface.
// spec-647 (ac-5) moved it from the TagFilter dropdown into the Specs page's ⋯ menu,
// so the dropdown now carries none, and the page names it exactly once.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { Tag } from '../api/types';

const AC = 'mindset-prod/memex-building-itself/specs/spec-418/acs';
const SRC_DIR = dirname(fileURLToPath(import.meta.url));

vi.mock('../hooks/useTelemetry', () => ({
  useTelemetry: () => ({ track: vi.fn(), optedOut: false, setOptOut: vi.fn() }),
}));

const CATALOGUE: Tag[] = [
  { id: 't1', memexId: 'm1', scope: 'priority', value: 'high', createdAt: '2026-01-01T00:00:00Z' },
];
vi.mock('../api/client', () => ({
  fetchMemexTags: vi.fn(async () => CATALOGUE),
}));

import { TagFilter } from './TagFilter';

describe('TagFilter — Manage tags entry (ac-9)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('the TagFilter dropdown carries no Manage tags entry of its own', async () => {
    tagAc(`${AC}/ac-9`);
    render(
      <MemoryRouter>
        <TagFilter selected={[]} onChange={vi.fn()} />
      </MemoryRouter>,
    );

    await userEvent.click(screen.getByTestId('tag-filter-toggle'));
    await screen.findByTestId('tag-filter-option');
    expect(screen.queryByTestId('tag-filter-manage')).toBeNull();
    expect(screen.queryByText(/manage tags/i)).toBeNull();
  });

  it('the Specs page names Manage tags exactly once — its ⋯ menu is the only entry', () => {
    tagAc(`${AC}/ac-9`);
    tagAc('mindset-prod/memex-building-itself/specs/spec-647/acs/ac-5');
    const specList = readFileSync(join(SRC_DIR, '../pages/SpecList.tsx'), 'utf8');
    expect(specList.match(/label: 'Manage tags'/g)).toHaveLength(1);
    expect(specList.match(/tenantPath\('\/specs\/tags'\)/g)).toHaveLength(1);
  });
});
