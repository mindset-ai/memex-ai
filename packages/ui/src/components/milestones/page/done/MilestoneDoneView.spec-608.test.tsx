// spec-608 t-7 (dec-2) — Done's Acceptance row adds "n removed" when any milestone AC was
// removed, then each removed AC with its words, who, when and why (ac-16, ac-1). The lines
// are the server's (services/milestones/text.ts acceptanceRow), shown exactly as sent, so
// the page and MCP `get ms-N` read the same record. Made-up people (std-31).

import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import { milestoneDetail, milestoneDone } from '../../../../test/milestoneFixtures';
import { MilestoneDoneView } from './MilestoneDoneView';

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-608/acs/ac-${n}`;

function renderDone(acceptance: string[]) {
  const done = milestoneDone({
    rows: { timeline: [], scope: [], descoped: [], issues: [], acceptance, people: [] },
  });
  render(
    <MemoryRouter>
      <MilestoneDoneView
        milestone={milestoneDetail({ stage: 'done', done })}
        done={done}
        canWrite={false}
        onChanged={vi.fn()}
      />
    </MemoryRouter>,
  );
  const row = screen.getAllByTestId('milestone-done-row').find((r) => r.getAttribute('data-row') === 'acceptance')!;
  return within(row).getAllByTestId('milestone-done-row-line').map((l) => l.textContent);
}

describe("Done's Acceptance row", () => {
  it('adds "n removed" and each removed AC with who, when and why (ac-16, ac-1)', () => {
    tagAc(AC(16));
    tagAc(AC(1));
    const lines = [
      'ac-1: Refunds work end to end · Accepted by Ada Quill, 23 Oct 2026',
      '2 removed',
      'ac-2: Partners can export a report · Removed 2 Nov 2026 by Ada Quill: Moved to phase 2',
      'ac-3: The board shows blockers · Removed 2 Nov 2026 by Bo Tamsin',
    ];
    expect(renderDone(lines)).toEqual(lines);
  });

  it('says nothing about removals when none was removed', () => {
    tagAc(AC(16));
    const lines = ['ac-1: Refunds work end to end · Accepted by Ada Quill, 23 Oct 2026'];
    expect(renderDone(lines)).toEqual(lines);
  });
});
