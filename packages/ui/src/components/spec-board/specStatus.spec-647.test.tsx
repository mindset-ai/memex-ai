// spec-647 t-2 — one status per Spec, and the slim board card.
//
//   ac-6  specStatus(): failing > open decisions > Paused > verified count; none otherwise.
//   ac-8  list rows and board cards draw the SAME SpecStatus; the card drops everything else.
//   ac-4  a board card shows only the title, the owner's avatar and that one status.

import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { AcHealth, DocSummary } from '../../api/types';
import { specStatus, SpecStatus, decisionsLabel } from './specStatus';
import { KanbanColumn } from './KanbanColumn';
import { SpecListView } from './SpecListView';

const SPEC = 'mindset-prod/memex-building-itself/specs/spec-647';
const ac = (n: number) => `${SPEC}/acs/ac-${n}`;

function health(over: Partial<AcHealth> = {}): AcHealth {
  return {
    totalActive: 5,
    covered: 5,
    verified: 5,
    failing: 0,
    stale: 0,
    untested: 0,
    accepted: 0,
    superseded: 0,
    overrides: 0,
    reopens: 0,
    revised: 0,
    ...over,
  };
}

function summary(over: Partial<DocSummary> & Pick<DocSummary, 'id' | 'handle' | 'title'>): DocSummary {
  return {
    docType: 'spec',
    status: 'build',
    parentDocId: null,
    createdAt: '2026-06-25T00:00:00.000Z',
    statusChangedAt: '2026-06-25T00:00:00.000Z',
    sectionCount: 0,
    archivedAt: null,
    ...over,
  } as DocSummary;
}

const FAILING = health({ verified: 4, failing: 1 });
const PAUSE = { pausedAt: '2026-10-01T00:00:00.000Z', pausedByName: 'A teammate', pauseReason: 'waiting' };

describe('specStatus precedence (spec-647 dec-1, ac-6)', () => {
  it('returns each rung on its own', () => {
    tagAc(ac(6));
    expect(specStatus({ acHealth: FAILING })).toBe('failing');
    expect(specStatus({ openDecisions: 2 })).toBe('decisions');
    expect(specStatus({ ...PAUSE })).toBe('paused');
    expect(specStatus({ acHealth: health() })).toBe('verified');
  });

  it('returns none when there is nothing to say', () => {
    tagAc(ac(6));
    expect(specStatus({})).toBeNull();
    expect(specStatus({ openDecisions: 0, pausedAt: null })).toBeNull();
    expect(specStatus({ acHealth: health({ totalActive: 0, covered: 0, verified: 0, superseded: 2 }) })).toBeNull();
  });

  it('failing beats decisions, Paused and verified', () => {
    tagAc(ac(6));
    expect(specStatus({ acHealth: FAILING, openDecisions: 3, ...PAUSE })).toBe('failing');
    expect(specStatus({ acHealth: FAILING, ...PAUSE })).toBe('failing');
  });

  it('decisions beat Paused and verified', () => {
    tagAc(ac(6));
    expect(specStatus({ acHealth: health(), openDecisions: 1, ...PAUSE })).toBe('decisions');
    expect(specStatus({ acHealth: health(), openDecisions: 1 })).toBe('decisions');
  });

  it('Paused beats verified', () => {
    tagAc(ac(6));
    expect(specStatus({ acHealth: health(), ...PAUSE })).toBe('paused');
  });

  it('draws the label each rung names', () => {
    tagAc(ac(6));
    const { rerender } = render(<SpecStatus doc={{ acHealth: FAILING, openDecisions: 2 }} />);
    expect(screen.getByTestId('spec-status')).toHaveTextContent('1 failing');
    rerender(<SpecStatus doc={{ openDecisions: 2, ...PAUSE }} />);
    expect(screen.getByTestId('spec-status')).toHaveTextContent('2 decisions');
    rerender(<SpecStatus doc={{ ...PAUSE, acHealth: health() }} />);
    expect(screen.getByTestId('spec-status')).toHaveTextContent(/^Paused$/);
    rerender(<SpecStatus doc={{ acHealth: health() }} />);
    expect(screen.getByTestId('spec-status')).toHaveTextContent('5/5 verified');
    rerender(<SpecStatus doc={{}} />);
    expect(screen.queryByTestId('spec-status')).toBeNull();
    expect(decisionsLabel(1)).toBe('1 decision');
  });

  // spec-566 dec-7 / dec-2: the retirement, override and reopen counts qualify the AC
  // figure; they are not a status. A higher rung (or no rung) must not hide them, or
  // "an override nobody can see becomes the normal path" (journey-75).
  it('keeps the spec-566 coverage annotations visible whichever rung wins', () => {
    tagAc(ac(8));
    const { rerender } = render(
      <SpecStatus doc={{ acHealth: health({ overrides: 1 }), openDecisions: 1 }} />,
    );
    expect(screen.getByTestId('spec-status')).toHaveAttribute('data-status-kind', 'decisions');
    expect(screen.getByTestId('spec-status')).toHaveTextContent('1 decision');
    expect(screen.getByTestId('spec-status')).toHaveTextContent(/1 gate override/);
    rerender(<SpecStatus doc={{ acHealth: health({ reopens: 1 }), ...PAUSE }} />);
    expect(screen.getByTestId('spec-status')).toHaveAttribute('data-status-kind', 'paused');
    expect(screen.getByTestId('spec-status')).toHaveTextContent(/1 reopen/);
    // No live criteria, but some were retired: no status rung, the count still shows.
    rerender(
      <SpecStatus doc={{ acHealth: health({ totalActive: 0, covered: 0, verified: 0, superseded: 2 }) }} />,
    );
    expect(screen.queryByTestId('spec-status')).toBeNull();
    expect(screen.getByText(/2 superseded/)).toBeInTheDocument();
  });
});

