// spec-591 t-18 (issue-1, ac-36) — the milestone page's scroller is the containing block
// of everything absolutely positioned inside it.
//
// The page's `.sr-only` live regions (the order and scope announcers) are
// `position:absolute`. When the scroller was not positioned their containing block was
// the root, so they sat below the fold and made the DOCUMENT scroll, sliding the
// h-screen shell up and showing bare <html> below it. journey-105 pins that symptom in
// a real browser; this pins the cause cheaply: each state the page wraps in its own
// scroller gives that scroller `relative` alongside its `overflow-y-auto`. jsdom does no
// layout, so this reads the classes Tailwind turns into `position: relative`.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { tagAc } from '@memex-ai-ac/vitest';
import type { MilestoneDetailState } from '../components/milestones/page/useMilestoneDetail';

const AC36 = 'mindset-prod/memex-building-itself/specs/spec-591/acs/ac-36';

const detail = vi.hoisted(() => ({ state: { status: 'loading' } as MilestoneDetailState }));
vi.mock('../components/milestones/page/useMilestoneDetail', () => ({
  useMilestoneDetail: () => ({ state: detail.state, reload: () => {}, hold: () => () => {} }),
}));
vi.mock('../hooks/useMemexAccess', () => ({ useMemexAccess: () => ({ canWrite: true }) }));

// The shell stands in with one sr-only live region, as OrderOfWork and ScopeChanges render theirs.
vi.mock('../components/milestones/page/MilestoneShell', () => ({
  MilestoneShell: () => (
    <p role="status" aria-live="polite" className="sr-only" data-testid="announcer" />
  ),
}));
vi.mock('../components/milestones/MilestonesSwitchedOff', () => ({
  MilestonesSwitchedOff: () => <p data-testid="milestones-switched-off">Off</p>,
}));

import { MilestonePage } from './MilestonePage';

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/acme/launchpad/milestones/ms-4']}>
      <Routes>
        <Route path="/:ns/:mx/milestones/:handle" element={<MilestonePage />} />
      </Routes>
    </MemoryRouter>,
  );
}

/** The nearest ancestor that scrolls vertically, by its utility class. */
function scrollerOf(el: HTMLElement): HTMLElement {
  const scroller = el.closest<HTMLElement>('.overflow-y-auto');
  if (!scroller) throw new Error('no scroller around the element');
  return scroller;
}

const READY = {
  status: 'ready',
  milestone: { handle: 'ms-4' },
  refreshError: null,
} as unknown as MilestoneDetailState;

beforeEach(() => {
  detail.state = { status: 'loading' };
});

describe('MilestonePage scroller (spec-591 t-18)', () => {
  it('the scroller around an In progress or Plan view is positioned, so its sr-only announcers stay inside it', () => {
    tagAc(AC36);
    detail.state = READY;
    renderPage();
    const scroller = scrollerOf(screen.getByTestId('announcer'));
    expect(scroller.classList.contains('relative')).toBe(true);
    expect(scroller.classList.contains('h-full')).toBe(true);
  });

  it('the switched-off and not-found pages use the same positioned scroller', () => {
    tagAc(AC36);
    detail.state = { status: 'off' };
    const off = renderPage();
    expect(scrollerOf(screen.getByTestId('milestones-switched-off')).classList.contains('relative')).toBe(true);
    off.unmount();

    detail.state = { status: 'notFound' };
    renderPage();
    expect(scrollerOf(screen.getByTestId('milestone-not-found')).classList.contains('relative')).toBe(true);
  });
});