function renderColumn(docs: DocSummary[]) {
  return render(
    <MemoryRouter>
      <KanbanColumn
        id="build"
        label="Build"
        docs={docs}
        isOver={false}
        draggingId={null}
        buildMenuItems={() => []}
        canWrite={false}
        onDragStart={() => {}}
        onDragEnd={() => {}}
        onDragOver={() => {}}
        onDragLeave={() => {}}
        onDrop={() => {}}
      />
    </MemoryRouter>,
  );
}

describe('the slim board card (spec-647 ac-4, ac-8)', () => {
  const busy = summary({
    id: 'b1',
    handle: 'spec-7',
    title: 'Busy spec',
    parentDocId: 'p1',
    parent: { id: 'p1', handle: 'spec-1', title: 'Parent', docType: 'spec' },
    creator: { name: 'Creator Person', email: 'creator@example.test' },
    assignees: [{ userId: 'u1', name: 'Owner Person', email: 'owner@example.test' }],
    groundedInCode: true,
    tags: [{ id: 't1', memexId: 'm', scope: 'area', value: 'ui', createdAt: '2026-01-01T00:00:00.000Z' }],
    acHealth: health({ verified: 3 }),
    openDecisions: 2,
  });

  it('shows only the title, the owner avatar and the single status', () => {
    tagAc(ac(4));
    tagAc(ac(8));
    renderColumn([busy]);
    const card = screen.getByTestId('spec-card');
    expect(within(card).getByRole('heading', { level: 3 })).toHaveTextContent('Busy spec');
    expect(within(card).getByTestId('spec-card-owner')).toHaveAttribute('title', 'Owner Person');
    expect(within(card).getByTestId('spec-status')).toHaveAttribute('data-status-kind', 'decisions');
    expect(within(card).getAllByTestId('spec-status')).toHaveLength(1);
  });

  it('drops the promoted-from line, the author/date line, tags, the grounded check, the border and the strip', () => {
    tagAc(ac(4));
    tagAc(ac(8));
    renderColumn([busy]);
    const card = screen.getByTestId('spec-card');
    expect(within(card).queryByTestId('spec-parent')).toBeNull();
    expect(within(card).queryByText(/Promoted from/)).toBeNull();
    expect(within(card).queryByText(/Creator Person/)).toBeNull();
    expect(within(card).queryByTestId('spec-card-tags')).toBeNull();
    expect(within(card).queryByTestId('code-grounded-badge')).toBeNull();
    expect(within(card).queryByTestId('spec-health-strip')).toBeNull();
    expect(within(card).getByRole('link').className).not.toMatch(/border-l-\[3px\]/);
  });

  it('a list row and a board card show the same status for the same Spec', () => {
    tagAc(ac(8));
    const specs = [
      busy,
      summary({ id: 'f1', handle: 'spec-8', title: 'Failing spec', acHealth: FAILING, openDecisions: 1 }),
      summary({ id: 'v1', handle: 'spec-9', title: 'Verified spec', acHealth: health() }),
    ];
    const board = renderColumn(specs);
    const boardKinds = Object.fromEntries(
      screen.getAllByTestId('spec-card').map((c) => [
        within(c).getByRole('heading').textContent,
        within(c).getByTestId('spec-status').getAttribute('data-status-kind'),
      ]),
    );
    board.unmount();
    render(
      <MemoryRouter>
        <SpecListView docs={specs} tab="active" onTabChange={() => {}} />
      </MemoryRouter>,
    );
    for (const row of screen.getAllByTestId('spec-row')) {
      const title = within(row).getByTestId('spec-row-title').textContent!;
      const heading = Object.keys(boardKinds).find((h) => h.endsWith(title))!;
      expect(within(row).getByTestId('spec-status').getAttribute('data-status-kind')).toBe(boardKinds[heading]);
    }
  });
});
